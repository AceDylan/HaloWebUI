// Mounts 小网页: the list, one page opened in the preview's sandbox, and what the page stores for
// itself written back — only from that frame.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	listPages: vi.fn(),
	openPage: vi.fn(),
	renamePage: vi.fn(),
	savePageState: vi.fn(),
	deletePage: vi.fn()
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$lib/apis/pages', () => api);
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/utils', () => ({ copyToClipboard: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const until = async (check: () => unknown) => {
	const end = Date.now() + 8000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out: ${document.body.textContent}`);
		await new Promise((done) => setTimeout(done, 10));
	}
};
const page = { id: 'p1', title: '出行清单', chat_id: 'c1', message_id: 'm1', at: 1_800_000_000, size: 10 };
let app: { $destroy: () => void; $set: (props: Record<string, unknown>) => void } | null = null;
const mount = async (pageId = '') => {
	const { default: SavedPages } = await import('./SavedPages.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new SavedPages({ target, props: { pageId } }) as never;
	return target;
};
const button = (words: string) =>
	Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent?.trim() === words) as HTMLButtonElement;

beforeEach(() => {
	for (const mock of Object.values(api)) mock.mockReset();
	api.listPages.mockResolvedValue([page]);
	api.openPage.mockResolvedValue({ ...page, html: '<h1>清单</h1>', state: { done: '[1]' } });
	api.savePageState.mockResolvedValue(true);
	api.deletePage.mockResolvedValue(true);
	nav.goto.mockReset();
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

it('lists what is kept, renames and deletes it', async () => {
	const target = await mount();
	await until(() => target.querySelector('[data-halo-saved-page="p1"]'));
	expect(target.querySelector('a[href="/workspace/files?tab=pages&page=p1"]')).toBeTruthy();
	(globalThis as unknown as { window: Window }).window.prompt = () => ' 旅行 ';
	api.renamePage.mockResolvedValue({ ...page, title: '旅行' });
	button('改名').click();
	await until(() => target.textContent?.includes('旅行'));
	expect(api.renamePage).toHaveBeenCalledWith('p1', '旅行');
	globalThis.confirm = () => true;
	await until(() => !button('删除').disabled);
	button('删除').click();
	await until(() => target.textContent?.includes('还没有收藏小网页'));
	expect(nav.goto).not.toHaveBeenCalled();
});

it('opens a page sandboxed with its state, and keeps what that frame stores', async () => {
	const target = await mount('p1');
	await until(() => target.querySelector('iframe'));
	const frame = target.querySelector('iframe') as HTMLIFrameElement;
	expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
	const html = frame.getAttribute('srcdoc') ?? (frame as unknown as { srcdoc: string }).srcdoc;
	expect(html).toContain('data-halo-saved-page');
	expect(html).toContain('[1]');

	const own = {};
	Object.defineProperty(frame, 'contentWindow', { configurable: true, value: own });
	const say = (source: unknown, state: Record<string, string>) => {
		const event = new Event('message') as Event & { data?: unknown; source?: unknown };
		event.data = { type: 'halo-saved-page-state', state };
		event.source = source;
		window.dispatchEvent(event);
	};
	say({}, { done: 'forged' });
	say(own, { done: '[1,2]' });
	say(own, { done: '[1,2,3]' });
	app?.$set({ pageId: '' }); // leaving writes what is waiting
	await until(() => api.savePageState.mock.calls.length);
	expect(api.savePageState).toHaveBeenCalledTimes(1);
	expect(api.savePageState.mock.calls[0].slice(0, 2)).toEqual(['p1', { done: '[1,2,3]' }]);
});

it('says when a page is gone', async () => {
	api.openPage.mockRejectedValue({ detail: '这个小网页已经不在收藏里了' });
	const target = await mount('nope');
	await until(() => target.textContent?.includes('已经不在收藏里了'));
	expect(target.querySelector('iframe')).toBeFalsy();
});
