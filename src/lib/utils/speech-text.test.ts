import { describe, expect, it } from 'vitest';
import {
	appendTranscript,
	hasSpokenContent,
	prepareSpeechText,
	splitSpeechChunks,
	stripNonSpoken
} from './speech-text';

describe('stripNonSpoken', () => {
	it('case 1: strips typed reasoning details block', () => {
		expect(stripNonSpoken('<details type="reasoning" done="true">想</details>\n答').trim()).toBe(
			'答'
		);
	});

	it('case 2: strips typed reasoning details with reordered single-quoted attributes', () => {
		expect(
			stripNonSpoken(`<details done='true' duration="3" type='reasoning'>想</details>\n答`).trim()
		).toBe('答');
	});

	it('case 3: pairs nested details inside reasoning block without leaking inner tail', () => {
		const input =
			'<details type="reasoning">外层思考<details><summary>子项</summary>内部细节</details>里层之后的思考</details>\n答';
		expect(stripNonSpoken(input).trim()).toBe('答');
	});

	it('case 4: strips unclosed typed reasoning details to the end', () => {
		expect(stripNonSpoken('答\n<details type="reasoning" done="false">想…').trim()).toBe('答');
	});

	it('case 5: strips tool_calls, code_interpreter, warning and error blocks', () => {
		const input = [
			'<details type="tool_calls">调用工具</details>',
			'<details type="code_interpreter">执行代码</details>',
			'<details type="warning">警告内容</details>',
			'<details type="error">错误信息</details>',
			'<tool_calls id="t1" />',
			'<!-- hidden comment -->',
			'答'
		].join('\n');
		expect(stripNonSpoken(input).trim()).toBe('答');
	});

	it('case 6: strips case-insensitive thinking tags and unclosed line-start <think>', () => {
		expect(stripNonSpoken('<THINKING>想</THINKING>答')).toBe('答');
		expect(stripNonSpoken('<think>想')).toBe('');
		expect(stripNonSpoken('<|begin_of_thought|>推演<|end_of_thought|><|begin_of_solution|>答<|end_of_solution|>')).toBe(
			'答'
		);
	});

	it('case 7: strips leading text up to orphan closing </think>', () => {
		expect(stripNonSpoken('想</think>答')).toBe('答');
	});

	it('case 8: keeps <think> mentioned inside inline code and surrounding sentences', () => {
		const input = 'DeepSeek 用 `<think>` 标签包住思考。后面还有一句。';
		expect(stripNonSpoken(input)).toBe(input);
		const prepared = prepareSpeechText(input);
		expect(prepared).toContain('DeepSeek');
		expect(prepared).toContain('标签包住思考');
		expect(prepared).toContain('后面还有一句');
	});

	it('case 9: keeps plain untyped <details> content', () => {
		const input = '<details><summary>更多</summary>内容</details>';
		expect(stripNonSpoken(input)).toBe(input);
		const prepared = prepareSpeechText(input);
		expect(prepared).toContain('更多');
		expect(prepared).toContain('内容');
	});

	it('case 10: returns empty when only thinking and tool blocks exist', () => {
		const input =
			'<details type="reasoning">先思考</details>\n<details type="tool_calls">再调用工具</details>\n<think>继续思考</think>';
		expect(stripNonSpoken(input).trim()).toBe('');
		expect(prepareSpeechText(input)).toBe('');
		expect(hasSpokenContent(input)).toBe(false);
	});

	it.each([
		['> a ` b', '可以用 `npm i` 安装。'],
		['> 看 <!-- 注释', '这是答案。'],
		['> ```js', '请运行示例。\n```js\nrun()\n```'],
		['> 示例 </details>\n> 仍是思考', '这是答案。'],
		['> 示例 <details>\n<details>内层</details>仍是思考', '这是答案。'],
		['<!-- 未闭合', '这是答案。'],
		['<!-- 示例 </details> -->仍是思考', '这是答案。'],
		['```xml\n</details>\n```\n仍是思考', '这是答案。'],
		['```html\n<!--\n```', '示例结束符是 `-->`。']
	])(
		'keeps answer after hidden details even when reasoning contains tricky syntax: %s',
		(hidden, answer) => {
			const source = `<details type="reasoning" done="true">\n${hidden}\n</details>\n${answer}`;
			expect(stripNonSpoken(source)).toBe(`\n${answer}`);
			expect(hasSpokenContent(source)).toBe(true);
		}
	);
});

