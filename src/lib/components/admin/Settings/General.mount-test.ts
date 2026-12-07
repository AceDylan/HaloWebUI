// Mounts the admin General settings in a domino DOM. The switches taken off this page
// (channels, admin details on the pending page) must keep their stored values: the whole
// admin config goes back to the server as it was loaded. "Default User Role" only shows
// while new sign-ups are allowed.
import { afterAll, beforeAll, describe, expect, it, vi, type Mock } from 'vitest';
import type { SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/settings');

type AdminConfig = Record<string, unknown>;

const api = vi.hoisted(() => ({
	stored: {
		SHOW_ADMIN_DETAILS: true,
		ENABLE_SIGNUP: false,
		DEFAULT_USER_ROLE: 'pending',
		ENABLE_API_KEY: true,
		ENABLE_API_KEY_ENDPOINT_RESTRICTIONS: false,
		API_KEY_ALLOWED_ENDPOINTS: '',
		JWT_EXPIRES_IN: '30d',
		ENABLE_CHANNELS: true,
		ENABLE_USER_WEBHOOKS: true,
		WEBUI_URL: 'https://halo.example',
		ENABLE_COMMUNITY_SHARING: false
	} as Record<string, unknown>,
	updateAdminConfig: null as unknown as Mock<[string, AdminConfig], Promise<AdminConfig>>
}));

vi.mock('$app/environment', () => ({
	browser: true,
	dev: false,
	building: false,
	version: 'test'
}));
vi.mock('$lib/constants', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	WEBUI_BUILD_HASH: '8169200c6e55d628f2e3c1657b47ceb029182656'
}));
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));
vi.mock('$lib/apis/auths', async (importOriginal) => {
	api.updateAdminConfig = vi.fn(async (_token: string, body: AdminConfig) => body);
	return {
		...(await importOriginal<typeof import('$lib/apis/auths')>()),
		getAdminConfig: vi.fn(async () => JSON.parse(JSON.stringify(api.stored))),
		updateAdminConfig: api.updateAdminConfig
	};
});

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
const rowOf = (root: ParentNode, labelText: string) => {
	const label = Array.from(root.querySelectorAll('div')).find(
		(el) => el.children.length === 0 && el.textContent?.trim() === labelText
	);
	return label?.closest('.glass-item') ?? null;
};

let target: HTMLDivElement;
let app: SvelteComponent | null = null;
let saveHandler: Mock<[], Promise<void>>;

describe('admin General settings', () => {
	beforeAll(async () => {
		const { writable } = await import('svelte/store');
		const stores = await import('$lib/stores');
		stores.user.set({ id: 'u-admin', role: 'admin', permissions: {} } as unknown as Parameters<
			typeof stores.user.set
		>[0]);
		stores.config.set({ version: '1.0.0' } as unknown as Parameters<typeof stores.config.set>[0]);
		const i18n = writable({
			language: 'en-US',
			t: (key: string, opts?: Record<string, unknown>) =>
				typeof opts?.defaultValue === 'string' ? opts.defaultValue : key,
			exists: () => false,
			on: () => {},
			off: () => {}
		});
		saveHandler = vi.fn(async () => {});
		const { default: General } = await import('./General.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new General({
			target,
			props: { saveHandler },
			context: new Map<string, unknown>([['i18n', i18n]])
		});
		await waitFor(() => rowOf(target, 'Enable New Sign Ups'), 'the sign-up switch');
	});
	afterAll(() => {
		app?.$destroy();
		target?.remove();
	});

	it('shows no update check, upstream docs, channels, pending-page or system webhook controls', () => {
		const text = target.textContent ?? '';
		for (const label of [
			'Check for updates',
			"See what's new",
			'Documentation',
			'Enable Channels',
			'Show Admin Details in Account Pending Overlay',
			'Webhook URL',
			'No expiration can pose security risks.'
		]) {
			expect(text).not.toContain(label);
		}
		const hrefs = Array.from(target.querySelectorAll('a')).map((a) => a.getAttribute('href'));
		expect(hrefs.length).toBeGreaterThan(0);
		expect(hrefs.filter((href) => String(href).includes('docs.openwebui'))).toEqual([]);
		expect(rowOf(target, 'Enable User Webhooks')).not.toBeNull();
		expect(rowOf(target, 'WebUI URL')).not.toBeNull();
	});

	it('shows the deployed commit as a link into the own repository, without hover', () => {
		const link = target.querySelector('[data-testid="build-commit"]');
		expect(link?.textContent?.trim()).toBe('8169200c');
		expect(link?.getAttribute('href')).toBe(
			'https://github.com/AceDylan/HaloWebUI/commit/8169200c6e55d628f2e3c1657b47ceb029182656'
		);
		const hrefs = Array.from(target.querySelectorAll('a')).map((a) => String(a.getAttribute('href')));
		expect(hrefs.every((href) => href.startsWith('https://github.com/AceDylan/HaloWebUI'))).toBe(true);
	});

	it('shows the default role only while sign-ups are on', async () => {
		expect(rowOf(target, 'Default User Role')).toBeNull();
		const toggle = rowOf(target, 'Enable New Sign Ups')?.querySelector('button[role="switch"]');
		(toggle as HTMLButtonElement).click();
		await waitFor(() => rowOf(target, 'Default User Role'), 'the default role select');
	});

	it('saves the switches it no longer shows with their stored values', async () => {
		// the test DOM does not turn a submit button's click into a form submit
		target.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
		await waitFor(() => api.updateAdminConfig.mock.calls.length > 0, 'the save request');
		const body = api.updateAdminConfig.mock.calls[0][1];
		expect(body.ENABLE_SIGNUP).toBe(true);
		expect(body.ENABLE_CHANNELS).toBe(true);
		expect(body.SHOW_ADMIN_DETAILS).toBe(true);
		expect(body.ENABLE_COMMUNITY_SHARING).toBe(false);
		expect(body.DEFAULT_USER_ROLE).toBe('pending');
		expect(body.JWT_EXPIRES_IN).toBe('30d');
		await waitFor(() => saveHandler.mock.calls.length > 0, 'the page save handler');
	});
});
