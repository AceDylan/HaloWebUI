import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
const api = vi.hoisted(() => ({ getRunnerStats: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
const sleep = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const run = (agent = 'officlaude') => ({
	run_id: 'r1',
	agent,
	status: 'error',
	failure_kind: 'official_limit',
	started_at: Date.now() / 1000,
	ended_at: null,
	duration_s: 600,
	cost_usd: 2,
	turns: 10,
	tool_calls: 5,
	model: 'claude',
	cwd: '/root/HaloWebUI',
	project: 'HaloWebUI',
	origin: 'telegram',
	parent_run: '',
	title: '继续修改'
});
let Component: any;
let app: any;
let target: any;
beforeAll(async () => {
	Component = (await import('./RunnerUsage.svelte')).default;
}, 120_000);
const mount = async () => {
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Component({ target, props: { days: 7 } });
	await sleep();
};
afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
	api.getRunnerStats.mockReset();
});

describe('runner usage page', () => {
	it('shows per-run metrics, quota warnings and a daily table; changing days reloads', async () => {
		api.getRunnerStats.mockImplementation(async (_token: string, days: number) => ({
			days,
			runs: [
				run(),
				{ ...run('agy'), run_id: 'r2', cost_usd: null, failure_kind: '', status: 'question' },
				{ ...run('reclaude'), run_id: 'r3', failure_kind: 'quota_window' },
				{
					...run('codex'),
					run_id: 'r4',
					status: 'success',
					failure_kind: '',
					cost_usd: 3.58,
					cost_estimated: true,
					cost_partial: true,
					model: 'sample-model',
					tokens: { input: 271279, cached: 1257472, output: 6724 }
				}
			],
			quota: {
				available: true,
				checked_at: Date.now() / 1000,
				windows: [{ key: 'five_hour', label: '5 小时', utilization: 94, resets_at: null }]
			}
		}));
		await mount();
		expect(target.textContent).toContain('订阅实际账单另计');
		const quotaAlert = target.querySelector('[role="alert"]');
		expect(quotaAlert.textContent).toContain('剩余 6%');
		expect(quotaAlert.textContent).toContain('已用 94%');
		expect(quotaAlert.textContent).toContain('额度即将用完');
		expect(target.querySelector('[data-halo-runner-rows]').textContent).toContain('$2.00');
		expect(target.textContent).toContain('1 次费用缺失');
		// codex reports tokens only: Hermes' estimate is marked ≈ and explains itself
		const estimated = target.querySelector('[data-halo-runner-cost-estimated]');
		expect(estimated.textContent).toContain('≈$3.58');
		expect(estimated.textContent).toContain('部分费用');
		expect(estimated.getAttribute('title')).toContain('缓存 126 万');
		expect(target.textContent).toContain('按实际模型及价目表估算 $3.58');
		expect(target.textContent).toContain('部分费用');
		const rows = target.querySelector('[data-halo-runner-rows]').textContent;
		expect(rows).toContain('等你回答');
		// quota_window (reclaude's rolling window) counts as a quota stop too
		expect(rows.match(/额度中断/g)).toHaveLength(2);
		const button = Array.from(target.querySelectorAll('button')).find(
			(b: any) => b.textContent === '查看每日明细'
		) as any;
		button.click();
		await sleep();
		expect(target.textContent).toContain('隐藏每日明细');
		app.$set({ days: 30 });
		await sleep();
		expect(api.getRunnerStats.mock.calls.at(-1)[1]).toBe(30);
	});
	it('shows offiagy Gemini 5-hour window before Weekly Limit Remaining and hides Claude/GPT windows', async () => {
		const now = Date.now() / 1000;
		api.getRunnerStats.mockResolvedValue({
			days: 7,
			runs: [run('offiagy')],
			quota: {
				runner: 'officlaude',
				available: false,
				checked_at: now,
				windows: [],
				notice: '暂时无法获取官方 Claude的实时额度'
			},
			quotas: [
				{
					runner: 'officlaude',
					available: false,
					checked_at: now,
					windows: [],
					notice: '暂时无法获取官方 Claude的实时额度'
				},
				{
					runner: 'offiagy',
					label: 'offiagy',
					available: true,
					checked_at: now,
					windows: [
						{ key: 'five_hour', label: 'Claude/GPT 5 小时', utilization: 12, resets_at: null },
						{ key: 'seven_day', label: 'Claude/GPT 每周', utilization: 3, resets_at: null },
						{ key: 'gemini_weekly', label: 'Gemini 每周（Weekly Limit）', utilization: 5, resets_at: null },
						{ key: 'gemini_five_hour', label: 'Gemini 5 小时', utilization: 12, resets_at: null },
						{ key: 'argon_weekly', label: 'Argon 每周', utilization: 2, resets_at: null },
						{ key: 'argon_five_hour', label: 'Argon 5 小时', utilization: 8, resets_at: null }
					]
				}
			]
		});
		await mount();
		const card = target.querySelector('[data-halo-runner-quota="offiagy"]');
		expect(card.textContent).toContain('offiagy（AGY · Google 账号）Gemini 额度');
		expect(card.textContent).toContain('Gemini 每周（Weekly Limit）');
		expect(card.textContent).toContain('剩余 95%');
		expect(card.textContent).toContain('剩余 88%');
		expect(card.textContent).not.toContain('Claude/GPT');
		const keys = Array.from(card.querySelectorAll('[data-halo-quota-window]')).map((el: any) =>
			el.getAttribute('data-halo-quota-window')
		);
		expect(keys).toEqual(['gemini_five_hour', 'gemini_weekly', 'argon_five_hour', 'argon_weekly']);
		expect(target.querySelector('[data-halo-runner-quota="officlaude"]')).toBeFalsy();
		expect(target.textContent).toContain('暂时无法获取官方 Claude的实时额度');
		api.getRunnerStats.mockReset();
	});
	it('shows Hermes logged-in Codex OAuth quota card with plan and banked resets', async () => {
		const now = Date.now() / 1000;
		api.getRunnerStats.mockResolvedValue({
			days: 7,
			runs: [run('codex')],
			quota: {
				runner: 'officlaude',
				available: true,
				checked_at: now,
				windows: [{ key: 'five_hour', label: '5 小时', utilization: 20, resets_at: null }]
			},
			quotas: [
				{
					runner: 'officlaude',
					available: true,
					checked_at: now,
					windows: [{ key: 'five_hour', label: '5 小时', utilization: 20, resets_at: null }]
				},
				{
					runner: 'openai-codex',
					label: 'Hermes Codex',
					plan: 'Plus',
					banked_resets: 2,
					available: true,
					checked_at: now,
					windows: [{ key: 'weekly', label: '每周', utilization: 83, resets_at: '2026-11-26T03:04:25+00:00' }]
				}
			]
		});
		await mount();
		const codexCard = target.querySelector('[data-halo-runner-quota="openai-codex"]');
		expect(codexCard).toBeTruthy();
		expect(codexCard.textContent).toContain('Codex（Hermes 已登录 · Plus）额度');
		expect(codexCard.textContent).toContain('备用重置 2 次');
		expect(codexCard.textContent).toContain('每周');
		expect(codexCard.textContent).toContain('剩余 17%');
		expect(codexCard.textContent).toContain('已用 83%');
		expect(codexCard.querySelector('[data-halo-quota-window="weekly"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-runner-quota="officlaude"]')).toBeTruthy();
	});
	it('keeps the latest range when an older request finishes later and shows retryable errors', async () => {
		let finishOld: (value: any) => void = () => {};
		api.getRunnerStats.mockImplementationOnce(() => new Promise((r) => (finishOld = r)));
		await mount();
		api.getRunnerStats.mockResolvedValueOnce({ days: 30, runs: [run('codex')] });
		app.$set({ days: 30 });
		await sleep();
		finishOld({ days: 7, runs: [run('officlaude')] });
		await sleep();
		expect(target.querySelector('[data-halo-runner-rows]').textContent).toContain('codex');
		expect(target.querySelector('[data-halo-runner-rows]').textContent).not.toContain(
			'官方 Claude'
		);
		api.getRunnerStats.mockRejectedValueOnce('连接失败');
		app.$set({ days: 90 });
		await sleep();
		expect(target.querySelector('[role="alert"]').textContent).toContain('连接失败');
	});
});
