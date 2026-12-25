import { describe, expect, it } from 'vitest';

import {
	HALO_RF_LIGHT_THEME,
	hasHaloThemeVars,
	isKnownInlineHtmlFormatFragment,
	renderResponseHtmlFormat,
	resolveHaloThemeVars
} from './response-html-format';
import { videoThumbUrl } from './lazy-video';

describe('response-html-format', () => {
	it('renders markdown-like content as a Halo inline HTML fragment', () => {
		const html = renderResponseHtmlFormat('# Report\n\nSummary text\n\n- one\n- two');

		expect(html).toContain('data-halo-response-html-format="inline"');
		expect(html).toContain('Report');
		expect(html).toContain('Summary text');
		expect(html).toContain('<li');
	});

	it('renders headings paragraphs and lists as a continuous article flow', () => {
		const html = renderResponseHtmlFormat('# Report\n\nSummary text\n\n- one\n- two');

		expect(html).not.toContain('<section');
		expect(html).not.toContain('HTML FORMAT');
		expect(html).not.toContain('data-halo-block=');
		expect(html).toContain('<h2');
		expect(html).toContain('<p');
		expect(html).toContain('<ul');
	});

	it('keeps quotes code blocks and tables as focused visual blocks', () => {
		const html = renderResponseHtmlFormat(`
# Report

> Important note

\`\`\`ts
const ready = true;
\`\`\`

| Name | Value |
| --- | --- |
| Status | Ready |
`);

		expect(html).toContain('data-halo-block="quote"');
		expect(html).toContain('data-halo-block="code"');
		expect(html).toContain('data-halo-block="table"');
		expect(html).toContain('const ready = true;');
		expect(html).toContain('Status');
	});

	it('escapes raw html from model output', () => {
		const html = renderResponseHtmlFormat('Hello <script>alert(1)</script>');

		expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
		expect(html).not.toContain('<script>');
	});

	it('does not emit unsafe markdown link hrefs', () => {
		const html = renderResponseHtmlFormat('[bad](javascript:alert(1)) [ok](https://example.com)');

		expect(html).not.toContain('href="javascript:');
		expect(html).toContain('href="https://example.com"');
	});

	it('renders markdown dividers as subtle separators instead of plain dashes', () => {
		const html = renderResponseHtmlFormat('# A\n\n---\n\n## B');

		expect(html).toContain('data-halo-block="divider"');
		expect(html).not.toContain('>---<');
	});

	it('preserves explicit ordered-list numbers when items are separated by paragraphs', () => {
		const html = renderResponseHtmlFormat(
			'1. Alpha\n\nhttps://alpha.example\n\n2. Beta\n\nhttps://beta.example\n\n3. Gamma'
		);

		expect(html).toContain('>1</span><span');
		expect(html).toContain('>2</span><span');
		expect(html).toContain('>3</span><span');
	});

	it('links pages and files of this site, not other relative targets', () => {
		const html = renderResponseHtmlFormat(
			'[结论](/teams/t-1/conclusion) [文件](/api/v1/teams/t-1/files/a.md) [对话](/c/abc) ' +
				'[报告](report.md) [磁盘](/root/work/x.md) [协议相对](//evil.example/x)'
		);

		expect(html).toContain('href="/teams/t-1/conclusion"');
		expect(html).toContain('href="/api/v1/teams/t-1/files/a.md"');
		expect(html).toContain('href="/c/abc"');
		expect(html).not.toContain('href="report.md"');
		expect(html).not.toContain('href="/root/work/x.md"');
		expect(html).not.toContain('href="//evil.example');
	});

	it('marks markdown images for delegated image preview clicks', () => {
		const html = renderResponseHtmlFormat('![generated image](/api/v1/files/image-id/content)');

		expect(html).toContain('<img');
		expect(html).toContain('data-halo-image-preview="true"');
		expect(html).toContain('cursor: zoom-in');
	});

	it('renders reasoning details as a collapsible activity block', () => {
		const html = renderResponseHtmlFormat(`
<details type="reasoning" done="true" duration="0.8">
<summary>Thought for 0.8 seconds</summary>
This reasoning should be visible when expanded.
</details>

# 北极熊为什么不吃企鹅？

北极熊和企鹅生活在不同地区。
`);

		expect(html).toContain('data-halo-block="activity"');
		expect(html).toContain('data-halo-activity-type="reasoning"');
		expect(html).toContain('思考过程');
		expect(html).toContain('This reasoning should be visible when expanded.');
		expect(html).not.toContain('&lt;details');
		expect(html).toContain('北极熊为什么不吃企鹅？');
		expect(html).toContain('北极熊和企鹅生活在不同地区。');
	});

	it('removes quote markers from reasoning details', () => {
		const html = renderResponseHtmlFormat(`
<details type="reasoning" done="true" duration="2.4">
<summary>Thought for 2.4 seconds</summary>
> Explaining polar bear diet
>
> I need to provide a detailed explanation.
</details>
`);

		expect(html).toContain('Explaining polar bear diet');
		expect(html).toContain('I need to provide a detailed explanation.');
		expect(html).not.toContain('&gt; Explaining polar bear diet');
		expect(html).not.toContain('&gt;<br>');
	});

	it('renders tool calls as readable activity blocks without raw escaped details', () => {
		const html = renderResponseHtmlFormat(`
<details type="tool_calls" done="true" name="search_web" arguments="{&quot;query&quot;:&quot;OpenAI valuation&quot;}" result="[{&quot;title&quot;:&quot;CNBC report&quot;,&quot;link&quot;:&quot;https://example.com/report&quot;,&quot;snippet&quot;:&quot;OpenAI valuation details&quot;}]"><summary>Tool Executed</summary></details>

最终答案。
`);

		expect(html).toContain('data-halo-activity-type="tool_calls"');
		// The tool in the words the chat's tool group and run summary use.
		expect(html).toContain('>搜索</span>');
		expect(html).toContain('title="search_web"');
		expect(html).not.toContain('>工</span>');
		expect(html).toContain('CNBC report');
		expect(html).not.toContain('&lt;details');
		expect(html).not.toContain('arguments=');
		expect(html).toContain('最终答案。');
	});

	it('groups consecutive tool call details into one collapsible card', () => {
		const html = renderResponseHtmlFormat(`
<details type="tool_calls" done="true" name="search_web" arguments="{&quot;query&quot;:&quot;a&quot;}" result="&quot;ok&quot;"><summary>Tool Executed</summary></details>
<details type="tool_calls" done="true" name="fetch_url" arguments="{&quot;url&quot;:&quot;https://example.com&quot;}" result="&quot;ok&quot;"><summary>Tool Executed</summary></details>
<details type="tool_calls" done="true" name="read_file" arguments="{}" result="&quot;ok&quot;"><summary>Tool Executed</summary></details>

最终答案。
`);

		expect(html).toContain('data-halo-block="activity-group"');
		expect(html).toContain('3 步');
		expect(html).toContain('搜索');
		expect(html).toContain('读网页');
		expect(html).toContain('读文件');
		// 不再是每个调用一张独立卡片
		expect(html.match(/data-halo-block="activity"/g)).toBeNull();
		expect(html).toContain('最终答案。');
	});

	it('says which calls failed or were cut short, and counts names instead of listing them', () => {
		const ok = '{&quot;status&quot;: &quot;success&quot;, &quot;duration&quot;: 1.2}';
		const failed = '{&quot;status&quot;: &quot;error&quot;, &quot;duration&quot;: 0.4}';
		const html = renderResponseHtmlFormat(`
<details type="tool_calls" done="true" name="skill_view" arguments="{&quot;input&quot;: &quot;a&quot;}" result="${ok}"><summary>Tool Executed</summary></details>
<details type="tool_calls" done="true" name="skill_view" arguments="{&quot;input&quot;: &quot;b&quot;}" result="${ok}"><summary>Tool Executed</summary></details>
<details type="tool_calls" done="true" name="terminal" arguments="{&quot;input&quot;: &quot;npm test&quot;}" result="${failed}"><summary>Tool Executed</summary></details>
<details type="tool_calls" done="false" name="terminal" arguments="{&quot;input&quot;: &quot;sleep 60&quot;}"><summary>Executing...</summary></details>

答复。
`);

		expect(html).toContain('技能 2 · 终端 2');
		expect(html).toContain('1 个失败');
		expect(html).toContain('已中断');
		expect(html).not.toContain('执行中');
		// hermes calls show the command as code with the outcome in words.
		expect(html).toContain('<code>npm test</code>');
		expect(html).toContain('失败 · 0.4 秒');
		expect(html).not.toContain('&quot;input&quot;');
	});

	it('shows what a hermes call returned under its outcome', () => {
		const result = JSON.stringify({
			status: 'success',
			duration: 0.2,
			output: JSON.stringify({ output: 'app\n<logs>', exit_code: 0 })
		})
			// html.escape, as hermes_agent._serialize_blocks writes the attribute
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
		const html = renderResponseHtmlFormat(`
<details type="tool_calls" done="true" name="terminal" arguments="{&quot;input&quot;: &quot;ls /srv&quot;}" result="${result}"><summary>Tool Executed</summary></details>
`);
		expect(html).toContain('<code>ls /srv</code>');
		expect(html).toContain('已完成 · 0.2 秒');
		expect(html).toContain('<code>app&#10;&lt;logs&gt;&#10;exit_code: 0</code>');
	});

	it('marks a failed single call as failed, not completed', () => {
		const html = renderResponseHtmlFormat(`
<details type="tool_calls" done="true" name="terminal" arguments="{&quot;input&quot;: &quot;false&quot;}" result="{&quot;status&quot;: &quot;error&quot;, &quot;duration&quot;: 0.1}"><summary>Tool Executed</summary></details>
`);
		expect(html).toContain('>终端</span>');
		expect(html).toContain('>失败<');
		expect(html).not.toContain('>已完成<');
	});

	it('keeps a single tool call as a standalone activity card', () => {
		const html = renderResponseHtmlFormat(`
<details type="tool_calls" done="true" name="search_web" arguments="{}" result="&quot;ok&quot;"><summary>Tool Executed</summary></details>
`);

		expect(html).toContain('data-halo-block="activity"');
		expect(html).not.toContain('data-halo-block="activity-group"');
		expect(html).toContain('>搜索</span>');
	});

	it('renders code interpreter details as activity blocks', () => {
		const html = renderResponseHtmlFormat(`
<details type="code_interpreter" done="true" result="{&quot;stdout&quot;:&quot;ok&quot;}"><summary>Code executed</summary></details>
`);

		expect(html).toContain('data-halo-activity-type="code_interpreter"');
		expect(html).toContain('分析完成');
		expect(html).toContain('ok');
	});

	it('renders safe data downloads as download links', () => {
		const html = renderResponseHtmlFormat(
			'[customers.csv](data:text/csv;charset=utf-8,name%0AAlice)'
		);

		expect(html).toContain('href="data:text/csv;charset=utf-8,name%0AAlice"');
		expect(html).toContain('download="customers.csv"');
		expect(html).toContain('下载 customers.csv');
	});

	it('keeps reasoning details when they are shown inside code fences', () => {
		const html = renderResponseHtmlFormat(`
# Example

\`\`\`html
<details type="reasoning">
<summary>Example only</summary>
</details>
\`\`\`
`);

		expect(html).toContain('&lt;details type=&quot;reasoning&quot;&gt;');
		expect(html).toContain('Example only');
	});

	it('passes through known inline html fragments for downstream sanitization', () => {
		const fragment = '<div data-html-render-mcp="inline"><b>Ready</b></div>';

		expect(isKnownInlineHtmlFormatFragment(fragment)).toBe(true);
		expect(renderResponseHtmlFormat(fragment)).toBe(fragment);
	});

	it('encodes code block newlines as character references so multi-line code stays wrapped', () => {
		const html = renderResponseHtmlFormat(`\`\`\`bash
sudo systemctl restart docker
sudo find /var/lib/docker -name "*.log"
\`\`\``);

		const codeMatch = html.match(/<code>([\s\S]*?)<\/code>/);
		expect(codeMatch).not.toBeNull();
		// 换行被编码为 &#10;（在 white-space: pre-wrap 下仍渲染为换行），
		// 而非真实 \n —— 真实空行会被下游 marked 当作 HTML block 终止符。
		expect(codeMatch![1]).toContain('&#10;');
		expect(codeMatch![1]).not.toContain('\n');
		expect(codeMatch![1]).toContain('sudo systemctl restart docker');
		expect(codeMatch![1]).toContain('sudo find /var/lib/docker');
	});

	it('keeps blank-line-containing code blocks intact instead of leaking later content into markdown', () => {
		// 复现：代码块内含空行时，旧实现会让 <pre> 残留真实空行，
		// 经 marked 二次解析时最外层 <div> HTML block 在空行处提前终止，
		// 导致空行之后的内容（## 关联 Issue 等）泄漏成 markdown 渲染。
		const html = renderResponseHtmlFormat(`**模板**
\`\`\`markdown
## 变更说明
<!-- 改了什么 -->

## 关联 Issue
Closes #

## 自检清单
- [ ] 本地测试通过
\`\`\`
正文继续。`);

		// 整段输出不得含真实换行，否则下游 marked 会在空行处截断 HTML block。
		expect(html).not.toContain('\n');
		// 模板里的标题/清单必须仍留在代码块内（被转义），而不是变成真实 <h2>/<li>。
		const codeMatch = html.match(/<code>([\s\S]*?)<\/code>/);
		expect(codeMatch).not.toBeNull();
		expect(codeMatch![1]).toContain('## 关联 Issue');
		expect(codeMatch![1]).toContain('## 自检清单');
		expect(codeMatch![1]).toContain('- [ ] 本地测试通过');
	});

	it('draws the box of a task item, not its source', () => {
		const html = renderResponseHtmlFormat(
			'建议清单：\n- [x] 1. 加监控：掉线时提醒\n- [ ] 2. 重构设置页\n- [x](https://a.b) 是链接'
		);
		expect(html).toContain('☑ 1. 加监控');
		expect(html).toContain('☐ 2. 重构设置页');
		expect(html).not.toMatch(/\[[ x]\] /);
		expect(html).toContain('href="https://a.b"');
	});

	it('renders the copy button as a real <button> element instead of mangled text', () => {
		const html = renderResponseHtmlFormat('```bash\necho hi\n```');

		expect(html).toMatch(/<button\b[^>]*title="复制代码"[^>]*>📋<\/button>/);
		expect(html).not.toMatch(/<buttononclick/);
		expect(html).not.toMatch(/<buttontype=/);
	});

	it('uses data-halo-copy-id instead of inline event handlers so DOMPurify keeps the button working', () => {
		const html = renderResponseHtmlFormat('```bash\necho hi\n```');

		expect(html).not.toContain('onclick=');
		expect(html).not.toContain('onmouseover=');
		expect(html).not.toContain('onmouseout=');

		const buttonMatch = html.match(/<button\b[^>]*>📋<\/button>/);
		expect(buttonMatch).not.toBeNull();
		expect(buttonMatch![0]).toMatch(/data-halo-copy-id="code-[a-z0-9-]+"/);

		const idMatch = buttonMatch![0].match(/data-halo-copy-id="(code-[a-z0-9-]+)"/)!;
		expect(html).toContain(`<pre id="${idMatch[1]}"`);
		expect(html).toContain('data-halo-code="true"');
	});

	it('renders the same markup every time so re-renders settle', () => {
		const content =
			'## Steps\n\n```bash\ndf -h\n```\n\nThen\n\n```bash\ndocker compose restart\n```';
		const first = renderResponseHtmlFormat(content);

		expect(renderResponseHtmlFormat(content)).toBe(first);

		const ids = [...first.matchAll(/<pre id="([^"]+)"/g)].map((match) => match[1]);
		expect(ids).toHaveLength(2);
		expect(new Set(ids).size).toBe(2);
		expect(renderResponseHtmlFormat(content.replace('df -h', 'du -sh'))).not.toContain(ids[0]);
	});
});

