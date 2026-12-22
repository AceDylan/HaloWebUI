// Mounts the 「Hermes 模型」 settings page: pick a main model, see the lanes and the
// unsaved summary follow, save the whole routing with the revision it was read at,
// and roll back from the history after a confirm.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { toast } from 'svelte-sonner';
import type { Writable } from 'svelte/store';
import type { HermesWorkConfigResponse, WorkWorkflowConfig } from '$lib/apis/hermes';

installDominoDom('http://localhost/');

// The tabs keep their place in the address (?tab=): goto moves this page store along.
const nav = vi.hoisted(() => ({ page: null as unknown as Writable<{ url: URL }> }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	nav.page = writable({ url: new URL('http://localhost/settings/hermes') });
	return { page: nav.page };
});
const goto = vi.hoisted(() =>
	vi.fn(async (href: string) => nav.page.set({ url: new URL(href, 'http://localhost') }))
);
vi.mock('$app/navigation', () => ({ goto }));

const routing = () => ({
	main: 'deepseek-chat',
	fallback: ['gpt-chat', 'gemini-chat'],
	delegation: { model: 'deepseek-chat', fallback: ['gemini-chat'] },
	auxiliary: {
		compression: { model: 'gemini-chat', fallback: ['deepseek-chat'] },
		approval: { model: '?openrouter/x', fallback: [] },
		vision: { model: '', fallback: [] }
	},
	media: { model: 'gemini-chat', timeout: 300 }
});
const models = ['gpt-chat', 'deepseek-chat', 'gemini-chat', 'claude-chat'].map((id) => ({
	id,
	model: id,
	provider: `custom:${id}`,
	base_url: 'http://gw/v1',
	api_mode: id === 'gpt-chat' ? 'codex_responses' : 'chat_completions',
	vision: id === 'gpt-chat'
}));
const snapshot = (over: any = {}) => ({
	models,
	routing: routing(),
	revision: 'rev-1',
	reasoning_effort: 'medium',
	history: [
		{
			id: '20261123-140000-000001',
			at: 1763877600,
			source: 'halowebui',
			changes: [{ path: 'main', before: 'gpt-chat', after: 'deepseek-chat' }]
		}
	],
	...over
});

