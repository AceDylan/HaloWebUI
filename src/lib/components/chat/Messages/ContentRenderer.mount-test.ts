// Mounts the real answer renderer with the HTML answer format on. Guards the
// freeze where opening a finished answer with a code block pinned the tab: the
// formatter's output changed on every call, and bind:headings from Markdown
// re-ran ContentRenderer's whole reactive chain, so Svelte kept re-rendering in
// one flush. The formatter below is deliberately made to differ per call; the
// renderer must still settle, and throws instead of hanging if it does not.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
// unescapeHtml (code spans while streaming) parses with DOMParser, which domino lacks.
(globalThis as unknown as { DOMParser?: unknown }).DOMParser ??= class {
	parseFromString(html: string) {
		const root = document.createElement('div');
		root.innerHTML = html;
		return { documentElement: root };
	}
};

vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const MAX_FORMAT_CALLS = 40;
const formatCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('$lib/utils/response-html-format', async (importOriginal) => {
	const actual = await importOriginal<typeof import('$lib/utils/response-html-format')>();
	return {
		...actual,
		renderResponseHtmlFormat: (content: string) => {
			formatCalls.count += 1;
			if (formatCalls.count > MAX_FORMAT_CALLS) {
				throw new Error('answer renderer never settled');
			}
			return `${actual.renderResponseHtmlFormat(content)}<!-- ${formatCalls.count} -->`;
		}
	};
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let ContentRenderer: any;
let app: any;
let target: any;

beforeAll(async () => {
	ContentRenderer = (await import('./ContentRenderer.svelte')).default;
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('ContentRenderer', () => {
	it('settles on a finished answer with a code block in the HTML answer format', async () => {
		const { writable } = await import('svelte/store');
		const { settings } = await import('$lib/stores');
		settings.set({ responseHtmlFormat: true } as any);
		formatCalls.count = 0;

		target = document.createElement('div');
		document.body.appendChild(target);
		app = new ContentRenderer({
			target,
			props: {
				id: 'message-1',
				content: '结论：先清磁盘。\n\n```bash\ndf -h\ndocker system df\n```\n\n然后重启 [1]。',
				sources: [
					{
						source: { name: 'notes.txt', id: 'file-1' },
						document: ['notes'],
						metadata: [{ name: 'notes.txt' }]
					}
				],
				streaming: false,
				isLastMessage: true
			},
			context: new Map<string, any>([['i18n', writable({ t: (key: string) => key })]])
		});
		await sleep(50);

		expect(formatCalls.count).toBeGreaterThan(0);
		expect(formatCalls.count).toBeLessThan(MAX_FORMAT_CALLS);
		expect(target.querySelector('[data-halo-response-html-format="inline"]')).not.toBeNull();
		expect(target.querySelector('pre[data-halo-code="true"]')?.textContent).toContain('df -h');
	});

	// A gemini-chat reply as stored: bold around inline code was bold while it streamed and
	// showed its `**` as typed once the HTML answer format took over.
	it('keeps bold around inline code bold from streaming to the HTML answer format', async () => {
		const { writable } = await import('svelte/store');
		const { settings } = await import('$lib/stores');
		settings.set({ responseHtmlFormat: true, transitionMode: 'none' });
		formatCalls.count = 0;

		const reply = [
			'一个省钱且稳的默认架构：',
			'',
			'1. **先用 `mistral-small-latest` 做路由/分类/草稿/摘要**',
			'2. **复杂任务、最终交付、严格 JSON 用 `mistral-large-latest`**',
			'3. **代码走 `codestral-latest`**',
			'4. **文档先用 `mistral-ocr-latest` 抽文本/结构，再交给 large 分析**',
			'5. **RAG = `mistral-embed` 检索 + small 粗排 + large 精排重答**',
			'6. **省钱手段**：prompt caching、批量 Batch API（约半价）'
		].join('\n');
		const boldItems = () =>
			[...target.querySelectorAll('li strong')].map((el: Element) => el.textContent?.trim());

		target = document.createElement('div');
		document.body.appendChild(target);
		app = new ContentRenderer({
			target,
			props: {
				id: 'message-2',
				// half-way through the first item: its ** has no partner yet
				content: reply.slice(0, reply.indexOf('做路由')),
				sources: [],
				streaming: true,
				isLastMessage: true
			},
			context: new Map<string, unknown>([['i18n', writable({ t: (key: string) => key })]])
		});
		await sleep(80);
		expect(target.querySelectorAll('strong')).toHaveLength(0);
		expect(target.textContent).toContain('**先用');
		expect(target.querySelector('li code')?.textContent).toBe('mistral-small-latest');

		app.$set({ content: reply });
		await sleep(80);
		const streamed = boldItems();
		expect(streamed).toHaveLength(6);

		app.$set({ streaming: false });
		await sleep(80);
		expect(target.querySelector('[data-halo-response-html-format="inline"]')).not.toBeNull();
		expect(target.textContent).not.toContain('**');
		expect(boldItems()).toEqual(streamed);
		expect(target.querySelectorAll('li strong code')).toHaveLength(5);
	});

	it('says why several HTML blocks have no preview, and opens no panel for them', async () => {
		const { get, writable } = await import('svelte/store');
		const { toast } = await import('svelte-sonner');
		const { chatId, settings, showArtifacts, showControls } = await import('$lib/stores');
		settings.set({} as Parameters<typeof settings.set>[0]);
		chatId.set('chat-1');

		target = document.createElement('div');
		document.body.appendChild(target);
		app = new ContentRenderer({
			target,
			props: {
				id: 'message-3',
				content: '```html\n<h1>一</h1>\n```\n\n```html\n<h1>二</h1>\n```',
				sources: [],
				streaming: false,
				isLastMessage: true
			},
			context: new Map<string, unknown>([['i18n', writable({ t: (key: string) => key })]])
		});
		await sleep(80);
		expect(get(showArtifacts)).toBe(false);

		const button = (Array.from(target.querySelectorAll('button')) as HTMLButtonElement[]).find(
			(b) => b.title === 'Open preview' || b.textContent?.includes('Open preview')
		);
		button!.click();
		expect(vi.mocked(toast.info).mock.calls.at(-1)?.[0]).toContain('多段 HTML');
		expect(get(showArtifacts)).toBe(false);
		expect(get(showControls)).toBe(false);
	});
});
