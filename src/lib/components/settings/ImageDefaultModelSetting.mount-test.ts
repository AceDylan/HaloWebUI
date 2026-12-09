// Mounts the 默认生图模型 card in a domino DOM: the server-side setting with its candidates, what
// Hermes draws with (and a way to send it again when they differ), and 「恢复默认」.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/settings/models?section=images');

vi.mock('$app/environment', () => ({
	browser: true,
	dev: false,
	building: false,
	version: 'test'
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

const candidates = [
	{ id: 'm-img', name: 'gpt-image', connection: 'cch', provider: 'openai' },
	{ id: 'm-gem', name: 'gemini-nano-banana-3', connection: 'cpa', provider: 'gemini' }
];
const api = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), sync: vi.fn() }));
vi.mock('$lib/apis/image-default-model', () => ({
	getImageDefaultModel: api.get,
	setImageDefaultModel: api.set,
	syncImageDefaultModelToHermes: api.sync
}));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (probe: () => unknown, label: string, timeout = 5000) => {
	const started = Date.now();
	while (!probe()) {
		if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${label}`);
		await sleep(15);
	}
};

const state = (over: Record<string, unknown> = {}) => ({
	model: null,
	name: null,
	available: null,
	candidates,
	default_id: 'm-img',
	hermes_wanted: { engine: 'gpt-image', google_model: '', same_model: true },
	hermes: {
		engine: 'gpt-image',
		google_model: 'gemini-nano-banana-3',
		engines: ['gpt-image', 'google']
	},
	...over
});

let target: HTMLElement | undefined;
let app: { $destroy: () => void } | undefined;

const el = (selector: string) => target?.querySelector(selector) as HTMLElement;

const mount = async () => {
	(globalThis as unknown as { localStorage: { token: string } }).localStorage = { token: 'tok' };
	const { default: Card } = await import('./ImageDefaultModelSetting.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Card({ target });
	await waitFor(() => api.get.mock.calls.length > 0, 'load');
	await sleep(30);
};

afterEach(() => {
	app?.$destroy();
	target?.remove();
	Object.values(api).forEach((fn) => fn.mockReset());
	Object.values(toasts).forEach((fn) => fn.mockReset());
});

describe('默认生图模型 setting', () => {
	it('the default is the model it draws with, listed once; Hermes in step, nothing to reset or sync', async () => {
		api.get.mockResolvedValue(state());
		await mount();
		expect(target?.textContent).toContain('默认生图模型');
		expect(target?.textContent).toContain('gpt-image · cch（默认）');
		expect(target?.textContent).not.toContain('沿用原来的逻辑');
		expect(el('[data-image-default-model-hermes]').textContent).toContain('Hermes 当前：gpt-image');
		expect(el('[data-image-default-model-reset]')).toBeFalsy();
		expect(el('[data-image-default-model-resync]')).toBeFalsy();
	});

	it('Hermes out of step is said, and 同步到 Hermes sends it again', async () => {
		const google = { engine: 'google', google_model: 'gemini-nano-banana-3', same_model: true };
		api.get.mockResolvedValue(
			state({
				model: 'm-gem',
				name: 'gemini-nano-banana-3',
				available: true,
				hermes_wanted: google
			})
		);
		api.sync.mockResolvedValue(
			state({
				model: 'm-gem',
				name: 'gemini-nano-banana-3',
				available: true,
				hermes_wanted: google,
				hermes: { engine: 'google', google_model: 'gemini-nano-banana-3', engines: [] }
			})
		);
		await mount();
		const hermes = el('[data-image-default-model-hermes]');
		expect(hermes.textContent).toContain('应为 Google（gemini-nano-banana-3）');
		el('[data-image-default-model-resync]').click();
		await waitFor(() => api.sync.mock.calls.length === 1, 'sync');
		await sleep(30);
		expect(toasts.success).toHaveBeenCalledWith('已同步到 Hermes');
		expect(el('[data-image-default-model-hermes]').textContent).toContain(
			'Hermes 当前：Google（gemini-nano-banana-3）'
		);
		expect(el('[data-image-default-model-resync]')).toBeFalsy();
	});

	it('a stored model that is gone is shown, and 恢复默认 clears it; a failed Hermes sync warns', async () => {
		api.get.mockResolvedValue(
			state({ model: 'm-old', name: null, available: false, candidates: [] })
		);
		api.set.mockResolvedValue(state({ hermes: { error: '连不上 Hermes' } }));
		await mount();
		expect(el('[data-image-default-model-unavailable]')).toBeTruthy();
		el('[data-image-default-model-reset]').click();
		await waitFor(() => api.set.mock.calls.length === 1, 'reset');
		expect(api.set.mock.calls[0][1]).toBeNull();
		await sleep(30);
		expect(toasts.warning.mock.calls[0][0]).toContain('同步到 Hermes 失败：连不上 Hermes');
		expect(el('[data-image-default-model-hermes]').textContent).toContain('读取 Hermes 失败');
	});

	it('a model Hermes has no route for says Hermes stays on gpt-image', async () => {
		api.get.mockResolvedValue(
			state({
				model: 'm-dalle',
				name: 'dall-e-3',
				available: true,
				hermes_wanted: { engine: 'gpt-image', google_model: '', same_model: false }
			})
		);
		await mount();
		expect(target?.textContent).toContain('Hermes 没有这个模型的线路');
	});
});
