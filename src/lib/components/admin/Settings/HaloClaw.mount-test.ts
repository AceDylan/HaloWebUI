// Mounts the 消息网关 settings page. The Hermes options panel says
// 「思考强度高 … 去修改」 and links here, so the thinking-level select must use
// the same words (高/超高), not the raw values (high/xhigh). The page has no
// thinking-budget field: saving must leave a budget set through the API alone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getHaloClawConfig: vi.fn(),
	updateHaloClawConfig: vi.fn(),
	getGateways: vi.fn(async () => []),
	createGateway: vi.fn(),
	updateGateway: vi.fn(),
	toggleGateway: vi.fn(),
	deleteGateway: vi.fn()
}));
vi.mock('$lib/apis', () => ({ getModels: vi.fn(async () => []) }));
vi.mock('$lib/apis/haloclaw', () => api);
vi.mock('$lib/apis/hermes', () => ({
	getHermesGateway: vi.fn(async () => ({ gateway: { state: 'running', active: 0 }, platforms: [] })),
	switchHermesGatewayPlatform: vi.fn(),
	restartHermesGateway: vi.fn()
}));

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

const SAVED = {
	enabled: true,
	default_model: '',
	max_history: 20,
	rate_limit: 7,
	default_reasoning_effort: 'high',
	default_max_thinking_tokens: 8192,
	anthropic_effort_passthrough: true
};

let app: { $destroy: () => void } | null = null;
let target: HTMLElement;

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

const all = <T extends Element>(selector: string) =>
	Array.from(target.querySelectorAll<T>(selector));

const mount = async () => {
	localStorage.token = 'tok';
	const { writable } = await import('svelte/store');
	const i18n = writable({ language: 'zh-CN', t: (key: string) => key });
	const { default: HaloClaw } = await import('./HaloClaw.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new HaloClaw({
		target,
		props: { saveHandler: vi.fn() },
		context: new Map<string, unknown>([['i18n', i18n]])
	});
	return waitFor(
		() =>
			all<HTMLSelectElement>('select').find((el) =>
				Array.from(el.querySelectorAll('option')).some((o) => o.value === 'xhigh')
			),
		'the thinking-level select'
	);
};

describe('HaloClaw settings', () => {
	it('names the thinking levels the way the Hermes panel does', async () => {
		api.getHaloClawConfig.mockResolvedValue({ ...SAVED });
		const select = await mount();
		const options = Array.from(select.querySelectorAll('option')).map((o) => [
			o.value,
			(o.textContent ?? '').trim()
		]);
		expect(options).toEqual([
			['none', '关闭'],
			['low', '低'],
			['medium', '中'],
			['high', '高'],
			['xhigh', '超高'],
			['max', '最大']
		]);
	});

	it('has no thinking budget field and saves without touching the stored budget', async () => {
		api.getHaloClawConfig.mockResolvedValue({ ...SAVED });
		api.updateHaloClawConfig.mockImplementation(
			async (_token: string, body: Record<string, unknown>) => ({ ...SAVED, ...body })
		);
		await mount();

		const text = target.textContent ?? '';
		expect(text).not.toContain('Default Thinking Budget (Tokens)');
		expect(text).toContain('Default Reasoning Effort');
		expect(text).toContain('Anthropic Effort Passthrough');
		// Only 最大历史 and 速率限制 are numbers now.
		expect(all('input[type="number"]')).toHaveLength(2);

		// The fields render before the config arrives; wait for the saved rate limit.
		const rateLimit = await waitFor(
			() => all<HTMLInputElement>('input[type="number"]').find((el) => el.value === '7'),
			'the saved rate limit'
		);
		rateLimit.value = '12';
		rateLimit.dispatchEvent(new Event('input'));

		const save = await waitFor(
			() => all<HTMLButtonElement>('button').find((el) => (el.textContent ?? '').trim() === 'Save'),
			'the save button'
		);
		save.click();
		await waitFor(() => api.updateHaloClawConfig.mock.calls.length > 0, 'the save call');

		const body = api.updateHaloClawConfig.mock.calls[0][1];
		expect(body).toMatchObject({ rate_limit: 12, default_reasoning_effort: 'high' });
		// The backend only writes default_max_thinking_tokens when it is sent.
		expect(body).not.toHaveProperty('default_max_thinking_tokens');
	});
});
