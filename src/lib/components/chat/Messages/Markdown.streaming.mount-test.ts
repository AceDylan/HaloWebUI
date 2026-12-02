// While a reply streams, Markdown re-parses the whole text at most every 50 ms (streaming-lex.ts).
// What must not change: the render once the stream ends is exactly the render of the same text
// parsed without any throttle.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('$lib/components/common/CodeEditor.svelte', async () => ({
	default: (await import('$lib/test-support/CodeEditorStub.svelte')).default
}));

let Markdown: any;
const apps: any[] = [];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
	Markdown = (await import('./Markdown.svelte')).default;
}, 60000);

afterEach(() => {
	apps.splice(0).forEach((app) => app.$destroy());
	document.body.innerHTML = '';
});

const mount = (props: Record<string, unknown>) => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const app = new Markdown({
		target,
		props: { id: 'answer', transitionMode: 'none', ...props },
		context: new Map([['i18n', writable({ t: (key: string) => key, language: 'zh-CN' })]])
	});
	apps.push(app);
	return { target, app };
};

const REPLY = `## 结论

先看 **两点**：

1. 表格要对齐
2. 列表里的 *强调*

| 项 | 值 |
|---|---|
| a | 1 |

> 引用一句

最后一段，带一个链接 [说明](https://example.com)。`;

describe('Markdown while streaming', () => {
	it('renders exactly the unthrottled result once the stream ends', async () => {
		const streamed = mount({ content: '', streaming: true });
		for (let i = 1; i <= REPLY.length; i += 7) {
			streamed.app.$set({ content: REPLY.slice(0, i) });
			await sleep(1);
		}
		streamed.app.$set({ content: REPLY });
		await sleep(1);
		// mid-stream the parse may lag the text by up to 50 ms
		streamed.app.$set({ streaming: false });
		await sleep(1);

		const direct = mount({ content: REPLY, streaming: false });
		await sleep(1);
		expect(streamed.target.innerHTML).toBe(direct.target.innerHTML);
		expect(streamed.target.textContent).toContain('最后一段');
	});

	it('catches up with the latest text within the throttle while streaming', async () => {
		const streamed = mount({ content: '开头', streaming: true });
		await sleep(1);
		streamed.app.$set({ content: '开头，然后是后半句' });
		await sleep(80);
		expect(streamed.target.textContent).toContain('后半句');
	});

	it('marks a list of sources only once the reply is complete', async () => {
		const SOURCES =
			'**资料来源**\n\n1. [第一篇](https://a.example)\n2. [第二篇](https://b.example)\n\n另外：\n\n1. 普通一项\n';
		const streamed = mount({ content: SOURCES, streaming: true });
		await sleep(80);
		expect(streamed.target.querySelector('ol[data-halo-sources]')).toBeFalsy();
		streamed.app.$set({ streaming: false });
		await sleep(1);
		const marked = streamed.target.querySelectorAll('ol[data-halo-sources]');
		expect(marked).toHaveLength(1);
		expect(marked[0].querySelectorAll('li > a')).toHaveLength(2);
		expect(streamed.target.querySelectorAll('ol')).toHaveLength(2);
	});
});
