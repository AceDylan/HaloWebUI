// 「额度处理」 settings: the policy as Hermes has it, each change saved by itself with the revision it
// was read at, a refused save shows what is saved now, and an older gateway says so.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ getHermesQuotaPolicy: vi.fn(), saveHermesQuotaPolicy: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const defaults = {
	exhausted: 'pause', model_exhausted: 'pause', switch_model: false, switch_runner: false,
	resume: 'choice', handoff: true, recheck_minutes: 30
};
const PICK = [{ value: 'pause', label: '暂停问我' }, { value: 'auto', label: '按原有策略自动处理' }];
const response = (policy: Record<string, unknown> = {}, revision = 'r1') => ({
	policy: { ...defaults, ...policy }, defaults, revision,
	options: {
		exhausted: PICK, model_exhausted: PICK,
		resume: [{ value: 'choice', label: '我选择后才启用' }, { value: 'auto', label: '恢复后自动继续，不用问' }],
		recheck_minutes: [{ value: 10, label: '每 10 分钟' }, { value: 30, label: '每 30 分钟' }]
	},
	fixed: [
		{ key: 'network', label: '网络及临时故障', value: '沿用现有策略', hint: '' },
		{ key: 'decision_timeout', label: '等待决定超时', value: '永不自动继续' }
	]
});

let app: SvelteComponent;
let target: HTMLElement;
const row = (key: string) => target.querySelector(`[data-quota-policy-row="${key}"]`) as HTMLElement;
const click = async (el: Element | null) => {
	el!.dispatchEvent(new Event('click', { bubbles: true }));
	await sleep(10);
};
const mount = async () => {
	const { default: Panel } = await import('./QuotaPolicyPanel.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Panel({ target });
	await sleep(15);
};

beforeEach(() => {
	localStorage.token = 'tok';
	for (const fn of [...Object.values(api), ...Object.values(toast)]) fn.mockReset();
	api.getHermesQuotaPolicy.mockResolvedValue(response());
});
afterEach(() => {
	app?.$destroy();
	target?.remove();
});

describe('QuotaPolicyPanel', () => {
	it('shows the defaults the user asked for, and what cannot be changed', async () => {
		await mount();
		const picked = (key: string) => row(key).querySelector('[aria-checked="true"]')?.textContent;
		expect(picked('exhausted')).toBe('暂停问我');
		expect(picked('model_exhausted')).toBe('暂停问我');
		expect(picked('resume')).toBe('我选择后才启用');
		expect(row('switch_model').querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
		expect(row('switch_runner').textContent).toContain('关闭');
		expect(row('handoff').textContent).toContain('开启');
		expect(target.querySelector('[data-quota-policy-fixed="decision_timeout"]')?.textContent).toContain('永不自动继续');
		expect(target.querySelector('[data-quota-policy-reset]')).toBeFalsy();
	});

	it('saves one change at once, with the revision it read, and can go back to the defaults', async () => {
		await mount();
		api.saveHermesQuotaPolicy.mockResolvedValueOnce(response({ switch_runner: true }, 'r2'));
		await click(row('switch_runner').querySelector('[role="switch"]'));
		expect(api.saveHermesQuotaPolicy).toHaveBeenCalledWith('tok', { switch_runner: true }, 'r1');
		expect(row('switch_runner').textContent).toContain('已改');
		api.saveHermesQuotaPolicy.mockResolvedValueOnce(response({}, 'r3'));
		await click(target.querySelector('[data-quota-policy-reset]'));
		expect(api.saveHermesQuotaPolicy).toHaveBeenLastCalledWith('tok', defaults, 'r2');
		expect(target.querySelector('[data-quota-policy-reset]')).toBeFalsy();
	});

	it('changed elsewhere meanwhile: says so and shows what is saved', async () => {
		await mount();
		api.saveHermesQuotaPolicy.mockRejectedValueOnce(new Error('额度策略刚在别处改过，请刷新后再保存'));
		api.getHermesQuotaPolicy.mockResolvedValueOnce(response({ exhausted: 'auto' }, 'r9'));
		await click(row('recheck_minutes').querySelector('[data-value="10"]'));
		expect(toast.error.mock.calls[0][0]).toContain('别处改过');
		expect(row('exhausted').querySelector('[aria-checked="true"]')?.textContent).toBe('按原有策略自动处理');
	});

	it('an older gateway has no such policy: says what to do', async () => {
		api.getHermesQuotaPolicy.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));
		await mount();
		expect(target.querySelector('[role="alert"]')?.textContent).toContain('插件还没更新');
	});
});