describe('renderResponseHtmlFormat: files Hermes made', () => {
	const video = '/api/v1/files/7807b3bf-983b-48d9-a15b-ff4001a08f99/content';

	it('keeps a video or audio player a player, under its name link', () => {
		const html = renderResponseHtmlFormat(
			[
				'视频在这里：',
				`[电脑.mp4](${video})`,
				'',
				`<div><video src="${video}" controls preload="metadata" playsinline style="max-width:100%"></video></div>`,
				'',
				'<div><audio src="/api/v1/files/a1b2c3d4/content" controls preload="metadata" style="width:100%"></audio></div>'
			].join('\n')
		);

		// nothing of the video is fetched until it plays; its first frame stands in (utils/lazy-video)
		expect(html).toContain(
			`<video src="${video}" controls preload="none" poster="${videoThumbUrl('7807b3bf-983b-48d9-a15b-ff4001a08f99')}" playsinline`
		);
		expect(html).toContain('<audio src="/api/v1/files/a1b2c3d4/content" controls');
		expect(html).toContain(`href="${video}"`);
		expect(html).not.toContain('&lt;video');
		expect(html).not.toContain('&lt;div&gt;');
	});

	it('drops an HTML page preview line instead of showing its markup, and escapes anything else', () => {
		const html = renderResponseHtmlFormat(
			[
				'[page.html](/api/v1/files/h1h1h1h1/content)',
				'<iframe src="/api/v1/files/h1h1h1h1/content/html"></iframe>',
				'<div><video src="https://evil.example/x.mp4" onerror="alert(1)"></video></div>'
			].join('\n')
		);

		expect(html).toContain('href="/api/v1/files/h1h1h1h1/content"');
		expect(html).not.toContain('iframe');
		expect(html).not.toContain('<video');
		expect(html).toContain('&lt;video');
	});
});

