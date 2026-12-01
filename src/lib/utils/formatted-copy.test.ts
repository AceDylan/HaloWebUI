import { afterEach, describe, expect, it, vi } from 'vitest';
import markedExtension from '$lib/utils/marked/extension';
import markedKatexExtension from '$lib/utils/marked/katex-extension';

const hljsLoaded = vi.hoisted(() => ({ count: 0 }));
vi.mock('highlight.js', () => {
	hljsLoaded.count += 1;
	return { default: { getLanguage: () => null, highlight: () => ({ value: '' }) } };
});

const SAMPLE = `# 标题

能量 $E = mc^2$，价格 $5 起。

$$
\\int_0^1 x\\,dx
$$

<details type="reasoning" done="true">
<summary>想了一下</summary>
先算面积
</details>

| a | b |
|---|---|
| 1 | 2 |

> 引用

\`\`\`python
print("hi")
\`\`\`
`;

/** What the old code produced on its first copy: the global marked, two use() calls. */
const firstCopyHtml = async (text: string) => {
	vi.resetModules();
	const { marked } = await import('marked');
	const options = { throwOnError: false, highlight: () => '' };
	marked.use(markedKatexExtension(options));
	marked.use(markedExtension(options));
	return marked.parse(text) as string;
};

afterEach(() => vi.unstubAllGlobals());

describe('formatted copy', () => {
	it('renders what the first copy used to, wrapped in the paste styling', async () => {
		const expected = await firstCopyHtml(SAMPLE);
		const { renderFormattedCopy, buildFormattedCopyHtml } = await import('./formatted-copy');
		expect(renderFormattedCopy(SAMPLE)).toBe(expected);
		const html = buildFormattedCopyHtml(SAMPLE);
		expect(html).toContain(expected);
		expect(html).toContain('<style>');
		expect(html.trim().startsWith('<div>')).toBe(true);
	});

	it('leaves the global marked alone and gives the same HTML copy after copy', async () => {
		vi.resetModules();
		const { marked } = await import('marked');
		const { renderFormattedCopy } = await import('./formatted-copy');
		const before = JSON.stringify(marked.lexer(SAMPLE));
		const first = renderFormattedCopy(SAMPLE);
		for (let i = 0; i < 5; i += 1) expect(renderFormattedCopy(SAMPLE)).toBe(first);
		expect(JSON.stringify(marked.lexer(SAMPLE))).toBe(before);
	});

	it('copies HTML and plain text without loading highlight.js', async () => {
		const written: any[] = [];
		vi.stubGlobal(
			'ClipboardItem',
			class {
				constructor(public items: Record<string, Blob>) {}
			}
		);
		vi.stubGlobal('navigator', { clipboard: { write: async (items: any[]) => written.push(...items) } });
		vi.resetModules();
		const { copyToClipboard } = await import('./index');
		expect(await copyToClipboard('**粗体** $x$', true)).toBe(true);
		expect(hljsLoaded.count).toBe(0);
		expect(await written[0].items['text/plain'].text()).toBe('**粗体** $x$');
		expect(await written[0].items['text/html'].text()).toContain('<strong>粗体</strong>');
	});
});
