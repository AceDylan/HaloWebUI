// Mounts the real Hermes Sessions modal against a fake hermes holding more
// sessions per surface than fit on a page. Regression guard for all three tabs
// (Telegram / QQ / CLI) showing a flat first fifty with no way to reach the
// rest.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}), beforeNavigate: vi.fn() }));
vi.mock('$lib/apis/hermes', () => ({
	getHermesSessions: vi.fn(),
	importHermesSession: vi.fn(),
	renameHermesSession: vi.fn(),
	deleteHermesSession: vi.fn()
}));

const PAGE_SIZE = 20; // what the modal asks for
const COUNTS: Record<string, number> = { telegram: 47, qqbot: 3, cli: 25 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(
	probe: () => T | null | undefined | false,
	label: string,
	timeout = 8000
) => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value as T;
		if (Date.now() - started > timeout) {
			throw new Error(
				`timed out waiting for ${label}; modal text: ${String(document.body.textContent ?? '')
					.replace(/\s+/g, ' ')
					.slice(0, 400)}`
			);
		}
		await sleep(15);
	}
};

const makeSessions = (source: string, count: number) =>
	Array.from({ length: count }, (_, index) => ({
		id: `${source}-${index}`,
		source,
		title: `${source} ${index}`,
		preview: '',
		message_count: 4,
		started_at: 1_000 + count - index,
		last_active: 2_000 + count - index,
		model: 'hermes',
		imported: false
	}));

let store: Record<string, ReturnType<typeof makeSessions>> = {};

const rows = () => Array.from(document.body.querySelectorAll('button[type="button"]:not(.halo-dialog-header__close)'));
const rowTitles = () => rows().map((row: any) => row.querySelector('div > div').textContent.trim());
const byText = (selector: string, text: string) =>
	Array.from(document.body.querySelectorAll(selector)).find(
		(el: any) => el.textContent.trim() === text
	) as any;

let app: any;
let target: any;
let api: any;

const openModal = async () => {
	const { writable } = await import('svelte/store');
	const i18n = writable({
		language: 'en-US',
		resolvedLanguage: 'en-US',
		t: (key: string) => key,
		exists: () => false,
		on: () => {},
		off: () => {},
		changeLanguage: async () => {}
	});
	const { default: HermesSessionsModal } = await import('./HermesSessionsModal.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new HermesSessionsModal({
		target,
		props: { show: true },
		context: new Map<string, any>([['i18n', i18n]])
	});
	await waitFor(() => rows().length > 0, 'first page of hermes sessions');
};

const switchTo = async (label: string) => {
	const tab = await waitFor(() => byText('button', label), `${label} tab`);
	tab.click();
};

beforeEach(async () => {
	(globalThis as any).localStorage.token = 'tok';
	store = {
		telegram: makeSessions('telegram', COUNTS.telegram),
		qqbot: makeSessions('qqbot', COUNTS.qqbot),
		cli: makeSessions('cli', COUNTS.cli)
	};
	api = await import('$lib/apis/hermes');
	api.getHermesSessions.mockImplementation(
		async (_token: string, source: string, opts: { limit?: number; offset?: number } = {}) => {
			const limit = opts.limit ?? 20;
			const offset = opts.offset ?? 0;
			const all = store[source] ?? [];
			const slice = all.slice(offset, offset + limit);
			return { sessions: slice, next_offset: offset + limit, has_more: slice.length >= limit };
		}
	);
	api.importHermesSession.mockImplementation(async (_token: string, id: string) => ({
		chat_id: id,
		title: id,
		created: true,
		imported_turns: 2
	}));
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
	vi.clearAllMocks();
});