describe('prepareSpeechText', () => {
	it('case 11: preserves table cells, link labels and dates/hyphens while dropping code blocks, URLs, images, MEDIA lines and citations', () => {
		const input = [
			'## 报告 2026-12-11 🚀',
			'',
			'使用 `gpt-5` 耗时约 3-5 天，详情见 [官方文档](https://example.com/docs/guide) [1][2, 3]。',
			'',
			'![示意图](https://example.com/chart.png)',
			'MEDIA:/tmp/output.mp3',
			'',
			'| 方案 | 耗时 |',
			'| --- | :---: |',
			'| 方案 A | 3-5 天 |',
			'| 方案 B | 1-2 周 |',
			'',
			'```python',
			'print("never read this code")',
			'```',
			'',
			'补充说明：https://example.com/raw-link'
		].join('\n');

		const out = prepareSpeechText(input);
		expect(out).toContain('2026-12-11');
		expect(out).toContain('gpt-5');
		expect(out).toContain('3-5 天');
		expect(out).toContain('官方文档');
		expect(out).toContain('方案，耗时');
		expect(out).toContain('方案 A，3-5 天');
		expect(out).toContain('方案 B，1-2 周');
		expect(out).not.toContain('https://example.com');
		expect(out).not.toContain('never read this code');
		expect(out).not.toContain('MEDIA:');
		expect(out).not.toContain('示意图');
		expect(out).not.toContain('[1]');
		expect(out).not.toContain('[2, 3]');
		expect(out).not.toContain('---');
		expect(out).not.toContain('🚀');
	});

	it('strips bare URLs without swallowing adjacent Chinese punctuation or prose', () => {
		const stepText = prepareSpeechText(
			'详见 https://example.com/a。接下来分三步：先备份，再升级，最后核对。'
		);
		expect(stepText).not.toContain('https://');
		expect(stepText).toContain('详见');
		expect(stepText).toContain('接下来分三步：先备份，再升级，最后核对。');

		const parenText = prepareSpeechText('参考（https://b.com），已确认。');
		expect(parenText).not.toContain('https://');
		expect(parenText).toContain('参考（');
		expect(parenText).toContain('），已确认。');

		const asciiText = prepareSpeechText('See https://example.com/a?x=1&y=2. Next step!');
		expect(asciiText).not.toContain('https://');
		expect(asciiText).toContain('See');
		expect(asciiText).toContain('.');
		expect(asciiText).toContain('Next step!');
	});

	it('neutralizes markup tokens restored from inline code so downstream stripNonSpoken is idempotent', () => {
		const samples = [
			{
				input: 'DeepSeek 用 `<think>` 标签包住思考。后面还有一句。',
				mustContain: ['DeepSeek 用 think 标签包住思考。后面还有一句。']
			},
			{
				input: '模型少输出了 `</think>` 标签，所以出错。',
				mustContain: ['模型少输出了 think 标签，所以出错。']
			},
			{
				input: '`<think>` 标签没有闭合，所以回答会中断。',
				mustContain: ['think 标签没有闭合，所以回答会中断。']
			},
			{
				input: 'HTML 注释以 `<!--` 开头，以 `-->` 结尾。后面正文。',
				mustContain: ['HTML 注释以', '开头，以', '结尾。后面正文。']
			},
			{
				input: '标记 `<|begin_of_thought|>` 与 `<details type="reasoning">` 和 `<<think>>` 以及 `<think` 后面正文。',
				mustContain: ['begin_of_thought', 'details type="reasoning"', 'think', '后面正文。']
			}
		];

		for (const { input, mustContain } of samples) {
			const prepared = prepareSpeechText(input);
			for (const fragment of mustContain) {
				expect(prepared).toContain(fragment);
			}
			expect(stripNonSpoken(prepared)).toBe(prepared);
			expect(prepared).not.toMatch(/<think[\s>]/i);
			expect(prepared).not.toContain('<!--');
			expect(prepared).not.toContain('-->');

			for (const chunk of splitSpeechChunks(prepared)) {
				expect(stripNonSpoken(chunk)).toBe(chunk);
				expect(chunk).not.toMatch(/<think[\s>]/i);
			}
		}
	});
});

