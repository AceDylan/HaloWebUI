// Mounts the Hermes part of the 消息网关 page: each platform with a switch (api_server has none),
// turning one off asks first and goes to hermes only after the confirm, a refused switch springs
// back, and a restart is asked for once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getHermesGateway: vi.fn(),
	switchHermesGatewayPlatform: vi.fn(),
	restartHermesGateway: vi.fn()
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(probe: () => T | null | undefined | false, what: string): Promise<T> => {
	const started = Date.now();
	for (;;) {
		const value = probe();
		if (value) return value;
		if (Date.now() - started > 8000) throw new Error(`timed out waiting for ${what}`);
		await sleep(15);
	}
};

const SNAP = (telegram = 'connected', enabled = true) => ({
	gateway: { state: 'running', active: 1 },
	platforms: [
		{ id: 'api_server', state: 'connected', enabled: true, switchable: false, error: null },
		{ id: 'qqbot', state: 'retrying', enabled: true, switchable: true, error: 'qq_auth' },
		{ id: 'telegram', state: telegram, enabled, switchable: true, error: null }
	]
});

let app: { $destroy: () => void } | null = null;
let target: HTMLElement;

beforeEach(() => {
	Object.values(api).forEach((fn) => fn.mockReset());
	toast.success.mockReset();
	toast.error.mockReset();
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	document.body.innerHTML = '';
	app = null;
});

const row = (id: string) => target.querySelector<HTMLElement>(`[data-hermes-platform="${id}"]`);
const switchOf = (id: string) => row(id)?.querySelector<HTMLButtonElement>('button[role="switch"]');
/** A dialog button by its text (skipping the section's own restart button when asked). */
const buttonByText = (text: string, dialogOnly = false) =>
	Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
		(b) =>
			b.textContent?.trim() === text &&
			!(dialogOnly && b.hasAttribute('data-hermes-gateway-restart'))
	);

const mount = async () => {
	localStorage.token = 'tok';
	const { writable } = await import('svelte/store');
	const i18n = writable({ language: 'zh-CN', t: (key: string) => key });
	const { default: Section } = await import('./HermesGatewaySection.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Section({ target, context: new Map<string, unknown>([['i18n', i18n]]) });
	await waitFor(() => row('telegram'), 'the telegram row');
};

describe('Hermes message gateway section', () => {
	it('lists each platform; api_server has no switch', async () => {
		api.getHermesGateway.mockResolvedValue(SNAP());
		await mount();
		expect(row('api_server')?.textContent).toContain('HaloWebUI 经它连接 Hermes');
		expect(switchOf('api_server')).toBeFalsy();
		expect(row('qqbot')?.textContent).toContain('重连中 · qq_auth');
		expect(switchOf('telegram')?.getAttribute('aria-checked')).toBe('true');
		expect(target.textContent).toContain('1 个任务进行中');
	});

	it('turns a platform off only after the confirm', async () => {
		api.getHermesGateway.mockResolvedValue(SNAP());
		api.switchHermesGatewayPlatform.mockResolvedValue(SNAP('off', false));
		await mount();
		switchOf('telegram')!.click();
		const confirm = await waitFor(() => buttonByText('关闭'), 'the confirm button');
		expect(api.switchHermesGatewayPlatform).not.toHaveBeenCalled();
		confirm.click();
		await waitFor(() => api.switchHermesGatewayPlatform.mock.calls.length === 1, 'the switch call');
		expect(api.switchHermesGatewayPlatform).toHaveBeenCalledWith('tok', 'telegram', false);
		await waitFor(() => row('telegram')?.textContent?.includes('已关闭'), 'the off state');
		expect(switchOf('telegram')?.getAttribute('aria-checked')).toBe('false');
	});

	it('springs back when hermes refuses to switch on', async () => {
		api.getHermesGateway.mockResolvedValue(SNAP('off', false));
		api.switchHermesGatewayPlatform.mockRejectedValue(
			'没找到 telegram 的凭据（.env 或 config.yaml），开不了'
		);
		await mount();
		switchOf('telegram')!.click();
		await waitFor(() => toast.error.mock.calls.length === 1, 'the error toast');
		expect(toast.error.mock.calls[0][0]).toContain('凭据');
		await waitFor(
			() => switchOf('telegram')?.getAttribute('aria-checked') === 'false',
			'the switch back off'
		);
	});

	it('restarts once after the confirm and says so', async () => {
		api.getHermesGateway.mockResolvedValue(SNAP());
		api.restartHermesGateway.mockResolvedValue({ restarting: true, active: 1 });
		await mount();
		target.querySelector<HTMLButtonElement>('[data-hermes-gateway-restart]')!.click();
		const confirm = await waitFor(() => buttonByText('重启', true), 'the restart confirm');
		expect(document.body.textContent).toContain('重启 Hermes 网关？');
		expect(api.restartHermesGateway).not.toHaveBeenCalled();
		confirm.click();
		await waitFor(() => api.restartHermesGateway.mock.calls.length === 1, 'the restart call');
		await waitFor(() => target.textContent?.includes('重启中…'), 'the restarting state');
		expect(target.querySelector<HTMLButtonElement>('[data-hermes-gateway-restart]')!.disabled).toBe(
			true
		);
	});

	it('says why when hermes cannot be read, with a retry', async () => {
		api.getHermesGateway.mockRejectedValueOnce(
			'这个 Hermes 还不支持在网页管理消息网关，更新 Hermes 并重载网关后再试'
		);
		api.getHermesGateway.mockResolvedValueOnce(SNAP());
		localStorage.token = 'tok';
		const { writable } = await import('svelte/store');
		const { default: Section } = await import('./HermesGatewaySection.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		app = new Section({
			target,
			context: new Map<string, unknown>([['i18n', writable({ t: (k: string) => k })]])
		});
		const retry = await waitFor(
			() => target.querySelector<HTMLButtonElement>('[data-hermes-gateway-retry]'),
			'the retry button'
		);
		expect(target.textContent).toContain('还不支持在网页管理消息网关');
		retry.click();
		await waitFor(() => row('telegram'), 'the rows after retry');
	});
});