describe('response-html-format theme variables', () => {
	it('styles the fragment through theme variables instead of literal colors', () => {
		const html = renderResponseHtmlFormat('# Report\n\nSummary text\n\n```ts\nconst a = 1;\n```');

		expect(html).toContain('var(--halo-rf-text)');
		expect(html).toContain('var(--halo-rf-surface)');
		expect(html).toContain('var(--halo-rf-code-bg)');
		expect(html).not.toMatch(/#(?:0f172a|ffffff|2563eb|e2e8f0)\b/i);
		expect(hasHaloThemeVars(html)).toBe(true);
	});

	it('resolves theme variables to the live values and falls back to the light palette', () => {
		const style =
			'color: var(--halo-rf-text); background: var(--halo-rf-surface); border: 1px solid var(--halo-rf-border-subtle)';

		expect(resolveHaloThemeVars(style, (name) => (name === 'text' ? ' #e6e8ee ' : ''))).toBe(
			`color: #e6e8ee; background: ${HALO_RF_LIGHT_THEME.surface}; border: 1px solid ${HALO_RF_LIGHT_THEME['border-subtle']}`
		);
		expect(resolveHaloThemeVars(style)).not.toContain('var(--halo-rf-');
		expect(hasHaloThemeVars(resolveHaloThemeVars(style))).toBe(false);
	});
});

describe('renderResponseHtmlFormat: notes of the Hub vault', () => {
	const ROOT = '/root/Documents/Obsidian Vault';
	const HUB = 'https://best.acedylan.us:5526';
	const options = { vaultRoot: ROOT, hubOrigin: HUB };
	const noteHref = (path: string) => `${HUB}/?note=${encodeURIComponent(path)}#vault`;

	it('links a plain-text path to the Hub, carrying the vault path', () => {
		const html = renderResponseHtmlFormat(
			`记录已更新：${ROOT}/系统/Hermes/YCE 更新（2026-08-11）.md，完成。`,
			options
		);
		expect(html).toContain(`href="${noteHref('系统/Hermes/YCE 更新（2026-08-11）.md')}"`);
		expect(html).toContain('data-hub-note="系统/Hermes/YCE 更新（2026-08-11）.md"');
		expect(html).toContain(`>${ROOT}/系统/Hermes/YCE 更新（2026-08-11）.md</a>，完成。`);
	});

	it('keeps a code span and adds an open button after it', () => {
		const html = renderResponseHtmlFormat(`见 \`${ROOT}/项目/HaloWebUI.md\` 一节。`, options);
		expect(html).toMatch(
			/<code [^>]*>\/root\/Documents\/Obsidian Vault\/项目\/HaloWebUI\.md<\/code><a /
		);
		expect(html).toContain('data-hub-note="项目/HaloWebUI.md"');
		expect(html).toContain('>打开笔记</a>');
	});

	it('turns a link to the note on disk into a Hub link without nesting links', () => {
		const html = renderResponseHtmlFormat(
			`已更新 [${ROOT}/项目/HaloWebUI.md](<${ROOT}/项目/HaloWebUI.md>)。`,
			options
		);
		expect(html.match(/<a /g)).toHaveLength(1);
		expect(html).toContain(`href="${noteHref('项目/HaloWebUI.md')}"`);
		expect(html).not.toContain('](<');
	});

	it('reads angle-bracket link targets for ordinary links too', () => {
		const html = renderResponseHtmlFormat('看 [文档](<https://example.com/a b>)。');
		expect(html).toContain('href="https://example.com/a b"');
	});

	it('leaves paths as text without a vault root or a Hub, or outside the vault', () => {
		for (const opts of [
			{},
			{ vaultRoot: ROOT },
			{ hubOrigin: HUB },
			{ vaultRoot: ROOT, hubOrigin: '*' }
		]) {
			const html = renderResponseHtmlFormat(`写入 ${ROOT}/项目/a.md`, opts);
			expect(html).not.toContain('data-hub-note');
		}
		const html = renderResponseHtmlFormat(`Vault 是 ${ROOT}，另见 ${ROOT}/.obsidian/a.md`, options);
		expect(html).not.toContain('data-hub-note');
	});
});

describe('renderResponseHtmlFormat: inline emphasis', () => {
	// The rendered HTML without its inline styles, so expectations read as markup.
	const bare = (content: string, options = {}) =>
		renderResponseHtmlFormat(content, options).replace(/ style="[^"]*"/g, '');

	// A gemini-chat reply as stored: items 1-5 showed their `**` as typed, 6 was bold.
	const REPLY_LIST = [
		'1. **先用 `mistral-small-latest` 做路由/分类/草稿/摘要**',
		'2. **复杂任务、最终交付、严格 JSON 用 `mistral-large-latest`**',
		'3. **代码走 `codestral-latest`**',
		'4. **文档先用 `mistral-ocr-latest` 抽文本/结构，再交给 large 分析**',
		'5. **RAG = `mistral-embed` 检索 + small 粗排 + large 精排重答**',
		'6. **省钱手段**：prompt caching、批量 Batch API（约半价）、限制 `max_tokens`'
	].join('\n');

	it('bolds a span that holds inline code', () => {
		const html = bare(REPLY_LIST);
		expect(html).not.toContain('**');
		expect(html).toContain(
			'<strong>先用 <code>mistral-small-latest</code> 做路由/分类/草稿/摘要</strong>'
		);
		expect(html).toContain(
			'<strong>复杂任务、最终交付、严格 JSON 用 <code>mistral-large-latest</code></strong>'
		);
		expect(html).toContain('<strong>代码走 <code>codestral-latest</code></strong>');
		expect(html).toContain(
			'<strong>文档先用 <code>mistral-ocr-latest</code> 抽文本/结构，再交给 large 分析</strong>'
		);
		expect(html).toContain(
			'<strong>RAG = <code>mistral-embed</code> 检索 + small 粗排 + large 精排重答</strong>'
		);
		expect(html).toContain(
			'<strong>省钱手段</strong>：prompt caching、批量 Batch API（约半价）、限制 <code>max_tokens</code>'
		);
	});

	it('pairs the stars around code beside Chinese, full-width punctuation and English', () => {
		expect(
			bare('中文**加粗`x`加粗**中文，（**`y` 全角**）。English **bold `z` here** end.')
		).toContain(
			'中文<strong>加粗<code>x</code>加粗</strong>中文，（<strong><code>y</code> 全角</strong>）。English <strong>bold <code>z</code> here</strong> end.'
		);
	});

	it('bolds code in a table cell, a quote and a heading', () => {
		expect(bare('| 项 | 说明 |\n|---|---|\n| **粗 `c` 体** | x |')).toMatch(
			/<td>\s*<strong>粗 <code>c<\/code> 体<\/strong><\/td>/
		);
		expect(bare('> **引用 `q` 加粗**')).toMatch(
			/<blockquote>\s*<strong>引用 <code>q<\/code> 加粗<\/strong><\/blockquote>/
		);
		expect(bare('## **标题 `h` 加粗**')).toMatch(
			/<h3>\s*<strong>标题 <code>h<\/code> 加粗<\/strong><\/h3>/
		);
	});

	it('renders italics and strikethrough, code inside them too', () => {
		expect(bare('这是 *斜体里含 `code`* 的句子')).toContain(
			'这是 <em>斜体里含 <code>code</code></em> 的句子'
		);
		expect(bare('这是 ~~删除线含 `code`~~ 的句子')).toContain(
			'这是 <del>删除线含 <code>code</code></del> 的句子'
		);
		// a space just inside the stars: arithmetic, not emphasis
		expect(bare('2 * 3 * 4 = 24')).toContain('2 * 3 * 4 = 24');
	});

	it('leaves stars in code spans and code blocks as written', () => {
		const html = bare('行内 `a**b**c` 和 `*x*` 不是强调，**真的粗**\n\n```\n**不动**\n```');
		expect(html).toContain(
			'<code>a**b**c</code> 和 <code>*x*</code> 不是强调，<strong>真的粗</strong>'
		);
		expect(html).toMatch(/<pre [^>]*><code>\*\*不动\*\*<\/code><\/pre>/);
	});

	it('keeps an unclosed ** as text', () => {
		expect(bare('**先用 `x` 做')).toMatch(/<p>\s*\*\*先用 <code>x<\/code> 做<\/p>/);
	});

	it('keeps math as written for KaTeX: no emphasis inside, bold around it', () => {
		expect(
			bare(
				'最优解 $\\theta^*$ 满足 $f(\\theta^*)$，\\(a*b\\) 与 \\(c*d\\)，**粗 $x^2$ 体**，$12 / $80 *不是公式*'
			)
		).toContain(
			'最优解 $\\theta^*$ 满足 $f(\\theta^*)$，\\(a*b\\) 与 \\(c*d\\)，<strong>粗 $x^2$ 体</strong>，$12 / $80 <em>不是公式</em>'
		);
		expect(bare('$$\na*b*c\n$$')).toContain('$$<br>a*b*c<br>$$');
	});

	it('bolds inside a link label and around a link, keeping the spaces beside it', () => {
		expect(
			bare('[**链接里粗** `c`](https://example.com) 和 **包着 [链接](https://example.com) 的粗**')
		).toMatch(
			/<a [^>]*><strong>链接里粗<\/strong>&#32;<code>c<\/code><\/a> 和 <strong>包着 <a [^>]*>链接<\/a> 的粗<\/strong>/
		);
	});

	it('bolds a note path in code, its open button inside the bold', () => {
		const ROOT = '/root/Documents/Obsidian Vault';
		const html = bare(`**写入 \`${ROOT}/项目/a.md\` 了**`, {
			vaultRoot: ROOT,
			hubOrigin: 'https://best.acedylan.us:5526'
		});
		expect(html).toMatch(
			/<strong>写入 <code>[^<]*项目\/a\.md<\/code><a [^>]*data-hub-note="项目\/a\.md"[^>]*>打开笔记<\/a> 了<\/strong>/
		);
	});

	it('never mistakes reply text for a held piece', () => {
		const html = bare('原文写着 <0> 和 <1>，`c` **d**');
		expect(html).toContain(
			'原文写着 &lt;0&gt; 和 &lt;1&gt;，<code>c</code>&#32;<strong>d</strong>'
		);
	});

	it('keeps the space between two inline pieces', () => {
		expect(
			bare('用 **`npm` `test`** 跑，**粗** `code` 和 [a](https://a.example) [b](https://b.example)')
		).toMatch(
			/<strong><code>npm<\/code>&#32;<code>test<\/code><\/strong> 跑，<strong>粗<\/strong>&#32;<code>code<\/code> 和 <a [^>]*>a<\/a>&#32;<a [^>]*>b<\/a>/
		);
	});
});
