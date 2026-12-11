// Mounts the real settings layout (src/routes/(app)/settings/+layout.svelte) and checks the
// grouped navigation: who sees which entries, which one is marked current, and the phone
// picker that replaced the sixteen-chip sideways strip.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/settings/interface');

vi.mock('$app/environment', () => ({ browser: true, dev: false, building: false, version: 'test' }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	const page = writable({ url: new URL('http://localhost/settings/interface') });
	return { page, navigating: writable(null), updated: { subscribe: writable(false).subscribe } };
});
type PageStore = { set: (value: { url: URL }) => void };
vi.mock('$app/navigation', () => ({
	goto: async (href: string) => {
		const { page } = await import('$app/stores');
		(page as unknown as PageStore).set({ url: new URL(href, 'http://localhost') });
	},
	invalidate: async () => {},
	invalidateAll: async () => {},
	beforeNavigate: () => {},
	afterNavigate: () => {}
}));
vi.mock('$lib/services/models', () => ({
	ensureModels: vi.fn(async () => []),
	refreshModels: vi.fn(async () => [])
}));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(probe: () => T | null | undefined | false, label: string) => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value as T;
		if (Date.now() - started > 8000) throw new Error(`timed out waiting for ${label}`);
		await sleep(15);
	}
};

let target: HTMLElement;
let app: { $destroy: () => void } | null = null;

const mountLayout = async (role: 'admin' | 'user', url: string) => {
	const { writable } = await import('svelte/store');
	const stores = await import('$lib/stores');
	const { page } = await import('$app/stores');
	(page as unknown as PageStore).set({ url: new URL(url, 'http://localhost') });
	stores.user.set({ id: 'u-test', role, name: 'Test' } as unknown as Parameters<typeof stores.user.set>[0]);
	const i18n = writable({ language: 'zh-CN', t: (key: string) => key, on: () => {}, off: () => {} });
	const { default: Layout } = await import('../../../routes/(app)/settings/+layout.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Layout({ target, context: new Map<string, unknown>([['i18n', i18n]]) });
	await waitFor(() => target.querySelector('#settings-tabs-container'), 'side nav');
};

const textsOf = (selector: string) =>
	Array.from(target.querySelectorAll(selector)).map((a) => (a.textContent ?? '').trim());
const sideLinks = () => textsOf('#settings-tabs-container > a');
const current = () => textsOf('#settings-tabs-container > a[aria-current="page"]');

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

describe('settings layout navigation', () => {
	it('gives a family member six personal pages and no group headings', async () => {
		await mountLayout('user', '/settings/interface');
		expect(sideLinks()).toEqual(['外观与交互', '账号与通知', '对话与数据', '语音与朗读', '模型接口', '工具与 MCP']);
		expect(target.textContent).not.toContain('AI 能力');
	});

	it('gives the admin three labelled groups; old User-Agent / 图片生成 entries are gone', async () => {
		await mountLayout('admin', '/settings/models?section=images');
		const text = target.querySelector('#settings-tabs-container')?.textContent ?? '';
		for (const label of ['我的', 'AI 能力', '系统']) expect(text).toContain(label);
		expect(sideLinks()).toHaveLength(14);
		expect(sideLinks()).not.toContain('User-Agent');
		expect(current()).toEqual(['模型']);
	});

	it('marks 家庭成员 (not 账号与通知) on the users tab of the account page', async () => {
		await mountLayout('admin', '/settings/account?tab=users');
		expect(current()).toEqual(['家庭成员']);
	});

	it('phone picker names the open page and lists every page by group when tapped', async () => {
		await mountLayout('admin', '/settings/web-search');
		const picker = target.querySelector('[data-testid="settings-picker"]') as HTMLElement;
		const button = picker.querySelector('button') as HTMLButtonElement;
		expect(button.textContent).toContain('联网搜索');
		expect(button.textContent).toContain('AI 能力');
		expect(picker.querySelector('#settings-picker-panel')).toBeFalsy();
		button.click();
		const panel = await waitFor(() => picker.querySelector('#settings-picker-panel'), 'picker panel');
		expect(panel.querySelectorAll('a')).toHaveLength(14);
		expect(panel.querySelector('a[aria-current="page"]')?.textContent).toContain('联网搜索');
		// choosing a page (a URL change) closes it again
		const { goto } = await import('$app/navigation');
		await goto('/settings/analytics');
		await waitFor(() => !picker.querySelector('#settings-picker-panel'), 'picker to close');
		expect(button.textContent).toContain('用量统计');
	});
});