describe('HermesSessionsModal: each surface is read one page at a time', () => {
	it('opens on the first page only, and never asks for the whole surface', async () => {
		await openModal();

		expect(api.getHermesSessions).toHaveBeenCalledTimes(1);
		const [, source, opts] = api.getHermesSessions.mock.calls[0];
		expect(source).toBe('telegram');
		expect(opts).toMatchObject({ limit: PAGE_SIZE, offset: 0 });
		expect(rows()).toHaveLength(PAGE_SIZE);
		expect(rowTitles()[0]).toBe('telegram 0');
	});

	it('walks Telegram to the end with the cursor, without repeats or gaps', async () => {
		await openModal();

		for (const expected of [40, COUNTS.telegram]) {
			const more = await waitFor(() => byText('button', 'Load more'), 'Load more');
			more.click();
			await waitFor(() => rows().length === expected, `${expected} rows loaded`);
		}

		const titles = rowTitles();
		expect(titles).toEqual(store.telegram.map((s) => s.title));
		expect(new Set(titles).size).toBe(COUNTS.telegram);
		expect(api.getHermesSessions.mock.calls.map((call: any[]) => call[2].offset)).toEqual([
			0, 20, 40
		]);
		// The surface ran out: no pager left to press.
		expect(byText('button', 'Load more')).toBeUndefined();
	});

	it('gives each of the three tabs its own first page and forgets the last one', async () => {
		await openModal();

		await switchTo('QQ');
		await waitFor(() => rowTitles()[0] === 'qqbot 0', 'QQ rows');
		expect(rows()).toHaveLength(COUNTS.qqbot); // short surface, no pager
		expect(byText('button', 'Load more')).toBeUndefined();
		expect(api.getHermesSessions.mock.calls.at(-1)).toMatchObject([
			'tok',
			'qqbot',
			{ limit: PAGE_SIZE, offset: 0 }
		]);

		await switchTo('CLI');
		await waitFor(() => rowTitles()[0] === 'cli 0', 'CLI rows');
		expect(rows()).toHaveLength(PAGE_SIZE);
		const more = await waitFor(() => byText('button', 'Load more'), 'CLI Load more');
		more.click();
		await waitFor(() => rows().length === COUNTS.cli, 'rest of CLI');
		expect(rowTitles().every((title) => title.startsWith('cli '))).toBe(true);

		// Back to Telegram: its own first page again, not CLI's rows and not
		// CLI's cursor.
		await switchTo('Telegram');
		await waitFor(() => rowTitles()[0] === 'telegram 0', 'telegram rows again');
		expect(rows()).toHaveLength(PAGE_SIZE);
		expect(api.getHermesSessions.mock.calls.at(-1)[2]).toMatchObject({ offset: 0 });
	});

	it('drops a page that lost its race with a tab switch', async () => {
		let releaseTelegram: (() => void) | null = null;
		api.getHermesSessions.mockImplementation(
			async (_token: string, source: string, opts: { limit?: number; offset?: number } = {}) => {
				const slice = (store[source] ?? []).slice(
					opts.offset ?? 0,
					(opts.offset ?? 0) + (opts.limit ?? 20)
				);
				const page = {
					sessions: slice,
					next_offset: (opts.offset ?? 0) + (opts.limit ?? 20),
					has_more: slice.length >= (opts.limit ?? 20)
				};
				if (source === 'telegram') {
					await new Promise<void>((resolve) => {
						releaseTelegram = resolve;
					});
				}
				return page;
			}
		);

		const { writable } = await import('svelte/store');
		const i18n = writable({
			language: 'en-US',
			resolvedLanguage: 'en-US',
			t: (key: string) => key,
			exists: () => false,
			on: () => {},
			off: () => {},
			changeLanguage: async () => {}
		});
		const { default: HermesSessionsModal } = await import('./HermesSessionsModal.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new HermesSessionsModal({
			target,
			props: { show: true },
			context: new Map<string, any>([['i18n', i18n]])
		});

		await waitFor(() => releaseTelegram, 'the telegram request to be in flight');
		await switchTo('QQ');
		await waitFor(() => rowTitles()[0] === 'qqbot 0', 'QQ rows');

		releaseTelegram!(); // the stale telegram page lands now
		await sleep(80);

		expect(rowTitles()).toEqual(store.qqbot.map((s) => s.title));
	});

	it('shows the failure and retries instead of claiming the surface is empty', async () => {
		api.getHermesSessions.mockRejectedValueOnce('hermes connection is not configured');

		const { writable } = await import('svelte/store');
		const i18n = writable({
			language: 'en-US',
			resolvedLanguage: 'en-US',
			t: (key: string) => key,
			exists: () => false,
			on: () => {},
			off: () => {},
			changeLanguage: async () => {}
		});
		const { default: HermesSessionsModal } = await import('./HermesSessionsModal.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new HermesSessionsModal({
			target,
			props: { show: true },
			context: new Map<string, any>([['i18n', i18n]])
		});

		await waitFor(
			() => document.body.textContent?.includes('hermes connection is not configured'),
			'the error the server gave'
		);
		expect(document.body.textContent).not.toContain('No hermes sessions');

		const retry = await waitFor(() => byText('button', 'Retry'), 'Retry');
		retry.click();
		await waitFor(() => rows().length === PAGE_SIZE, 'the retried first page');
		expect(rowTitles()[0]).toBe('telegram 0');
	});

	it('keeps the loaded rows when only the next page fails', async () => {
		await openModal();
		api.getHermesSessions.mockRejectedValueOnce('hermes returned 502');

		const more = await waitFor(() => byText('button', 'Load more'), 'Load more');
		more.click();
		await waitFor(() => byText('button', 'Load more'), 'the pager to come back');

		expect(rows()).toHaveLength(PAGE_SIZE);
		expect(document.body.textContent).not.toContain('No hermes sessions');
		const { toast } = await import('svelte-sonner');
		expect(toast.error).toHaveBeenCalled();
	});

	it('offers the pager, not "nothing here", when a page is empty but more remain', async () => {
		// hermes hands over stretches of the empty shells the server drops, so the
		// first page can legitimately be empty while the walk continues — the
		// conversations start at offset 100 here.
		store.telegram = makeSessions('telegram', 140);
		api.getHermesSessions.mockImplementationOnce(async () => ({
			sessions: [],
			next_offset: 100,
			has_more: true
		}));

		const { writable } = await import('svelte/store');
		const i18n = writable({
			language: 'en-US',
			resolvedLanguage: 'en-US',
			t: (key: string) => key,
			exists: () => false,
			on: () => {},
			off: () => {},
			changeLanguage: async () => {}
		});
		const { default: HermesSessionsModal } = await import('./HermesSessionsModal.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new HermesSessionsModal({
			target,
			props: { show: true },
			context: new Map<string, any>([['i18n', i18n]])
		});

		const more = await waitFor(() => byText('button', 'Load more'), 'Load more on an empty page');
		expect(document.body.textContent).not.toContain('No hermes sessions');

		more.click();
		await waitFor(() => rows().length > 0, 'the rows past the empty stretch');
		expect(api.getHermesSessions.mock.calls.at(-1)[2]).toMatchObject({ offset: 100 });
	});

	it('says the surface is empty once the walk is actually over', async () => {
		store.telegram = [];

		const { writable } = await import('svelte/store');
		const i18n = writable({
			language: 'en-US',
			resolvedLanguage: 'en-US',
			t: (key: string) => key,
			exists: () => false,
			on: () => {},
			off: () => {},
			changeLanguage: async () => {}
		});
		const { default: HermesSessionsModal } = await import('./HermesSessionsModal.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new HermesSessionsModal({
			target,
			props: { show: true },
			context: new Map<string, any>([['i18n', i18n]])
		});

		await waitFor(
			() => document.body.textContent?.includes('No hermes sessions'),
			'the empty-surface message'
		);
		expect(byText('button', 'Load more')).toBeUndefined();
	});

	it('re-reads the current surface from page one when Refresh is pressed', async () => {
		await openModal();
		const more = await waitFor(() => byText('button', 'Load more'), 'Load more');
		more.click();
		await waitFor(() => rows().length === 40, '40 rows loaded');

		store.telegram = makeSessions('telegram', 5);
		byText('button', 'Refresh').click();

		await waitFor(() => rows().length === 5, 'the refreshed surface');
		expect(api.getHermesSessions.mock.calls.at(-1)[2]).toMatchObject({ offset: 0 });
		expect(byText('button', 'Load more')).toBeUndefined();
	});

	it('refreshes the history when importing again rebuilt the chat, not when it changed nothing', async () => {
		const { goto } = await import('$app/navigation');
		for (const [answer, expected] of [
			[{ created: false, updated: true }, 1],
			[{ created: false, updated: false }, 0]
		] as const) {
			api.importHermesSession.mockImplementation(async (_token: string, id: string) => ({
				chat_id: id,
				title: id,
				imported_turns: 3,
				...answer
			}));
			(goto as any).mockClear();
			await openModal();
			const changes = vi.fn();
			app.$on('change', changes);
			(rows()[0] as any).click();
			await waitFor(() => (goto as any).mock.calls.length > 0, 'navigation to the chat');
			expect((goto as any).mock.calls[0][0]).toBe('/c/telegram-0');
			expect(changes).toHaveBeenCalledTimes(expected);
			app.$destroy();
			target.remove();
			app = null;
		}
	});
});