describe('splitSpeechChunks', () => {
	it('keeps text <= 120 chars in a single chunk', () => {
		const shortText = '这是一段不超过一百二十字的测试文本。第二句话也放在一起。';
		expect(shortText.length).toBeLessThanOrEqual(120);
		expect(splitSpeechChunks(shortText)).toEqual([shortText]);
	});

	it('uses progressive chunk sizes (~80, ~200, ~400) without splitting mid-sentence', () => {
		const sentence = '这是一句刚好二十五个汉字长度的完整测试句子用于分段。';
		const full = Array.from({ length: 30 }, () => sentence).join('');
		const chunks = splitSpeechChunks(full);

		expect(chunks.length).toBeGreaterThanOrEqual(3);
		// Every chunk ends cleanly at sentence punctuation.
		for (const chunk of chunks) {
			expect(chunk.endsWith('。')).toBe(true);
		}
		expect(chunks[0].length).toBeLessThanOrEqual(100);
		expect(chunks[0].length).toBeGreaterThanOrEqual(50);
		expect(chunks[1].length).toBeGreaterThan(chunks[0].length);
		expect(chunks[1].length).toBeLessThanOrEqual(225);
		expect(chunks[2].length).toBeGreaterThan(chunks[1].length);
		expect(chunks[2].length).toBeLessThanOrEqual(425);
		expect(chunks.join('')).toBe(full);
	});

	it('splits very long punctuation-less text safely into bounded chunks', () => {
		const wall = '语音测试'.repeat(260); // 1040 chars, zero punctuation
		const chunks = splitSpeechChunks(wall);
		expect(chunks.length).toBeGreaterThanOrEqual(3);
		for (const chunk of chunks) {
			expect(chunk.length).toBeGreaterThan(0);
			expect(chunk.length).toBeLessThanOrEqual(400);
		}
		expect(chunks.join('')).toBe(wall);
	});

	it('preserves line breaks across headings, list items and tables when splitting long answers', () => {
		const markdown = [
			'## 结论',
			'今天的部署已经完成，全部核心服务都已经通过健康检查与在线校验，可以正常提供访问。详细记录已同步到团队日志。',
			'',
			'## 待办',
			'- 苹果核对清单与库存状态',
			'- 香蕉同步到仓库记录并通知值班同事',
			'- 检查日志确认没有异常报错与超时告警',
			'',
			'| 项目 | 金额 |',
			'| --- | --- |',
			'| 合计 | 100 |',
			'| 税 | 5 |',
			'| 实付 | 105 |'
		].join('\n');

		const prepared = prepareSpeechText(markdown);
		expect(prepared.length).toBeGreaterThan(120);

		const chunks = splitSpeechChunks(prepared);
		expect(chunks.length).toBeGreaterThanOrEqual(2);
		for (const chunk of chunks) {
			expect(stripNonSpoken(chunk)).toBe(chunk);
		}

		// Verify newlines are preserved within chunks as well as across chunk boundaries.
		expect(chunks.some((chunk) => chunk.includes('\n'))).toBe(true);
		const joined = chunks.join('\n');
		expect(joined).toContain('结论\n今天的部署已经完成');
		expect(joined).toContain('待办\n苹果核对清单与库存状态\n香蕉同步到仓库记录并通知值班同事\n检查日志确认没有异常报错与超时告警');
		expect(joined).toContain('项目，金额\n合计，100\n税，5\n实付，105');
		expect(joined).not.toContain('结论今天的部署');
		expect(joined).not.toContain('待办苹果');
		expect(joined).not.toContain('项目，金额合计，100');
		expect(joined).not.toContain('合计，100税，5');
	});
});

describe('appendTranscript', () => {
	it('joins CJK without extra space and adds space between non-CJK tokens', () => {
		expect(appendTranscript('', '你好').text).toBe('你好');
		expect(appendTranscript('今天天气', '不错').text).toBe('今天天气不错');
		expect(appendTranscript('hello', 'world').text).toBe('hello world');
		expect(appendTranscript('hello ', 'world').text).toBe('hello world');
		expect(appendTranscript('测试', 'API').text).toBe('测试 API');
		expect(appendTranscript('API', '测试').text).toBe('API 测试');
	});

	it('respects maxLength and reports truncation without shrinking overlong drafts', () => {
		expect(appendTranscript('abc', 'defgh', 6)).toEqual({ text: 'abc de', truncated: true });
		expect(appendTranscript('a'.repeat(10), 'more', 8)).toEqual({
			text: 'a'.repeat(10),
			truncated: true
		});
	});
});