const agyPrefs = (over: any = {}) => ({
	card: { model: 'gemini-4-argon-high', default: 'gemini-4-argon-high', signed_in: true },
	teams: {
		ui_runner: 'offiagy',
		ui_runner_default: 'offiagy',
		ui_chain: ['offiagy', 'agy', 'hermes'],
		ui_choices: [
			{ name: 'offiagy', label: 'offiagy', note: '', chain: ['offiagy', 'agy', 'hermes'] },
			{ name: 'agy', label: 'agy', note: '', chain: ['agy', 'hermes'] },
			{ name: 'hermes', label: 'Hermes', note: '', chain: ['hermes'] }
		],
		offiagy_model: '',
		offiagy_models: [
			{ id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' },
			{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }
		]
	},
	...over
});

const workProfileDefaults = (over: Partial<WorkWorkflowConfig> = {}) => ({
	plan_review: true,
	dual_plan: false,
	plan_approval: false,
	ui_review: false,
	split_dev: true,
	codex_review: false,
	steps: {
		plan: { runner: 'offiagy', fallback: ['agy'] },
		plan_review: { runner: 'officlaude', fallback: ['cchclaude', 'anyclaude', 'reclaude'] },
		dev: { runner: 'codex', fallback: [] },
		frontend: { runner: 'offiagy', fallback: ['agy'] },
		review: { runner: 'officlaude', fallback: ['cchclaude', 'anyclaude', 'reclaude'] }
	},
	...over
});

const workDefaults = (): WorkWorkflowConfig => ({
	...workProfileDefaults(),
	presets: {
		deep: workProfileDefaults({
			plan_review: true,
			dual_plan: true,
			plan_approval: true,
			ui_review: true,
			split_dev: true,
			codex_review: true
		}),
		fast: workProfileDefaults({
			plan_review: false,
			dual_plan: false,
			plan_approval: false,
			ui_review: false,
			split_dev: false,
			codex_review: false
		})
	}
});

const workResponse = (config = workDefaults()): HermesWorkConfigResponse => ({
	config,
	defaults: workDefaults(),
	runners: [
		{ name: 'offiagy', label: 'offiagy', engine: 'AGY', family: 'agy', note: '' },
		{ name: 'agy', label: 'agy', engine: 'AGY', family: 'agy', note: '' },
		{ name: 'officlaude', label: 'officlaude', engine: 'Claude', family: 'claude', note: '' },
		{ name: 'cchclaude', label: 'cchclaude', engine: 'Claude', family: 'claude', note: '' },
		{ name: 'anyclaude', label: 'anyclaude', engine: 'Claude', family: 'claude', note: '' },
		{ name: 'reclaude', label: 'reclaude', engine: 'Claude', family: 'claude', note: '' },
		{ name: 'codex', label: 'codex', engine: 'Codex', family: 'codex', note: '' },
		{ name: 'hermes', label: 'hermes', engine: 'Hermes', family: 'hermes', note: '' }
	],
	steps_meta: [
		{ key: 'plan', label: '规划 / 方案顾问', hint: '' },
		{ key: 'plan_review', label: '规划审阅 / 主控', hint: '', optional: true },
		{ key: 'dev', label: '后端 / 全栈开发', hint: '' },
		{ key: 'frontend', label: '前端开发', hint: '', optional: true },
		{ key: 'review', label: '审阅修复', hint: '' }
	],
	presets_meta: [
		{ key: 'default', preset: '', command: '/work', label: '默认工作流', hint: '默认档' },
		{ key: 'deep', preset: 'deep', command: '/work 深度', label: '深度多模型', hint: '深度档' },
		{ key: 'fast', preset: 'fast', command: '/work 快速', label: '快速精简', hint: '快速档' }
	]
});

const api = vi.hoisted(() => ({
	getHermesStatus: vi.fn(),
	getHermesAgyPrefs: vi.fn(),
	saveHermesAgyPrefs: vi.fn(),
	getHermesRouting: vi.fn(),
	saveHermesRouting: vi.fn(),
	getHermesRunnerSettings: vi.fn(),
	saveHermesRunnerSettings: vi.fn(),
	getHermesWorkConfig: vi.fn(),
	saveHermesWorkConfig: vi.fn(),
	rollbackHermesRouting: vi.fn(),
	probeHermesRoutingModel: vi.fn(),
	previewHermesModelSync: vi.fn(),
	applyHermesModelSync: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/haloclaw', () => ({
	getHaloClawConfig: vi.fn(async () => ({ default_reasoning_effort: 'high' }))
}));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async <T>(fn: () => T, what: string): Promise<NonNullable<T>> => {
	const started = Date.now();
	for (;;) {
		const v = fn();
		if (v) return v as NonNullable<T>;
		if (Date.now() - started > 8000) throw new Error(`timed out waiting for ${what}`);
		await sleep(15);
	}
};

let app: any;
let target: any;

const mount = async (until = '[data-lane="chat"]', href = 'http://localhost/settings/hermes') => {
	(globalThis as any).localStorage.token = 'tok';
	const { default: Page } = await import('./HermesRouting.svelte');
	nav.page.set({ url: new URL(href) });
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Page({ target });
	await waitFor(() => target.querySelector(until), until);
	return target;
};
const text = (el: any) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const pill = (root: any, section: string, id: string) =>
	root.querySelector(`[data-section="${section}"] [role="radio"][data-model="${id}"]`);

const choose = (select: HTMLSelectElement, value: string) => {
	// Domino does not reflect selected options through HTMLSelectElement.value.
	select.value = value;
	select.dispatchEvent(new Event('change'));
};

const toggleWorkReview = (root: HTMLElement, checked: boolean) => {
	const input = root.querySelector<HTMLInputElement>('[data-work-toggle="plan_review"]')!;
	input.checked = checked;
	input.dispatchEvent(new Event('change'));
};

beforeEach(async () => {
	// the page keeps the last routing it read for the next visit: each test reads its own
	(await import('./HermesRouting.svelte')).forgetLastHermesRouting();
	api.getHermesStatus.mockResolvedValue({
		version: '0.21.2',
		status: 'ok',
		active_agents: 2,
		gateway_state: 'running',
		platforms: [
			{ id: 'api_server', state: 'connected', error: null },
			{ id: 'telegram', state: 'connected', error: null },
			{ id: 'qqbot', state: 'disconnected', error: '平台连接异常' }
		],
		checks: Object.fromEntries(
			['state_db', 'session_store', 'config', 'model', 'disk', 'gateway', 'background_queues'].map(
				(key) => [key, { status: 'ok' }]
			)
		)
	});
	api.getHermesRouting.mockResolvedValue(snapshot());
	api.getHermesAgyPrefs.mockResolvedValue(agyPrefs());
	api.getHermesWorkConfig.mockResolvedValue(workResponse());
	api.saveHermesWorkConfig.mockImplementation(async (_token, config) => workResponse(config));
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
	vi.clearAllMocks();
});

describe('Hermes 模型 settings', () => {
	it('edits and saves all three /work presets independently, previews all three lanes, and restores or discards defaults', async () => {
		const root = await mount();
		const lane = () => text(root.querySelector('[data-lane="work"]'));
		const deepLane = () => text(root.querySelector('[data-lane="work-deep"]'));
		const fastLane = () => text(root.querySelector('[data-lane="work-fast"]'));
		const card = root.querySelector('[data-section="work"]');
		const dev = () => card.querySelector('[data-work-step="dev"]');
		const frontend = () => card.querySelector('[data-work-step="frontend"]');
		const resetAll = () =>
			Array.from<HTMLButtonElement>(card.querySelectorAll('button')).find((b) => text(b) === '恢复默认')!;
		const fallback = () =>
			Array.from<HTMLElement>(dev().querySelectorAll('[data-work-fallback]')).map((chip) =>
				chip.getAttribute('data-work-fallback')
			);

		// All 3 workflows are visible both in the top lanes and in the card overview.
		expect(card.querySelectorAll('[data-work-preset]')).toHaveLength(3);
		expect(card.querySelectorAll('[data-work-step]')).toHaveLength(5);
		// a /work lane shows each step over its runner
		expect(lane()).toContain('规划 offiagy 规划审阅 officlaude 后端开发 codex 前端开发 offiagy 审阅修复 officlaude');
		expect(deepLane()).toContain('双方案合成·拍板');
		expect(deepLane()).toContain('独立审查×2');
		expect(fastLane()).toContain('规划 offiagy 全栈开发 codex 审阅修复 officlaude');
		expect(resetAll().disabled).toBe(true);

		// Edit default preset: turn off plan_review, edit dev fallback + primary, switch frontend to officlaude (triggers self-review hint).
		toggleWorkReview(root, false);
		choose(dev().querySelector('[aria-label="添加后端开发兜底"]'), 'officlaude');
		await waitFor(() => fallback().length === 1 && !lane().includes('规划审阅'), 'workflow preview');
		choose(dev().querySelector('[aria-label="添加后端开发兜底"]'), 'agy');
		await waitFor(() => fallback().length === 2, 'second fallback');
		dev().querySelector('[aria-label="把 agy 往前挪"]').click();
		await waitFor(() => fallback()[0] === 'agy', 'move earlier');
		dev().querySelector('[aria-label="把 agy 往后挪"]').click();
		await waitFor(() => fallback()[0] === 'officlaude', 'move later');
		choose(dev().querySelector('[aria-label="后端开发首选执行器"]'), 'officlaude');
		await waitFor(() => fallback().length === 1, 'new primary removed from fallback');
		dev().querySelector('[aria-label="移除 agy"]').click();
		await waitFor(() => fallback().length === 0, 'empty fallback');
		choose(frontend().querySelector('[aria-label="前端开发首选执行器"]'), 'officlaude');
		await waitFor(() => Boolean(card.querySelector('[data-work-self-review-warn]')), 'self-review warning');
		expect(lane()).toContain('后端开发 officlaude 前端开发 officlaude');
		expect(text(root.querySelector('.hr-bar'))).toContain('默认 /work · 后端 / 全栈开发首选：codex → officlaude');

		// Switch to deep preset and edit its planner & codex_review independently.
		card.querySelector('[data-work-preset="deep"]').click();
		await waitFor(() => card.querySelector('[data-work-editor="deep"]'), 'deep editor');
		choose(card.querySelector('[data-work-step="plan"] [aria-label="规划 / 方案顾问首选执行器"]'), 'codex');
		const codexRev = card.querySelector('[data-work-toggle="codex_review"]') as HTMLInputElement;
		codexRev.checked = false;
		codexRev.dispatchEvent(new Event('change'));
		await waitFor(() => deepLane().includes('officlaude + codex') && !deepLane().includes('独立审查×2'), 'deep updated');

		// Switch to fast preset and change its dev runner without affecting default or deep.
		card.querySelector('[data-work-preset="fast"]').click();
		await waitFor(() => card.querySelector('[data-work-editor="fast"]'), 'fast editor');
		expect(text(frontend())).toContain('未启用');
		choose(card.querySelector('[data-work-step="dev"] [aria-label="全栈开发首选执行器"]'), 'offiagy');
		await waitFor(() => fastLane().includes('全栈开发 offiagy'), 'fast updated');

		root.querySelector('.hr-save').click();
		await waitFor(() => root.querySelector('.hr-save').disabled, 'saved workflow');
		const expected = workDefaults();
		expected.plan_review = false;
		expected.steps.dev = { runner: 'officlaude', fallback: [] };
		expected.steps.frontend = { runner: 'officlaude', fallback: ['agy'] };
		expected.presets.deep.codex_review = false;
		expected.presets.deep.steps.plan = { runner: 'codex', fallback: ['agy'] };
		expected.presets.fast.steps.dev = { runner: 'offiagy', fallback: [] };
		expect(api.saveHermesWorkConfig).toHaveBeenCalledWith('tok', expected);
		expect(api.saveHermesRouting).not.toHaveBeenCalled();

		// Reset only fast preset via "恢复本档默认"
		card.querySelector('[data-work-reset-preset="fast"]').click();
		await waitFor(() => fastLane().includes('全栈开发 codex'), 'reset fast preset');
		expect(deepLane()).toContain('officlaude + codex');

		// Reset all presets, discard, then reset all and save.
		resetAll().click();
		await waitFor(() => lane().includes('后端开发 codex') && lane().includes('规划审阅'), 'reset draft');
		expect(api.saveHermesWorkConfig).toHaveBeenCalledTimes(1);
		const discard = Array.from<HTMLButtonElement>(root.querySelectorAll('.hr-bar button')).find((b) => text(b) === '放弃')!;
		discard.click();
		await waitFor(() => fastLane().includes('全栈开发 offiagy'), 'discard reset');
		resetAll().click();
		await waitFor(() => !root.querySelector('.hr-save').disabled, 'save defaults enabled');
		root.querySelector('.hr-save').click();
		await waitFor(() => api.saveHermesWorkConfig.mock.calls.length === 2, 'save defaults');
		await waitFor(
			() => root.querySelector('.hr-save').disabled && text(root.querySelector('.hr-save')) === '保存并生效',
			'saved defaults'
		);
		expect(api.saveHermesWorkConfig).toHaveBeenLastCalledWith('tok', workDefaults());
	});

	it('keeps routing and AGY editable when /work is unavailable and retries separately', async () => {
		api.getHermesWorkConfig.mockRejectedValueOnce(new Error('请更新 Hermes'));
		const root = await mount();
		const card = root.querySelector('[data-section="work"]');
		await waitFor(() => text(card).includes('读取失败：请更新 Hermes'), 'work read error');
		expect(root.querySelector('[data-lane="work"]')).toBeFalsy();
		pill(root, 'main', 'gpt-chat').click();
		root.querySelector('[data-agy="ui"] [data-runner="agy"]').click();
		await waitFor(() => text(root.querySelector('.hr-bar')).includes('界面任务起点'), 'AGY changes');
		expect(text(root.querySelector('.hr-bar'))).toContain('gpt-chat');
		card.querySelector('button').click();
		await waitFor(() => root.querySelector('[data-lane="work"]'), 'retried work settings');
		expect(text(root.querySelector('.hr-bar'))).toContain('界面任务起点');
	});

	it('keeps the failed /work draft after the routing has saved', async () => {
		api.saveHermesWorkConfig.mockRejectedValueOnce(new Error('连接失败'));
		api.saveHermesRouting.mockResolvedValue(snapshot({
			routing: { ...routing(), main: 'gpt-chat', fallback: ['gemini-chat'] },
			changes: [{ path: 'main' }]
		}));
		const root = await mount();
		pill(root, 'main', 'gpt-chat').click();
		toggleWorkReview(root, false);
		await waitFor(() => text(root.querySelector('.hr-bar')).includes('规划后审阅'), 'work draft');
		root.querySelector('.hr-save').click();
		await waitFor(() => vi.mocked(toast.error).mock.calls.length, 'partial save notice');
		expect(toast.error).toHaveBeenCalledWith('Hermes 路由已保存，/work 工作流保存失败：连接失败');
		expect(text(root.querySelector('.hr-bar'))).toContain('1 处改动');
		expect(text(root.querySelector('[data-lane="work"]'))).not.toContain('规划审阅');
	});

	it('shows every lane at a glance', async () => {
		const root = await mount();
		expect(text(root.querySelector('[data-lane="chat"]'))).toContain(
			'对话 deepseek-chat gpt-chat gemini-chat'
		);
		expect(text(root.querySelector('[data-lane="media"]'))).toContain('gemini-chat 超时 300 秒');
		// an entry set from the command line shows as such and stays selected
		expect(text(root.querySelector('[data-task="approval"]'))).toContain('其他：openrouter/x');
		expect(pill(root, 'main', 'deepseek-chat').getAttribute('aria-checked')).toBe('true');
		expect(text(root.querySelector('[data-section="main"]'))).toContain('不能直接看图');
		// the effort 消息网关 has arrives after the routing (the same setting)
		await waitFor(
			() =>
				root.querySelector('[data-effort-picker] [data-effort="high"]')?.getAttribute('aria-checked') ===
				'true',
			'effort'
		);
		expect(text(root.querySelector('[data-lane="chat"]'))).toBe(
			'对话 deepseek-chat gpt-chat gemini-chat 思考 高'
		);
		expect(root.querySelector('.hr-save').disabled).toBe(true);
	});

	it('saves the edited routing with the revision it was read at', async () => {
		const root = await mount();
		pill(root, 'main', 'gpt-chat').click();
		await sleep(20);
		// the new primary leaves its own fallback chain; the lane follows the draft
		expect(text(root.querySelector('[data-lane="chat"]'))).toBe('对话 gpt-chat gemini-chat 思考 高');
		expect(text(root.querySelector('[data-section="main"]'))).not.toContain('不能直接看图');
		expect(text(root.querySelector('.hr-bar'))).toContain('2 处改动');

		// an auxiliary task reads as one line and opens to edit; following the main model drops
		// the task's own chain
		expect(text(root.querySelector('[data-task="compression"] .hr-aux-sum'))).toContain(
			'上下文压缩 对话太长时把旧消息总结掉 gemini-chat › deepseek-chat'
		);
		expect(root.querySelector('[data-task="compression"] [role="radio"]')).toBeFalsy();
		root.querySelector('[data-task="compression"] .hr-aux-sum').click();
		await sleep(20);
		root.querySelector('[data-task="compression"] [role="radio"]').click();
		await sleep(20);
		expect(
			root.querySelector('[data-task="compression"] [aria-label="上下文压缩兜底"]')
		).toBeFalsy();

		const saved = snapshot({
			routing: { ...routing(), main: 'gpt-chat', fallback: ['gemini-chat'] },
			revision: 'rev-2',
			changes: [{ path: 'main', before: 'deepseek-chat', after: 'gpt-chat' }]
		});
		api.saveHermesRouting.mockResolvedValue(saved);
		root.querySelector('.hr-save').click();
		await waitFor(() => api.saveHermesRouting.mock.calls.length, 'save');
		const [, sent, revision] = api.saveHermesRouting.mock.calls[0];
		expect(revision).toBe('rev-1');
		expect(sent.main).toBe('gpt-chat');
		expect(sent.fallback).toEqual(['gemini-chat']);
		expect(sent.auxiliary.compression).toEqual({ model: '', fallback: [] });
		expect(sent.auxiliary.approval.model).toBe('?openrouter/x');
		await waitFor(
			() => text(root.querySelector('.hr-bar')).includes('没有未保存的改动'),
			'clean bar'
		);
	});

	it('shows the last read at once when coming back, then the fresh one', async () => {
		await mount();
		app.$destroy();
		target.remove();
		// the gateway is slow this time: the page does not wait for it
		let answer: (v: ReturnType<typeof snapshot>) => void = () => {};
		api.getHermesRouting.mockImplementation(() => new Promise((r) => (answer = r)));
		const root = await mount();
		expect(root.querySelector('[data-section="main"]')).toBeTruthy();
		expect(text(root.querySelector('[data-lane="chat"]'))).toBe(
			'对话 deepseek-chat gpt-chat gemini-chat 思考 高'
		);
		answer(snapshot({ routing: { ...routing(), main: 'gemini-chat', fallback: [] }, revision: 'rev-2' }));
		await waitFor(
			() => text(root.querySelector('[data-lane="chat"]')).startsWith('对话 gemini-chat'),
			'fresh routing'
		);
	});

	it('keeps an edit begun on the last read and saves it at that revision', async () => {
		await mount();
		app.$destroy();
		target.remove();
		let answer: (v: ReturnType<typeof snapshot>) => void = () => {};
		api.getHermesRouting.mockImplementation(() => new Promise((r) => (answer = r)));
		const root = await mount();
		pill(root, 'main', 'gpt-chat').click();
		await sleep(20);
		// changed elsewhere meanwhile: the draft stays, the save meets Hermes' revision check
		answer(snapshot({ routing: { ...routing(), main: 'gemini-chat', fallback: [] }, revision: 'rev-2' }));
		await sleep(30);
		expect(text(root.querySelector('[data-lane="chat"]'))).toBe('对话 gpt-chat gemini-chat 思考 高');
		api.saveHermesRouting.mockResolvedValue(snapshot({ revision: 'rev-3', changes: [] }));
		root.querySelector('.hr-save').click();
		await waitFor(() => api.saveHermesRouting.mock.calls.length, 'save');
		expect(api.saveHermesRouting.mock.calls[0][2]).toBe('rev-1');
	});

	it('edits a fallback chain and can discard', async () => {
		const root = await mount();
		const chain = root.querySelector('[data-section="main"] [aria-label="兜底链"]');
		chain.querySelector('[aria-label="移除 gpt-chat"]').click();
		await sleep(20);
		root.querySelector('[data-section="main"] [data-add="claude-chat"]').click();
		await sleep(20);
		expect(text(root.querySelector('[data-lane="chat"]'))).toBe(
			'对话 deepseek-chat gemini-chat claude-chat 思考 高'
		);
		root.querySelector('[data-section="main"] [aria-label="把 claude-chat 往前挪"]').click();
		await sleep(20);
		expect(text(root.querySelector('[data-lane="chat"]'))).toBe(
			'对话 deepseek-chat claude-chat gemini-chat 思考 高'
		);
		const discard = Array.from(root.querySelectorAll('.hr-bar button')).find(
			(b: any) => text(b) === '放弃'
		) as any;
		discard.click();
		await sleep(20);
		expect(text(root.querySelector('[data-lane="chat"]'))).toBe(
			'对话 deepseek-chat gpt-chat gemini-chat 思考 高'
		);
	});

	it('rolls back only after a confirm', async () => {
		const root = await mount();
		const row = root.querySelector('[data-history="20261123-140000-000001"]');
		expect(text(row)).toContain('主模型：gpt-chat → deepseek-chat');
		row.querySelector('button').click();
		await sleep(20);
		expect(api.rollbackHermesRouting).not.toHaveBeenCalled();
		api.rollbackHermesRouting.mockResolvedValue(snapshot({ revision: 'rev-3', changes: [] }));
		root.querySelector('[data-history="20261123-140000-000001"] button').click();
		await waitFor(() => api.rollbackHermesRouting.mock.calls.length, 'rollback');
		expect(api.rollbackHermesRouting.mock.calls[0].slice(1)).toEqual([
			'20261123-140000-000001',
			'rev-1'
		]);
	});

	it('probes a model and shows the result', async () => {
		api.probeHermesRoutingModel.mockImplementation(async (_t: string, model: string) =>
			model === 'claude-chat'
				? { model, ok: false, latency_ms: 900, reply: '', error: 'HTTP 503' }
				: { model, ok: true, latency_ms: 1234, reply: 'OK', error: '' }
		);
		const root = await mount();
		const all = Array.from(root.querySelectorAll('button')).find(
			(b: any) => text(b) === '全部测试'
		) as any;
		all.click();
		await waitFor(
			() =>
				api.probeHermesRoutingModel.mock.calls.length === 4 &&
				root.querySelector('.hr-probe-error'),
			'probe'
		);
		await sleep(20);
		expect(text(root.querySelector('.hr-model[data-model="gpt-chat"] .hr-probe'))).toBe('1.2s');
		expect(text(root.querySelector('.hr-probe-error'))).toBe('claude-chat：HTTP 503');
	});

	it('edits the AGY preferences with the same save bar', async () => {
		const root = await mount();
		await waitFor(() => root.querySelector('[data-lane="ui"]'), 'agy lanes');
		expect(text(root.querySelector('[data-lane="card"]'))).toBe(
			'回答卡片 gemini-4-argon-high agy（网关 gemini-chat）'
		);
		expect(text(root.querySelector('[data-lane="ui"]'))).toBe(
			'界面任务 offiagy（Google 账号） agy（网关 gemini-chat） Hermes'
		);

		root.querySelector('[data-agy="ui"] [data-runner="agy"]').click();
		const select = root.querySelector('[aria-label="回答卡片的 offiagy 模型"]');
		for (const option of Array.from(select.querySelectorAll('option')) as any[]) {
			option.selected = option.value === '';
			if (option.selected) option.setAttribute('selected', '');
			else option.removeAttribute('selected');
		}
		select.dispatchEvent(new Event('change'));
		await sleep(20);
		expect(text(root.querySelector('[data-lane="ui"]'))).toBe(
			'界面任务 agy（网关 gemini-chat） Hermes'
		);
		expect(text(root.querySelector('[data-lane="card"]'))).toBe('回答卡片 agy（网关 gemini-chat）');
		expect(text(root.querySelector('.hr-bar'))).toContain('2 处改动');
		expect(text(root.querySelector('.hr-bar'))).toContain(
			'界面任务起点：offiagy（Google 账号） → agy（网关 gemini-chat）'
		);

		api.saveHermesAgyPrefs.mockResolvedValue(
			agyPrefs({
				card: { model: '', default: 'gemini-4-argon-high', signed_in: true },
				teams: { ...agyPrefs().teams, ui_runner: 'agy', ui_chain: ['agy', 'hermes'] }
			})
		);
		root.querySelector('.hr-save').click();
		await waitFor(() => api.saveHermesAgyPrefs.mock.calls.length, 'agy save');
		expect(api.saveHermesAgyPrefs.mock.calls[0][1]).toEqual({ card_model: '', ui_runner: 'agy' });
		expect(api.saveHermesRouting).not.toHaveBeenCalled();
		await waitFor(
			() => text(root.querySelector('.hr-bar')).includes('没有未保存的改动'),
			'clean bar'
		);
	});

	it('still edits the routing when the AGY part cannot be read', async () => {
		api.getHermesAgyPrefs.mockRejectedValue(new Error('连不上 Hermes'));
		const root = await mount();
		await waitFor(
			() => text(root.querySelector('[data-section="agy"]')).includes('读取失败'),
			'agy error'
		);
		expect(root.querySelector('[data-lane="ui"]')).toBeFalsy();
		pill(root, 'main', 'gpt-chat').click();
		await sleep(20);
		expect(text(root.querySelector('.hr-bar'))).toContain('2 处改动');
	});

	it('strips the new main model from delegation fallback when delegation follows main', async () => {
		api.getHermesRouting.mockResolvedValue(
			snapshot({
				routing: {
					...routing(),
					delegation: { model: '', fallback: ['gpt-chat', 'gemini-chat'] }
				}
			})
		);
		const root = await mount();
		pill(root, 'main', 'gpt-chat').click();
		await sleep(20);
		expect(text(root.querySelector('[data-lane="delegation"]'))).toBe('子代理 跟随主模型 gemini-chat');
	});

	it('refreshes offiagy models on demand while keeping unsaved AGY edits', async () => {
		const root = await mount();
		await waitFor(() => root.querySelector('[data-lane="ui"]'), 'agy lanes');
		// Make an unsaved edit first
		root.querySelector('[data-agy="ui"] [data-runner="agy"]').click();
		await sleep(20);
		api.getHermesAgyPrefs.mockResolvedValueOnce(
			agyPrefs({
				teams: {
					...agyPrefs().teams,
					offiagy_models: [
						{ id: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' },
						{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
						{ id: 'gemini-5-new', name: 'Gemini 5 New' }
					],
					offiagy_models_at: 1763877600
				}
			})
		);
		const refreshBtn = Array.from(
			root.querySelectorAll('[data-section="agy"] button')
		).find((b: any) => text(b) === '刷新模型') as any;
		refreshBtn.click();
		await waitFor(
			() => api.getHermesAgyPrefs.mock.calls.some((c: any[]) => c[1]?.refresh === true),
			'refresh call'
		);
		await sleep(20);
		// New model appears in dropdown and unsaved ui_runner edit is preserved
		expect(text(root.querySelector('[aria-label="回答卡片的 offiagy 模型"]'))).toContain('Gemini 5 New');
		expect(text(root.querySelector('[data-lane="ui"]'))).toBe(
			'界面任务 agy（网关 gemini-chat） Hermes'
		);
	});

	it('switches default model to a logged-in Codex OAuth model and edits reasoning effort', async () => {
		const oauthModels = [
			...models,
			{
				id: 'openai-codex:gpt-6.2-sol',
				model: 'gpt-6.2-sol',
				provider: 'openai-codex',
				provider_label: 'ChatGPT / Codex',
				auth_kind: 'oauth',
				base_url: 'https://chatgpt.com/backend-api/codex',
				api_mode: 'codex_responses',
				vision: true,
				media_capable: false
			}
		];
		api.getHermesRouting.mockResolvedValue(
			snapshot({
				models: oauthModels,
				auth_providers: [
					{ slug: 'openai-codex', label: 'ChatGPT / Codex', logged_in: true, model_count: 1 }
				],
				halo_reasoning_effort: 'high',
				routing: {
					...routing(),
					reasoning_effort: 'high',
					reasoning_overrides: { 'claude-chat': 'xhigh' }
				}
			})
		);

		const root = await mount();
		// Logged-in Codex section appears in 可用模型
		expect(text(root.querySelector('[data-oauth-models]'))).toContain('ChatGPT / Codex');
		expect(text(root.querySelector('[data-oauth-models]'))).toContain('已登录');
		// Media section excludes non-media-capable OAuth models
		expect(root.querySelector('[data-section="media"] [data-oauth-picker]')).toBeFalsy();

		// Switch default model via the inline logged-in Codex selector
		const oauthSelect = root.querySelector('[data-section="main"] [data-oauth-picker]') as any;
		for (const option of Array.from(oauthSelect.querySelectorAll('option')) as any[]) {
			option.selected = option.value === 'openai-codex:gpt-6.2-sol';
			if (option.selected) option.setAttribute('selected', '');
			else option.removeAttribute('selected');
		}
		oauthSelect.value = 'openai-codex:gpt-6.2-sol';
		oauthSelect.dispatchEvent(new Event('change'));
		await sleep(20);
		expect(text(root.querySelector('[data-lane="chat"]'))).toContain('Codex · gpt-6.2-sol');

		// Change thinking effort directly on the page
		const xhighBtn = root.querySelector('[data-effort-picker] [data-effort="xhigh"]') as any;
		xhighBtn.click();
		await sleep(20);
		expect(xhighBtn.getAttribute('aria-checked')).toBe('true');
		expect(text(root.querySelector('[data-lane="chat"]'))).toContain('思考 超高');
		expect(text(root.querySelector('.hr-bar'))).toContain('思考强度：高 → 超高');

		api.saveHermesRouting.mockResolvedValue(
			snapshot({
				models: oauthModels,
				halo_reasoning_effort: 'xhigh',
				routing: {
					...routing(),
					main: 'openai-codex:gpt-6.2-sol',
					reasoning_effort: 'xhigh',
					reasoning_overrides: { 'claude-chat': 'xhigh' }
				},
				revision: 'rev-2',
				changes: [
					{ path: 'main', before: 'deepseek-chat', after: 'openai-codex:gpt-6.2-sol' },
					{ path: 'reasoning_effort', before: 'high', after: 'xhigh' }
				]
			})
		);
		root.querySelector('.hr-save').click();
		await waitFor(() => api.saveHermesRouting.mock.calls.length, 'save codex + effort');
		const [, sent] = api.saveHermesRouting.mock.calls[0];
		expect(sent.main).toBe('openai-codex:gpt-6.2-sol');
		expect(sent.reasoning_effort).toBe('xhigh');
	});
});

describe('Hermes 网关状态（页头）', () => {
	const gatewayRow = (root: HTMLElement) => root.querySelector<HTMLElement>('[data-hermes-gateway]')!;

	it('shows one row of chips in the head: online, version, each messaging platform', async () => {
		const root = await mount();
		const row = gatewayRow(root);
		await waitFor(() => text(row).includes('网关在线'), 'gateway state');
		expect(row.closest('.halo-settings-head')).toBeTruthy();
		expect(text(row)).toContain('Hermes 0.21.2');
		expect(row.querySelector('[data-platform="telegram"]')!.getAttribute('data-tone')).toBe('ok');
		expect(text(row.querySelector('[data-platform="qqbot"]'))).toBe('QQ 已断开');
		// the web's own gateway is not a chip; the only tabs are the five settings groups (no
		// read-only status or capability panels), and no shortcut links
		expect(row.querySelector('[data-platform="api_server"]')).toBeFalsy();
		expect(row.querySelector('[data-hermes-errors-link]')).toBeFalsy();
		expect(root.querySelectorAll('[role="tablist"]')).toHaveLength(1);
		expect(
			Array.from(root.querySelectorAll('[role="tab"]')).map((tab) => text(tab))
		).toEqual(['对话路由', '后台任务', 'Runner', '/work 策略', '模型库']);
		expect(text(root)).not.toContain('运行态');
		expect(root.querySelectorAll('a[href="/teams"]')).toHaveLength(0);
		expect(text(root)).not.toContain('去检测执行器');
	});

	it('names the readiness checks that fail when the gateway is degraded', async () => {
		api.getHermesStatus.mockResolvedValueOnce({
			version: '0.21.2',
			status: 'degraded',
			gateway_state: 'running',
			platforms: [],
			checks: { disk: { status: 'degraded' }, state_db: { status: 'ok' }, config: { status: 'unavailable' } }
		});
		const root = await mount();
		const row = gatewayRow(root);
		await waitFor(() => text(row).includes('网关降级'), 'degraded state');
		expect(text(row)).toContain('未就绪 · 配置文件、磁盘空间');
		// a way to the newest errors on 「消息网关」
		expect(row.querySelector('[data-hermes-errors-link]')!.getAttribute('href')).toBe(
			'/settings/haloclaw#hermes-errors'
		);
	});

	it('reads 网关连不上 with a retry that works without touching the routing draft', async () => {
		api.getHermesStatus.mockRejectedValueOnce('网关超时');
		const root = await mount();
		const row = gatewayRow(root);
		await waitFor(() => text(row).includes('网关连不上'), 'down state');
		expect(row.querySelector('[data-hermes-errors-link]')).toBeTruthy();
		// the routing loaded and stays editable
		pill(root, 'main', 'gpt-chat').click();
		await waitFor(() => !root.querySelector('.hr-save').disabled, 'dirty draft');
		row.querySelector<HTMLButtonElement>('[data-hermes-gateway-retry]')!.click();
		await waitFor(() => text(row).includes('网关在线'), 'retried snapshot');
		expect(root.querySelector('.hr-save').disabled).toBe(false);
		expect(pill(root, 'main', 'gpt-chat').getAttribute('aria-checked')).toBe('true');
	});

	it('keeps the head (title, gateway row) when the routing cannot be read', async () => {
		api.getHermesRouting.mockRejectedValueOnce('boom');
		const root = await mount('[data-hermes-routing-error]');
		expect(text(root.querySelector('.halo-settings-head'))).toContain('Hermes 模型');
		await waitFor(() => text(gatewayRow(root)).includes('网关在线'), 'gateway state');
		expect(root.querySelector('.hr-bar')).toBeFalsy();
	});

	it('刷新配置 reads the gateway state again', async () => {
		const root = await mount();
		await waitFor(() => text(gatewayRow(root)).includes('网关在线'), 'gateway state');
		expect(api.getHermesStatus).toHaveBeenCalledTimes(1);
		Array.from<HTMLButtonElement>(root.querySelectorAll('.halo-settings-head button'))
			.find((b) => text(b) === '刷新配置')!
			.click();
		await waitFor(() => api.getHermesStatus.mock.calls.length === 2, 'second status read');
	});

	it('folds many connected platforms into one chip and keeps a broken one; none means no chips', async () => {
		const connected = ['telegram', 'qqbot', 'feishu', 'discord', 'slack'].map((id) => ({
			id,
			state: 'connected',
			error: null
		}));
		api.getHermesStatus.mockResolvedValueOnce({
			version: '0.21.2',
			status: 'ok',
			gateway_state: 'running',
			platforms: [...connected, { id: 'weixin', state: 'fatal', error: '登录过期' }],
			checks: {}
		});
		const root = await mount();
		const row = gatewayRow(root);
		await waitFor(() => text(row).includes('网关在线'), 'gateway state');
		expect(text(row.querySelector('[data-platform-fold]'))).toBe('5 个平台已连接');
		expect(row.querySelector('[data-platform-fold]')!.getAttribute('title')).toBe(
			'Telegram、QQ、飞书、Discord、Slack'
		);
		expect(text(row.querySelector('[data-platform="weixin"]'))).toBe('微信 连接失败');
		expect(row.querySelector('[data-platform="telegram"]')).toBeFalsy();
		app.$destroy();
		target.remove();

		api.getHermesStatus.mockResolvedValueOnce({
			version: '0.21.2',
			status: 'ok',
			gateway_state: 'running',
			platforms: [{ id: 'api_server', state: 'connected', error: null }],
			checks: {}
		});
		const bare = await mount();
		await waitFor(() => text(gatewayRow(bare)).includes('网关在线'), 'gateway state');
		expect(text(gatewayRow(bare))).toBe('网关在线 Hermes 0.21.2');
		expect(gatewayRow(bare).querySelector('[data-platform], [data-platform-fold]')).toBeFalsy();
	});
});

describe('Hermes 模型 tabs', () => {
	const visible = (root: HTMLElement) =>
		Array.from(root.querySelectorAll<HTMLElement>('[data-tab-panel]'))
			.filter((el) => !el.hasAttribute('hidden'))
			.map((el) => el.getAttribute('data-tab-panel'));
	const tabButton = (root: HTMLElement, label: string) =>
		Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
			text(b).startsWith(label)
		)!;
	const currentUrl = () => {
		let url = '';
		nav.page.subscribe((value) => (url = `${value.url.pathname}${value.url.search}`))();
		return url;
	};

	it('opens the tab named in ?tab=, keeps it in the address, and leaves 对话路由 clean', async () => {
		const root = await mount('[data-lane="chat"]', 'http://localhost/settings/hermes?tab=background');
		await waitFor(() => visible(root).join() === 'background', 'background tab');
		expect(tabButton(root, '后台任务').getAttribute('aria-selected')).toBe('true');
		// the route map reads the group of the open tab as current
		expect(root.querySelector('[data-map-group="background"]')!.hasAttribute('data-current')).toBe(true);

		tabButton(root, '/work 策略').click();
		await waitFor(() => visible(root).join() === 'work', 'work tab');
		expect(currentUrl()).toBe('/settings/hermes?tab=work');

		tabButton(root, '对话路由').click();
		await waitFor(() => visible(root).join() === 'chat', 'chat tab');
		expect(currentUrl()).toBe('/settings/hermes');

		// an unknown tab falls back to the first one
		nav.page.set({ url: new URL('http://localhost/settings/hermes?tab=nope') });
		await waitFor(() => visible(root).join() === 'chat', 'fallback tab');
	});

	it('keeps every draft across tab switches and marks the tabs that have unsaved changes', async () => {
		const root = await mount();
		expect(root.querySelector('.hr-tab-dirty')).toBeFalsy();
		pill(root, 'main', 'gpt-chat').click();
		await sleep(20);
		tabButton(root, '后台任务').click();
		await waitFor(() => visible(root).join() === 'background', 'background tab');
		pill(root, 'delegation', 'gemini-chat').click();
		await sleep(20);
		tabButton(root, '模型库').click();
		await waitFor(() => visible(root).join() === 'models', 'models tab');
		tabButton(root, '对话路由').click();
		await waitFor(() => visible(root).join() === 'chat', 'back to chat');

		// the drafts made on both tabs are still there
		expect(pill(root, 'main', 'gpt-chat').getAttribute('aria-checked')).toBe('true');
		expect(pill(root, 'delegation', 'gemini-chat').getAttribute('aria-checked')).toBe('true');
		// main + its chain on 对话路由, the sub-agent model + its chain on 后台任务
		expect(text(tabButton(root, '对话路由'))).toBe('对话路由 2');
		expect(text(tabButton(root, '后台任务'))).toBe('后台任务 2');
		expect(text(tabButton(root, '模型库'))).toBe('模型库');
		expect(text(root.querySelector('.hr-bar-count'))).toBe('4 处改动');
		// the lanes that changed carry the unsaved mark
		expect(root.querySelector('[data-lane="chat"]')!.hasAttribute('data-dirty')).toBe(true);
		expect(root.querySelector('[data-lane="delegation"]')!.hasAttribute('data-dirty')).toBe(true);
		expect(root.querySelector('[data-lane="media"]')!.hasAttribute('data-dirty')).toBe(false);

		// one save sends both
		api.saveHermesRouting.mockResolvedValue(snapshot({ revision: 'rev-2', changes: [] }));
		root.querySelector('.hr-save')!.click();
		await waitFor(() => api.saveHermesRouting.mock.calls.length, 'save');
		const [, sent] = api.saveHermesRouting.mock.calls[0];
		expect(sent.main).toBe('gpt-chat');
		expect(sent.delegation.model).toBe('gemini-chat');
		await waitFor(() => !root.querySelector('.hr-tab-dirty'), 'marks cleared');
	});

	it('a lane of the route map opens the block that edits it', async () => {
		const root = await mount();
		await waitFor(() => root.querySelector('[data-lane="work-deep"]'), 'work lanes');
		root.querySelector('[data-lane="delegation"]')!.click();
		await waitFor(() => visible(root).join() === 'background', 'background tab');
		expect(currentUrl()).toBe('/settings/hermes?tab=background');
		await waitFor(
			() => root.querySelector('[data-jump="delegation"]')!.hasAttribute('data-flash'),
			'delegation lit'
		);

		root.querySelector('[data-lane="work-deep"]')!.click();
		await waitFor(() => visible(root).join() === 'work', 'work tab');
		// the deep preset's editor is the one open
		await waitFor(() => root.querySelector('[data-work-editor="deep"]'), 'deep editor');

		root.querySelector('[data-lane="chat"]')!.click();
		await waitFor(() => visible(root).join() === 'chat', 'chat tab');
		await waitFor(() => root.querySelector('[data-jump="main"]')!.hasAttribute('data-flash'), 'main lit');
	});

	it('the save bar lists the changes by tab and each one jumps back to where it was made', async () => {
		const root = await mount();
		await waitFor(() => root.querySelector('[data-lane="work"]'), 'work lanes');
		// an auxiliary task (后台任务) and a /work preset edit
		root.querySelector('[data-task="compression"] .hr-aux-sum')!.click();
		await sleep(20);
		root.querySelector('[data-task="compression"] [role="radio"]')!.click();
		await sleep(20);
		const card = root.querySelector('[data-section="work"]')!;
		card.querySelector('[data-work-preset="fast"]')!.click();
		await waitFor(() => card.querySelector('[data-work-editor="fast"]'), 'fast editor');
		toggleWorkReview(root, true);
		await sleep(20);
		// close the row and go back to the default preset, so the jumps have something to do
		root.querySelector('[data-task="compression"] .hr-aux-sum')!.click();
		card.querySelector('[data-work-preset="default"]')!.click();
		await sleep(20);
		expect(text(tabButton(root, '后台任务'))).toBe('后台任务 2');
		expect(text(tabButton(root, '/work 策略'))).toBe('/work 策略 1');

		expect(root.querySelector('.hr-bar-pop')).toBeFalsy();
		root.querySelector('.hr-bar-changes')!.click();
		await waitFor(() => root.querySelector('.hr-bar-pop'), 'change list');
		const groups = Array.from(root.querySelectorAll('.hr-pop-group')).map((g) =>
			(g as Element).getAttribute('data-change-group')
		);
		expect(groups).toEqual(['background', 'work']);
		expect(text(root.querySelector('[data-change-group="work"]'))).toContain(
			'快速 /work · 规划后审阅：关闭 → 开启'
		);

		root.querySelector('[data-change-jump="aux:compression"]')!.click();
		await waitFor(() => visible(root).join() === 'background', 'background tab');
		expect(root.querySelector('.hr-bar-pop')).toBeFalsy();
		// the row opened again and is lit
		await waitFor(
			() => root.querySelector('[data-task="compression"]')!.hasAttribute('data-flash'),
			'row lit'
		);
		expect(root.querySelector('[data-task="compression"] [role="radio"]')).toBeTruthy();

		root.querySelector('.hr-bar-changes')!.click();
		await waitFor(() => root.querySelector('.hr-bar-pop'), 'change list again');
		root.querySelector('[data-change-group="work"] .hr-pop-item')!.click();
		await waitFor(() => visible(root).join() === 'work', 'work tab');
		await waitFor(() => card.querySelector('[data-work-editor="fast"]'), 'fast preset open');
	});

	it('lets media recognition follow the main model or pick a media-capable OAuth model', async () => {
		const oauthModels = [
			...models,
			{
				id: 'openai-codex:gpt-6.2-sol',
				model: 'gpt-6.2-sol',
				provider: 'openai-codex',
				provider_label: 'ChatGPT / Codex',
				auth_kind: 'oauth',
				base_url: 'https://chatgpt.com/backend-api/codex',
				api_mode: 'codex_responses',
				vision: true,
				media_capable: true
			}
		];
		api.getHermesRouting.mockResolvedValue(
			snapshot({
				models: oauthModels,
				auth_providers: [
					{ slug: 'openai-codex', label: 'ChatGPT / Codex', logged_in: true, model_count: 1 }
				],
				routing: {
					...routing(),
					main: 'openai-codex:gpt-6.2-sol',
					media: { model: 'gpt-chat', timeout: 300 }
				}
			})
		);

		const root = await mount();
		tabButton(root, '后台任务')!.click();
		await sleep(20);

		const mediaSection = root.querySelector('[data-section="media"]')!;
		expect(mediaSection.querySelector('[data-oauth-picker]')).toBeTruthy();

		const followBtn = mediaSection.querySelector('[role="radio"][data-model="main"]') as HTMLElement;
		expect(followBtn).toBeTruthy();
		expect(text(followBtn)).toBe('跟随主模型');
		followBtn.click();
		await sleep(20);

		expect(followBtn.getAttribute('aria-checked')).toBe('true');
		expect(text(mediaSection.querySelector('[data-media-follow-hint]'))).toContain(
			'Codex · gpt-6.2-sol'
		);
		expect(text(root.querySelector('[data-lane="media"]'))).toContain('跟随主模型');
		expect(text(root.querySelector('[data-lane="media"]'))).not.toContain('main');
	});

	it('shows managed badges, pending banner, and previews before confirming model sync', async () => {
		const initialModels = models.map((m, idx) => ({
			...m,
			managed_by_halowebui: idx < 3,
			halo_connection: idx < 3 ? 'cch' : undefined
		}));
		const syncedModels = [
			...initialModels,
			{
				id: 'grok-chat',
				model: 'grok-chat',
				provider: 'custom:grok-chat',
				base_url: 'http://gw/v1',
				api_mode: 'chat_completions',
				vision: false,
				managed_by_halowebui: true,
				halo_connection: 'cch'
			}
		];
		api.getHermesRouting
			.mockResolvedValueOnce(
				snapshot({
					models: initialModels,
					model_sync: {
						pending: true,
						reason: 'connections_updated',
						pending_since: 1763877600,
						last_attempt_at: 1763877605,
						last_sync_at: 0,
						last_error: '连不上 Hermes',
						last_summary: null
					}
				})
			)
			.mockResolvedValueOnce(
				snapshot({
					models: syncedModels,
					model_sync: {
						pending: false,
						reason: '',
						pending_since: 0,
						last_attempt_at: 1763877610,
						last_sync_at: 1763877610,
						last_error: '',
						last_summary: { added: 1, updated: 0, removed: 0, protected: 1 }
					}
				})
			);
		api.previewHermesModelSync.mockResolvedValue({
			applied: false,
			has_changes: true,
			added: [
				{
					id: 'grok-chat',
					model: 'grok-chat',
					provider: 'openai',
					connection_name: 'cch',
					api_mode: 'chat_completions',
					base_url: 'http://172.17.0.1:8081/v1',
					key_env: 'OPENAI_API_KEY',
					env_action: 'reuse',
					vision: false
				}
			],
			updated: [],
			removed: [],
			protected: [
				{
					id: 'deepseek-chat',
					model: 'deepseek-chat',
					references: ['主模型'],
					reason: '模型 deepseek-chat 仍被 主模型 使用，请先在「Hermes 模型」页换掉 deepseek-chat'
				}
			],
			unchanged: ['gpt-chat', 'gemini-chat'],
			ua_changes: [],
			image_changes: [
				{ engine: 'google', model: 'gemini-new-image', connection_name: 'studio', changes: ['地址', '模型'] }
			],
			routes_retargeted: [
				{ where: '主模型兜底链', id: 'gpt-chat', changes: ['接口地址', '接口协议'] }
			],
			manual_kept: [{ id: 'gpt-chat', keys: ['context_length'] }]
		});
		api.applyHermesModelSync.mockResolvedValue({
			applied: true,
			has_changes: true,
			added: [
				{
					id: 'grok-chat',
					model: 'grok-chat',
					provider: 'openai',
					connection_name: 'cch',
					api_mode: 'chat_completions',
					base_url: 'http://172.17.0.1:8081/v1',
					key_env: 'OPENAI_API_KEY',
					env_action: 'reuse',
					vision: false
				}
			],
			updated: [],
			removed: [],
			protected: [
				{
					id: 'deepseek-chat',
					model: 'deepseek-chat',
					references: ['主模型'],
					reason: '模型 deepseek-chat 仍被 主模型 使用，请先在「Hermes 模型」页换掉 deepseek-chat'
				}
			],
			unchanged: ['gpt-chat', 'gemini-chat'],
			ua_changes: [],
			sync_state: {
				pending: false,
				reason: '',
				pending_since: 0,
				last_attempt_at: 1763877610,
				last_sync_at: 1763877610,
				last_error: '',
				last_summary: { added: 1, updated: 0, removed: 0, protected: 1 }
			}
		});

		const root = await mount();
		expect(root.querySelector('[data-model-sync-pending]')).toBeTruthy();
		expect(text(root.querySelector('[data-model-sync-pending]'))).toContain('待同步');

		// Open models tab and verify 「来自 HaloWebUI」 badge only on managed models
		tabButton(root, '模型库')!.click();
		await sleep(20);
		expect(root.querySelector('[data-model="gpt-chat"] [data-halo-managed]')).toBeTruthy();
		expect(root.querySelector('[data-model="claude-chat"] [data-halo-managed]')).toBeFalsy();

		// Click 「从 HaloWebUI 同步」 -> preview appears with added + protected reason
		(root.querySelector('[data-model-sync-btn]') as HTMLButtonElement).click();
		await waitFor(() => root.querySelector('[data-model-sync-preview]'), 'sync preview');
		expect(api.previewHermesModelSync).toHaveBeenCalledTimes(1);
		expect(text(root.querySelector('[data-sync-group="added"]'))).toContain('grok-chat');
		expect(text(root.querySelector('[data-sync-group="protected"]'))).toContain(
			'先在「Hermes 模型」页换掉 deepseek-chat'
		);
		expect(text(root.querySelector('[data-model-sync-image]'))).toContain(
			'google 改用 studio/gemini-new-image（地址、模型）'
		);
		expect(text(root.querySelector('[data-model-sync-routes]'))).toContain(
			'主模型兜底链 的 gpt-chat（接口地址、接口协议）'
		);
		expect(text(root.querySelector('[data-model-sync-manual]'))).toContain(
			'gpt-chat（context_length）'
		);
		expect(root.querySelector('[data-model-sync-bookkeeping]')).toBeFalsy();

		// Confirm -> apply runs, preview closes, pending clears, grok-chat appears in list
		(root.querySelector('[data-model-sync-confirm]') as HTMLButtonElement).click();
		await waitFor(() => root.querySelector('[data-model="grok-chat"]'), 'synced grok-chat');
		expect(api.applyHermesModelSync).toHaveBeenCalledTimes(1);
		expect(root.querySelector('[data-model-sync-preview]')).toBeFalsy();
		expect(root.querySelector('[data-model-sync-pending]')).toBeFalsy();
		expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('新增 1 个'));
	});
	it('says a preview that only refreshes the sync record changes no model', async () => {
		api.previewHermesModelSync.mockResolvedValue({
			applied: false,
			has_changes: true,
			added: [],
			updated: [],
			removed: [],
			protected: [],
			unchanged: ['gpt-chat'],
			ua_changes: [],
			image_changes: [],
			routes_retargeted: [],
			manual_kept: [],
			env_writes: []
		});
		const root = await mount();
		tabButton(root, '模型库')!.click();
		await sleep(20);
		(root.querySelector('[data-model-sync-btn]') as HTMLButtonElement).click();
		await waitFor(() => root.querySelector('[data-model-sync-preview]'), 'sync preview');
		expect(text(root.querySelector('[data-model-sync-bookkeeping]'))).toContain('模型不变');
		expect(root.querySelector('[data-model-sync-confirm]')).toBeTruthy();
	});

	it('warns that rolling back a sync lasts only until HaloWebUI syncs again', async () => {
		api.getHermesRouting.mockResolvedValue(
			snapshot({
				history: [
					{
						id: '20261209-120000-000001',
						at: 1765252800,
						source: 'halowebui-auto-sync',
						kind: 'model_sync',
						changes: [{ path: 'models.added', before: [], after: ['grok-chat'] }]
					},
					{
						id: '20261123-140000-000001',
						at: 1763877600,
						source: 'halowebui',
						changes: [{ path: 'main', before: 'gpt-chat', after: 'deepseek-chat' }]
					}
				]
			})
		);
		const root = await mount();
		tabButton(root, '模型库')!.click();
		await sleep(20);
		const syncRow = () => root.querySelector('[data-history="20261209-120000-000001"]')!;
		expect(syncRow().querySelector('[data-rollback-sync-note]')).toBeFalsy();
		(syncRow().querySelector('button') as HTMLButtonElement).click();
		await sleep(20);
		expect(text(syncRow().querySelector('[data-rollback-sync-note]'))).toContain(
			'HaloWebUI 的连接也要改回'
		);
		const routingRow = root.querySelector('[data-history="20261123-140000-000001"]')!;
		(routingRow.querySelector('button') as HTMLButtonElement).click();
		await sleep(20);
		expect(routingRow.querySelector('[data-rollback-sync-note]')).toBeFalsy();
	});
});
