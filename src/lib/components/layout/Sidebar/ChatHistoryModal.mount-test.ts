// 全部对话: every chat carries its mark (讨论 / 精答 / 协作 / 生图), and a discussion opens in
// 讨论台 rather than as a bare chat.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/apis/chats', () => ({
	getChatList: vi.fn(async () => [
		{ id: 'd1', title: '选数据库', updated_at: 1_760_000_000, created_at: 1, kind: 'discuss' },
		{ id: 'c1', title: '普通问题', updated_at: 1_760_000_000, created_at: 1, kind: null, origin: 'qqbot' }
	]),
	getChatListBySearchText: vi.fn(async () => [])
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(probe: () => T | null | undefined | false, timeout = 15000) => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value as T;
		if (Date.now() - started > timeout) throw new Error('timed out');
		await sleep(20);
	}
};

let app: any;
let target: any;

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

describe('ChatHistoryModal', () => {
	it('marks a discussion and opens it in 讨论台', async () => {
		const { writable } = await import('svelte/store');
		const i18n = writable({ t: (s: string) => s, language: 'zh-CN', resolvedLanguage: 'zh-CN' });
		const { default: Modal } = await import('./ChatHistoryModal.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new Modal({
			target,
			props: { show: true },
			context: new Map<string, any>([['i18n', i18n]])
		});
		const links = await waitFor(() => {
			const found = Array.from(document.body.querySelectorAll('a[href]')) as any[];
			return found.length >= 2 ? found : null;
		});
		const discuss = links.find((a) => a.textContent.includes('选数据库'));
		const plain = links.find((a) => a.textContent.includes('普通问题'));
		expect(discuss.getAttribute('href')).toBe('/discuss/d1');
		expect(plain.getAttribute('href')).toBe('/c/c1');
		expect(discuss.querySelector('[data-halo-chat-kind]').textContent.trim()).toBe('讨论');
		expect(plain.querySelectorAll('[data-halo-chat-kind]').length).toBe(0);
		// an imported chat says where it came from
		const origin = plain.querySelector('[data-halo-chat-origin]');
		expect(origin.textContent.trim()).toBe('QQ');
		expect(origin.getAttribute('title')).toContain('QQ');
		expect(discuss.querySelectorAll('[data-halo-chat-origin]').length).toBe(0);
		discuss.click();
		await sleep(20);
		expect(nav.goto).toHaveBeenCalledWith('/discuss/d1');
	}, 90_000);

	it('switches directly to Archived Chats from the header shortcut', async () => {
		const { get, writable } = await import('svelte/store');
		const stores = await import('$lib/stores');
		stores.showArchivedChats.set(false);
		const i18n = writable({ t: (s: string) => s, language: 'zh-CN', resolvedLanguage: 'zh-CN' });
		const { default: Modal } = await import('./ChatHistoryModal.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new Modal({
			target,
			props: { show: true },
			context: new Map<string, any>([['i18n', i18n]])
		});

		const archivedBtn = await waitFor(
			() => document.body.querySelector('[data-halo-open-archived-from-history]') as HTMLButtonElement | null
		);
		expect(archivedBtn).toBeTruthy();
		archivedBtn.click();
		await sleep(30);

		expect(get(stores.showArchivedChats)).toBe(true);
		expect(document.body.querySelector('[data-halo-open-archived-from-history]')).toBeFalsy();
	}, 90_000);
});

const openHistory = async () => {
	const { writable } = await import('svelte/store');
	const { default: Modal } = await import('./ChatHistoryModal.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Modal({
		target, props: { show: true },
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	return await waitFor(() => document.body.querySelector<HTMLInputElement>('input[placeholder="Search Chats"]'));
};

it('keeps results of the last query when an older one responds late', async () => {
	const { getChatListBySearchText } = await import('$lib/apis/chats');
	let release!: (rows: { id: string; title: string }[]) => void;
	vi.mocked(getChatListBySearchText).mockImplementationOnce(() => new Promise((r) => { release = r; }))
		.mockResolvedValueOnce([{ id: 'b', title: 'new result' }]);
	const field = await openHistory();
	const typeIn = (q: string) => {
		field.value = q;
		const event = document.createEvent('Event');
		event.initEvent('input', true, true);
		field.dispatchEvent(event);
	};
	typeIn('old'); await waitFor(() => typeof release === 'function');
	typeIn('new'); await waitFor(() => document.body.textContent?.includes('new result'));
	release([{ id: 'a', title: 'stale result' }]);
	await sleep(25);
	expect(document.body.textContent).not.toContain('stale result');
	expect(document.body.textContent).toContain('new result');
});

it('distinguishes initial failure from empty and retries the same page', async () => {
	const { getChatList } = await import('$lib/apis/chats');
	vi.mocked(getChatList).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([]);
	await openHistory();
	const retry = await waitFor(() => document.body.querySelector<HTMLButtonElement>('[data-history-retry]'));
	expect(document.body.textContent).not.toContain('No results found');
	retry.click();
	await waitFor(() => document.body.textContent?.includes('No results found'));
	expect(vi.mocked(getChatList).mock.calls.slice(-2).map(args => args[1])).toEqual([1, 1]);
});

it('keeps page one visible and retries page two instead of advancing after failure', async () => {
	const { getChatList } = await import('$lib/apis/chats');
	const row = (id: string) => ({ id, title: id, updated_at: 1760000000 });
	vi.mocked(getChatList).mockResolvedValueOnce([row('first-page')])
		.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([row('second-page')]);
	const Original = globalThis.IntersectionObserver;
	let showLoader!: () => void;
	class Observer {
		constructor(private cb: (entries: { isIntersecting: boolean }[]) => void) {}
		observe(el: Element) {
			if (el.textContent?.includes('Loading...')) showLoader = () => this.cb([{ isIntersecting: true }]);
		}
		disconnect() {}
		unobserve() {}
	}
	try {
		globalThis.IntersectionObserver = Observer as unknown as typeof IntersectionObserver;
		await openHistory(); await waitFor(() => typeof showLoader === 'function');
		showLoader();
		const retry = await waitFor(() => document.body.querySelector<HTMLButtonElement>('[data-history-retry]'));
		expect(document.body.textContent).toContain('first-page');
		retry.click();
		await waitFor(() => document.body.textContent?.includes('second-page'));
		expect(document.body.textContent).toContain('first-page');
		expect(vi.mocked(getChatList).mock.calls.slice(-3).map(args => args[1])).toEqual([1, 2, 2]);
	} finally { globalThis.IntersectionObserver = Original; }
});