describe('HermesSessionsModal: import belongs to the click, not the next page', () => {
	const startDelayed = async () => {
		let resolve!: (outcome: unknown) => void;
		let reject!: (error: Error) => void;
		api.importHermesSession.mockImplementationOnce(() => new Promise((ok, fail) => {
			resolve = ok;
			reject = fail;
		}));
		(rows()[0] as HTMLElement).click();
		await waitFor(() => resolve, 'the import to start');
		return { resolve, reject };
	};
	const created = { created: true, chat_id: 'web-chat', imported_turns: 2 };
	const done = async () => { await Promise.resolve(); await (await import('svelte')).tick(); };

	it('closed import refreshes the history, but does not reopen a chat or close the mobile sidebar again', async () => {
		const { goto } = await import('$app/navigation');
		const { mobile, showSidebar } = await import('$lib/stores');
		const { get } = await import('svelte/store');
		mobile.set(true);
		showSidebar.set(true);
		try {
			await openModal();
			const changes = vi.fn();
			app.$on('change', changes);
			const first = await startDelayed();
			(document.body.querySelector('.halo-dialog-header__close') as HTMLElement).click();
			await done();
			first.resolve(created);
			await done();
			expect(changes).toHaveBeenCalledTimes(1);
			expect(goto).not.toHaveBeenCalled();
			expect(get(showSidebar)).toBe(true);
		} finally {
			mobile.set(false);
			showSidebar.set(false);
		}
	});

	it.each(['success', 'error'])('reopening and clicking the same row keeps the second import in charge: %s', async (outcome) => {
		const { goto } = await import('$app/navigation');
		const { toast } = await import('svelte-sonner');
		await openModal();
		const first = await startDelayed();
		(document.body.querySelector('.halo-dialog-header__close') as HTMLElement).click();
		await done();
		app.$set({ show: true });
		await waitFor(() => rows().length === PAGE_SIZE, 'reopened Telegram rows');
		const second = await startDelayed();
		if (outcome === 'success') first.resolve({ ...created, created: false, imported_turns: 0, continued_here: true });
		else first.reject(new Error('old request'));
		await done();
		expect(goto).not.toHaveBeenCalled();
		expect(toast.info).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
		expect(rows()[0].getAttribute('aria-busy')).toBe('true');
		second.resolve({ ...created, chat_id: 'chosen' });
		await waitFor(() => vi.mocked(goto).mock.calls.length > 0, 'second navigation');
		expect(vi.mocked(goto).mock.calls).toEqual([['/c/chosen']]);
	});

	it('switching away and back to the same source does not revive an abandoned import', async () => {
		const { goto } = await import('$app/navigation');
		await openModal();
		const first = await startDelayed();
		await switchTo('QQ');
		await waitFor(() => rowTitles()[0] === 'qqbot 0', 'QQ');
		await switchTo('Telegram');
		await waitFor(() => rowTitles()[0] === 'telegram 0', 'Telegram');
		first.resolve(created);
		await done();
		expect(goto).not.toHaveBeenCalled();
		expect((rows()[0] as HTMLButtonElement).disabled).toBe(false);
	});

	it.each(['account', 'token', 'route', 'destroy'])('%s change cancels pending navigation and outdated notices', async (reason) => {
		const { beforeNavigate, goto } = await import('$app/navigation');
		const { toast } = await import('svelte-sonner');
		const { get } = await import('svelte/store');
		const { user } = await import('$lib/stores');
		const prior = get(user);
		try {
			await openModal();
			const changes = vi.fn();
			app.$on('change', changes);
			const first = await startDelayed();
			if (reason === 'account') user.set({ id: 'second' } as typeof prior);
			if (reason === 'token') globalThis.localStorage.token = 'other';
			if (reason === 'route') vi.mocked(beforeNavigate).mock.calls.at(-1)![0]({
				from: null, to: null, type: 'goto', willUnload: false,
				complete: Promise.resolve(), cancel: vi.fn()
			});
			if (reason === 'destroy') { app.$destroy(); app = null; }
			first.resolve(created);
			await done();
			expect(goto).not.toHaveBeenCalled();
			expect(changes).toHaveBeenCalledTimes(reason === 'route' ? 1 : 0);
			expect(toast.info).not.toHaveBeenCalled();
			expect(toast.error).not.toHaveBeenCalled();
		} finally { user.set(prior); }
	});

	it('a delayed list response cannot put old account sessions into a newly signed-in picker', async () => {
		const { get } = await import('svelte/store');
		const { user } = await import('$lib/stores');
		const prior = get(user);
		try {
			await openModal();
			let release!: (data: unknown) => void;
			api.getHermesSessions.mockImplementationOnce(() => new Promise((ok) => { release = ok; }));
			byText('button', 'Refresh').click();
			await waitFor(() => release, 'old account refresh');
			store.telegram = makeSessions('new-account', 2);
			globalThis.localStorage.token = 'new-token';
			user.set({ id: 'other-user' } as typeof prior);
			await waitFor(() => rowTitles()[0] === 'new-account 0', 'new account rows');
			release({ sessions: makeSessions('old-account', 3), next_offset: 3, has_more: false });
			await done();
			expect(rowTitles()).toEqual(['new-account 0', 'new-account 1']);
		} finally { user.set(prior); }
	});

	it.each([true, false])('explains only a genuinely diverged web copy: %s', async (diverged) => {
		const { toast } = await import('svelte-sonner');
		const { goto } = await import('$app/navigation');
		await openModal();
		await switchTo('CLI');
		await waitFor(() => rowTitles()[0] === 'cli 0', 'CLI');
		const changes = vi.fn();
		app.$on('change', changes);
		const first = await startDelayed();
		first.resolve({ chat_id: 'existing', created: false, updated: false, imported_turns: 0, continued_here: diverged });
		await waitFor(() => vi.mocked(goto).mock.calls.length > 0, 'existing web chat');
		expect(goto).toHaveBeenCalledWith('/c/existing');
		expect(changes).not.toHaveBeenCalled();
		expect(toast.info).toHaveBeenCalledTimes(diverged ? 1 : 0);
		if (diverged) expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('CLI 上没有能接到后面的新消息'));
	});
});

