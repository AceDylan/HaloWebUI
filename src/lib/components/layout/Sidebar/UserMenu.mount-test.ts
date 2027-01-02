// Mounts the real avatar menu the way the page's top-right avatar does — no
// sidebar-only props. Regression guard for "Hermes 会话" being reachable from
// only one of the two avatar menus on screen.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get, writable } from 'svelte/store';
import type { Model } from '$lib/stores';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

vi.mock('$app/navigation', () => ({ goto: vi.fn(async () => {}) }));
vi.mock('$lib/apis/auths', () => ({ userSignOut: vi.fn(async () => {}) }));
const bookmarksApi = vi.hoisted(() => ({ getBookmarks: vi.fn(async () => [] as any[]) }));
vi.mock('$lib/apis/bookmarks', () => bookmarksApi);
// bits-ui's floating and focus machinery needs a real layout engine; the menu's
// own items are what is under test.
vi.mock('bits-ui', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	return { DropdownMenu: { Root: PassThrough, Trigger: PassThrough, Content: PassThrough } };
});
// The icon barrel is thousands of modules, slower to load than the test may take.
vi.mock('lucide-svelte', async () => {
	const { default: PassThrough } = await import('$lib/test-support/PassThrough.svelte');
	return { Bookmark: PassThrough, MessageSquareWarning: PassThrough, Medal: PassThrough, Rocket: PassThrough };
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('UserMenu', () => {
	let target: HTMLElement;
	let component: { $destroy: () => void } | null = null;

	beforeEach(() => {
		target = document.createElement('div');
		document.body.appendChild(target);
		(localStorage as any).token = 'tok';
		bookmarksApi.getBookmarks.mockReset();
		bookmarksApi.getBookmarks.mockResolvedValue([]);
	});

	const mountMenu = async (props: Record<string, unknown> = { show: true, role: 'admin' }) => {
		const { default: UserMenu } = await import('./UserMenu.svelte');
		component = new UserMenu({
			target,
			props,
			context: new Map([['i18n', writable({ t: (key: string) => key })]])
		});
		await settle();
	};
	// (domino answers a miss with undefined)
	const bookmarksItem = () =>
		document.querySelector('[data-halo-user-menu-item="bookmarks"]') ?? null;

	afterEach(() => {
		component?.$destroy();
		component = null;
		target.remove();
	});

	it('opens the Hermes sessions dialog from any avatar menu', async () => {
		const stores = await import('$lib/stores');
		stores.showHermesSessions.set(false);
		stores.mobile.set(true);
		stores.showSidebar.set(true);

		const { default: UserMenu } = await import('./UserMenu.svelte');
		component = new UserMenu({
			target,
			props: { show: true, role: 'admin' },
			context: new Map([['i18n', writable({ t: (key: string) => key })]])
		});
		await settle();

		const item = document.querySelector(
			'[data-halo-user-menu-item="hermes-sessions"]'
		) as HTMLElement | null;
		expect(item).not.toBeNull();

		item!.dispatchEvent(new Event('click', { bubbles: true }));
		await settle();

		expect(get(stores.showHermesSessions)).toBe(true);
		expect(get(stores.showSidebar)).toBe(false);
	});

	it('lists 收藏 only once there is something in it, asking when the menu opens', async () => {
		const stores = await import('$lib/stores');
		stores.bookmarksState.set('unknown');
		await mountMenu({ show: false, role: 'admin' });
		expect(bookmarksApi.getBookmarks).not.toHaveBeenCalled(); // closed: not asked

		component!.$destroy();
		component = null;
		await mountMenu();
		expect(bookmarksApi.getBookmarks).toHaveBeenCalledWith('tok');
		expect(get(stores.bookmarksState)).toBe('none');
		expect(bookmarksItem()).toBeNull();

		// a reply kept elsewhere (ResponseMessage): listed at once, nothing asked
		bookmarksApi.getBookmarks.mockClear();
		stores.bookmarksState.set('some');
		await settle();
		expect(bookmarksItem()).not.toBeNull();
		expect(bookmarksApi.getBookmarks).not.toHaveBeenCalled();
	});

	it('opens 收藏 from the menu when there are kept replies', async () => {
		const stores = await import('$lib/stores');
		stores.bookmarksState.set('unknown');
		stores.showBookmarks.set(false);
		stores.mobile.set(false);
		bookmarksApi.getBookmarks.mockResolvedValue([{ id: 'b1' }]);
		await mountMenu();
		expect(get(stores.bookmarksState)).toBe('some');

		const item = bookmarksItem() as HTMLElement | null;
		expect(item).not.toBeNull();
		item!.dispatchEvent(new Event('click', { bubbles: true }));
		await settle();
		expect(get(stores.showBookmarks)).toBe(true);
	});

	it('asks again after a failed answer, and not at all once it knows there are none', async () => {
		const stores = await import('$lib/stores');
		stores.bookmarksState.set('none');
		await mountMenu();
		expect(bookmarksApi.getBookmarks).not.toHaveBeenCalled();
		expect(bookmarksItem()).toBeNull();

		component!.$destroy();
		component = null;
		stores.bookmarksState.set('unknown');
		bookmarksApi.getBookmarks.mockRejectedValueOnce('offline');
		await mountMenu();
		expect(get(stores.bookmarksState)).toBe('unknown');
		expect(bookmarksItem()).toBeNull();
	});

	it('opens a Hermes chat that already says which page this is, unsent', async () => {
		const stores = await import('$lib/stores');
		const { goto } = await import('$app/navigation');
		const item = () => document.querySelector('[data-halo-user-menu-item="page-feedback"]') ?? null;
		stores.models.set([{ id: 'gpt-6', name: 'gpt-6' }] as unknown as Model[]);
		await mountMenu();
		expect(item()).toBeNull(); // nobody to send it to

		stores.models.set([{ id: 'hermes-agent', name: 'hermes-agent' }] as unknown as Model[]);
		await settle();
		(item() as HTMLElement).dispatchEvent(new Event('click', { bubbles: true }));
		await settle();
		const url = new URL(vi.mocked(goto).mock.lastCall![0] as string, 'http://localhost');
		expect(url.pathname).toBe('/');
		expect(url.searchParams.get('fresh-chat')).toBe('true');
		expect(url.searchParams.get('models')).toBe('hermes-agent');
		expect(url.searchParams.get('q')).toContain('- 项目：HaloWebUI\n- 页面：/');
		stores.models.set([]);
	});

	it('leads to the medals while the games’ touches are on', async () => {
		const { settings } = await import('$lib/stores');
		const item = () => document.querySelector('[data-halo-user-menu-item="feats"]');
		await mountMenu();
		expect(item()?.textContent).toContain('成就墙');
		settings.set({ playLayer: false } as never);
		await settle();
		expect(item()).toBeFalsy();
		settings.set({} as never);
	});
});
