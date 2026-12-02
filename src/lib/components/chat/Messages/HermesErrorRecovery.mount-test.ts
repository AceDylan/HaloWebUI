// Mounts 「继续」 / 「换模型重试」, the buttons under a Hermes reply that ended in an error:
// 继续 goes out as a message, the model list is hermes' own (the composer's), and the model
// picked comes back as the hermes_options model / provider the regeneration runs with.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

vi.mock('$lib/apis/hermes', () => ({ getHermesModelOptions: vi.fn() }));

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

type Mounted = { $destroy: () => void };
let app: Mounted | null = null;
let target: HTMLElement | null = null;
const api = await import('$lib/apis/hermes');
const getModelOptions = vi.mocked(api.getHermesModelOptions);

const mount = async (props: Record<string, unknown> = {}) => {
	const { default: HermesErrorRecovery } = await import('./HermesErrorRecovery.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new HermesErrorRecovery({ target, props }) as unknown as Mounted;
	return target;
};
const panel = () => document.body.querySelector<HTMLElement>('[data-hermes-recovery-panel]');
const modelButtons = () =>
	Array.from(document.body.querySelectorAll<HTMLElement>('[data-hermes-recovery-model]'));

beforeEach(() => {
	(globalThis as unknown as { localStorage: Record<string, string> }).localStorage.token = 'tok';
	getModelOptions.mockResolvedValue({
		model: 'gpt-chat',
		provider: 'custom:relay',
		providers: [
			{ slug: 'custom:relay', name: 'relay', current: true, models: ['gpt-chat'] },
			{ slug: 'custom:deepseek-chat', name: 'deepseek', current: false, models: ['deepseek-chat'] },
			{
				slug: 'openai-codex',
				name: 'ChatGPT or Codex Subscription',
				current: false,
				models: ['gpt-6.2-sol']
			}
		]
	});
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	panel()?.remove();
	app = null;
	vi.clearAllMocks();
});

describe('HermesErrorRecovery', () => {
	it('shows only under the last finished Hermes reply with an error, outside read-only chats', async () => {
		const { showsHermesRecovery } = await import('./HermesErrorRecovery.svelte');
		const reply = { hermes: true, error: '模型没有响应', last: true, done: true, readOnly: false };
		expect(showsHermesRecovery(reply)).toBe(true);
		expect(showsHermesRecovery({ ...reply, hermes: false })).toBe(false);
		expect(showsHermesRecovery({ ...reply, error: null })).toBe(false);
		expect(showsHermesRecovery({ ...reply, last: false })).toBe(false);
		expect(showsHermesRecovery({ ...reply, done: false })).toBe(false);
		expect(showsHermesRecovery({ ...reply, readOnly: true })).toBe(false);
	});

	it('「继续」 sends 继续 once', async () => {
		const onContinue = vi.fn();
		const root = await mount({ onContinue });
		const button = root.querySelector<HTMLButtonElement>('[data-hermes-recovery-continue]')!;
		expect(button.textContent).toContain('继续');
		button.click();
		button.click();
		await sleep(5);
		expect(onContinue).toHaveBeenCalledTimes(1);
		expect(button.hasAttribute('disabled')).toBe(true);
	});

	it('「换模型重试」 lists hermes models, the default first, and marks the one that failed', async () => {
		const root = await mount({ usedModel: 'deepseek-chat' });
		root.querySelector<HTMLButtonElement>('[data-hermes-recovery-switch]')!.click();
		await waitFor(() => modelButtons().length === 3, 'the model list');
		expect(getModelOptions).toHaveBeenCalledTimes(1);
		expect(
			modelButtons().map((el) => el.querySelector('.halo-dispatch__name')!.textContent)
		).toEqual(['默认（gpt-chat）', 'deepseek-chat', 'gpt-6.2-sol']);
		const used = modelButtons().filter((el) => el.classList.contains('is-used'));
		expect(used.map((el) => el.getAttribute('data-hermes-recovery-model'))).toEqual([
			'custom:deepseek-chat\u0000deepseek-chat'
		]);
		expect(used[0].textContent).toContain('这次用的');
	});

	it('picking a model regenerates with it as hermes_options model / provider', async () => {
		const onRetryWithModel = vi.fn();
		const root = await mount({ onRetryWithModel });
		root.querySelector<HTMLButtonElement>('[data-hermes-recovery-switch]')!.click();
		await waitFor(() => modelButtons().length === 3, 'the model list');
		// no model recorded: the reply ran with the default
		expect(modelButtons()[0].classList.contains('is-used')).toBe(true);
		modelButtons()[2].click();
		await sleep(5);
		expect(onRetryWithModel).toHaveBeenCalledWith({
			model: 'gpt-6.2-sol',
			provider: 'openai-codex'
		});
		expect(panel()).toBeFalsy();
		expect(root.querySelector('[data-hermes-recovery-switch]')!.hasAttribute('disabled')).toBe(
			true
		);
	});

	it('the default goes back to hermes’ own model (empty model and provider)', async () => {
		const onRetryWithModel = vi.fn();
		const root = await mount({ onRetryWithModel, usedModel: 'deepseek-chat' });
		root.querySelector<HTMLButtonElement>('[data-hermes-recovery-switch]')!.click();
		await waitFor(() => modelButtons().length === 3, 'the model list');
		modelButtons()[0].click();
		await sleep(5);
		expect(onRetryWithModel).toHaveBeenCalledWith({ model: '', provider: '' });
	});

	it('says so when the list cannot be read, and reads it again on 重试', async () => {
		getModelOptions.mockRejectedValueOnce(new Error('502'));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const root = await mount();
		root.querySelector<HTMLButtonElement>('[data-hermes-recovery-switch]')!.click();
		const retry = await waitFor(
			() =>
				panel()?.textContent?.includes('没能读取') &&
				panel()!.querySelector<HTMLButtonElement>('button'),
			'the error'
		);
		retry.click();
		await waitFor(() => modelButtons().length === 3, 'the model list');
		expect(getModelOptions).toHaveBeenCalledTimes(2);
	});

	it('a second press closes the list', async () => {
		const root = await mount();
		const toggle = root.querySelector<HTMLButtonElement>('[data-hermes-recovery-switch]')!;
		toggle.click();
		await waitFor(() => modelButtons().length === 3, 'the model list');
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		toggle.click();
		await waitFor(() => !panel(), 'closed');
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
	});
});
