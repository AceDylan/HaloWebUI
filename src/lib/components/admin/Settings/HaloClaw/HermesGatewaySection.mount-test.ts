// Mounts the Hermes part of the 消息网关 page: each platform with a switch (api_server has none),
// turning one off asks first and goes to hermes only after the confirm, a refused switch springs
// back, and a restart is asked for once. The emergency stop asks first (with a reason) and lifts
// in one click; the recent errors are read only when opened.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getHermesGateway: vi.fn(),
	switchHermesGatewayPlatform: vi.fn(),
	restartHermesGateway: vi.fn(),
	setHermesEstop: vi.fn(),
	getHermesRecentErrors: vi.fn()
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
			!(
				dialogOnly &&
				(b.hasAttribute('data-hermes-gateway-restart') || b.hasAttribute('data-hermes-estop'))
			)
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

	it('pauses new work after a confirm with a reason, and resumes in one click', async () => {
		api.getHermesGateway.mockResolvedValue({
			...SNAP(),
			estop: { engaged: false, reason: null, engaged_at: null }
		});
		api.setHermesEstop.mockResolvedValueOnce({
			engaged: true,
			reason: '维护',
			engaged_at: new Date().toISOString()
		});
		api.setHermesEstop.mockResolvedValueOnce({ engaged: false, reason: null, engaged_at: null });
		await mount();
		const pause = target.querySelector<HTMLButtonElement>('[data-hermes-estop]')!;
		expect(pause.textContent?.trim()).toBe('暂停');
		pause.click();
		const confirm = await waitFor(() => buttonByText('暂停', true), 'the pause confirm');
		expect(document.body.textContent).toContain('暂停 Hermes 新任务？');
		const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
			'textarea, input[type="text"], input:not([type])'
		)!;
		field.value = '维护';
		field.dispatchEvent(new Event('input'));
		expect(api.setHermesEstop).not.toHaveBeenCalled();
		confirm.click();
		await waitFor(() => api.setHermesEstop.mock.calls.length === 1, 'the pause call');
		expect(api.setHermesEstop).toHaveBeenCalledWith('tok', true, '维护');
		const banner = await waitFor(
			() => target.querySelector('[data-hermes-estop-banner]'),
			'the paused banner'
		);
		expect(banner.textContent).toContain('已暂停新任务 · 维护');
		expect(target.querySelector('[data-hermes-gateway-state]')?.textContent).toContain('已暂停新任务');

		const resume = target.querySelector<HTMLButtonElement>('[data-hermes-estop]')!;
		expect(resume.textContent?.trim()).toBe('恢复');
		resume.click();
		await waitFor(() => api.setHermesEstop.mock.calls.length === 2, 'the resume call');
		expect(api.setHermesEstop.mock.calls[1]).toEqual(['tok', false, '']);
		await waitFor(() => !target.querySelector('[data-hermes-estop-banner]'), 'the banner gone');
	});

	it('hides the stop when the hermes plugin predates it', async () => {
		api.getHermesGateway.mockResolvedValue({ ...SNAP(), estop: null });
		await mount();
		expect(target.querySelector('[data-hermes-estop]')).toBeFalsy();
	});

	it('reads the recent errors only when opened', async () => {
		api.getHermesGateway.mockResolvedValue(SNAP());
		api.getHermesRecentErrors.mockResolvedValue([
			{
				at: '2026-12-19 09:11:14',
				level: 'ERROR',
				logger: 'gateway.run',
				message: 'Fatal telegram adapter error',
				detail: 'RuntimeError: boom',
				count: 2
			}
		]);
		await mount();
		expect(api.getHermesRecentErrors).not.toHaveBeenCalled();
		target.querySelector<HTMLButtonElement>('[data-hermes-errors-toggle]')!.click();
		const list = await waitFor(
			() => target.querySelector('[data-hermes-errors-list]'),
			'the error list'
		);
		expect(list.textContent).toContain('Fatal telegram adapter error');
		expect(list.textContent).toContain('× 2');
		expect(list.textContent).toContain('RuntimeError: boom');
		expect(api.getHermesRecentErrors).toHaveBeenCalledWith('tok');
	});

	it('points to the server when the log cannot be read', async () => {
		api.getHermesGateway.mockResolvedValue(SNAP());
		api.getHermesRecentErrors.mockRejectedValue('连不上 Hermes：连接失败');
		await mount();
		target.querySelector<HTMLButtonElement>('[data-hermes-errors-toggle]')!.click();
		await waitFor(() => target.textContent?.includes('journalctl --user -u hermes-gateway'), 'the hint');
		expect(target.textContent).toContain('连不上 Hermes');
	});
});