describe('HermesSessionsModal: an administrator renames or deletes a session in Hermes', () => {
	const tick = async () => { await Promise.resolve(); await (await import('svelte')).tick(); };

	it('shows no rename or delete to anyone else', async () => {
		await openModal();
		await waitFor(() => rowTitles()[0] === 'telegram 0', 'rows');
		expect(document.body.querySelector('[aria-label="在 Hermes 里改名"]')).toBeFalsy();
		expect(document.body.querySelector('[aria-label="从 Hermes 删除"]')).toBeFalsy();
	});

	it('renames in place and deletes after confirming', async () => {
		const { user } = await import('$lib/stores');
		const { get } = await import('svelte/store');
		const api = await import('$lib/apis/hermes');
		const prior = get(user);
		user.set({ id: 'admin', role: 'admin' } as typeof prior);
		try {
			vi.mocked(api.renameHermesSession).mockResolvedValue({ id: 'telegram-0', title: '改过的名字' });
			vi.mocked(api.deleteHermesSession).mockResolvedValue({ id: 'telegram-1', deleted: true });
			await openModal();
			await waitFor(() => document.body.querySelector('[aria-label="在 Hermes 里改名"]'), 'rename button');
			document.body.querySelectorAll<HTMLButtonElement>('[aria-label="在 Hermes 里改名"]')[0].click();
			await tick();
			const input = await waitFor(() => document.body.querySelector<HTMLInputElement>('input[aria-label="会话名称"]'), 'name field');
			expect(input.value).toBe('telegram 0');
			input.value = '改过的名字';
			input.dispatchEvent(new Event('input'));
			await tick();
			input.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
			await waitFor(() => vi.mocked(api.renameHermesSession).mock.calls.length > 0, 'rename call');
			expect(api.renameHermesSession).toHaveBeenCalledWith('tok', 'telegram-0', '改过的名字');
			await waitFor(() => document.body.textContent?.includes('改过的名字') && !document.body.querySelector('input[aria-label="会话名称"]'), 'renamed row');

			document.body.querySelectorAll<HTMLButtonElement>('[aria-label="从 Hermes 删除"]')[1].click();
			await tick();
			const confirm = await waitFor(() => byText('button', '删除'), 'confirm button');
			expect(api.deleteHermesSession).not.toHaveBeenCalled();
			confirm.click();
			await waitFor(() => vi.mocked(api.deleteHermesSession).mock.calls.length > 0, 'delete call');
			expect(api.deleteHermesSession).toHaveBeenCalledWith('tok', 'telegram-1');
			const titles = () =>
				Array.from(document.body.querySelectorAll<HTMLElement>('[data-halo-hermes-session-row]')).map((row) =>
					row.querySelector('.truncate')?.textContent?.trim()
				);
			await waitFor(() => !titles().includes('telegram 1'), 'row gone');
			expect(titles()[0]).toBe('改过的名字');
		} finally {
			user.set(prior);
		}
	});
});

