// Mounts 「技能与插件」 on the 消息网关 page: read only when opened, a skill switch goes to Hermes
// at once, a plugin switch is marked 待重启, the plugins carrying HaloWebUI have no switch, and the
// filter matches name or description.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ getHermesExtensions: vi.fn(), switchHermesExtension: vi.fn() }));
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

const DATA = (skillOn = true, pluginOn = true) => ({
	skills: [
		{ name: 'codex', category: 'runners', description: '交给 Codex', enabled: skillOn },
		{ name: 'video-studio', category: 'creative', description: '做视频', enabled: true }
	],
	plugins: [
		{ name: 'halowebui-teams', description: '协作台', source: 'user', enabled: true, switchable: false },
		{ name: 'rtk-rewrite', description: '改写命令', source: 'user', enabled: pluginOn, switchable: true }
	],
	plugins_apply_on_restart: true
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

const row = (name: string) => target.querySelector<HTMLElement>(`[data-hermes-extension="${name}"]`);
const switchOf = (name: string) => row(name)?.querySelector<HTMLButtonElement>('button[role="switch"]');
const button = (text: string) =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === text);

const mount = async () => {
	localStorage.token = 'tok';
	const { default: Panel } = await import('./HermesExtensions.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Panel({ target });
};

describe('HermesExtensions', () => {
	it('reads Hermes only when opened and switches a skill', async () => {
		api.getHermesExtensions.mockResolvedValue(DATA());
		api.switchHermesExtension.mockResolvedValue(DATA(false));
		await mount();
		expect(api.getHermesExtensions).not.toHaveBeenCalled();
		target.querySelector<HTMLButtonElement>('[data-hermes-extensions-toggle]')!.click();
		await waitFor(() => switchOf('codex'), 'the codex row');
		expect(api.getHermesExtensions).toHaveBeenCalledWith('tok');
		switchOf('codex')!.click();
		await waitFor(() => api.switchHermesExtension.mock.calls.length > 0, 'the switch');
		expect(api.switchHermesExtension).toHaveBeenCalledWith('tok', 'skills', 'codex', false);
		await waitFor(() => toast.success.mock.calls.length > 0, 'the toast');
		expect(String(toast.success.mock.calls[0][0])).toContain('下一轮对话起生效');
	});

	it('marks a plugin switch for the restart and keeps HaloWebUI own plugin on', async () => {
		api.getHermesExtensions.mockResolvedValue(DATA());
		api.switchHermesExtension.mockResolvedValue(DATA(true, false));
		await mount();
		target.querySelector<HTMLButtonElement>('[data-hermes-extensions-toggle]')!.click();
		(await waitFor(() => button('插件'), 'the plugin tab')).click();
		await waitFor(() => row('rtk-rewrite'), 'the plugin rows');
		expect(switchOf('halowebui-teams')).toBeFalsy();
		expect(row('halowebui-teams')!.textContent).toContain('常开');
		switchOf('rtk-rewrite')!.click();
		await waitFor(() => row('rtk-rewrite')?.textContent?.includes('待重启'), 'the restart mark');
		expect(api.switchHermesExtension).toHaveBeenCalledWith('tok', 'plugins', 'rtk-rewrite', false);
	});

	it('filters by name or description', async () => {
		api.getHermesExtensions.mockResolvedValue(DATA());
		await mount();
		target.querySelector<HTMLButtonElement>('[data-hermes-extensions-toggle]')!.click();
		await waitFor(() => row('codex'), 'the rows');
		const input = target.querySelector<HTMLInputElement>('input[type="search"]')!;
		input.value = '视频';
		input.dispatchEvent(new Event('input'));
		await waitFor(() => !row('codex'), 'the filtered rows');
		expect(row('video-studio')).toBeTruthy();
	});
});
