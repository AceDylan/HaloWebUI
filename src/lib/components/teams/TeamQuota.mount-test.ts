// 额度决策 mounted in a DOM: the card says who stopped, why, when the quota is back and what is kept;
// every choice goes to Hermes with the hold it was shown for; a choice made elsewhere is said and
// not repeated; one account's tasks are decided together or apart; the workbench, the chat card
// and the list all show it.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readable } from 'svelte/store';
import type { ComponentType, SvelteComponent } from 'svelte';
import type { QuotaHold } from '$lib/apis/teams';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/teams');

const api = vi.hoisted(() => ({
	decideQuota: vi.fn(),
	getQuotaHolds: vi.fn(),
	getQuotaRunners: vi.fn(),
	controlTeam: vi.fn(),
	getTeam: vi.fn(),
	getTeamEvents: vi.fn(),
	getTeamsMeta: vi.fn(),
	getTeamConclusion: vi.fn(),
	getTeamTask: vi.fn(),
	listTeams: vi.fn(),
	checkRunners: vi.fn(),
	deployTeamChanges: vi.fn()
}));
vi.mock('$lib/apis/teams', () => api);
vi.mock('$lib/apis/hermes', () => ({ getHermesWorkConfig: vi.fn(async () => Promise.reject(new Error('403'))) }));
vi.mock('$lib/apis/assistant-library', () => ({ undoAssistantRun: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), replaceState: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => unknown, what: string, ms = 15000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out: ${what}`);
		await sleep(15);
	}
};
const nowTs = () => Math.floor(Date.now() / 1000);

const hold = (over: Partial<QuotaHold> = {}): QuotaHold => ({
	id: 'h1',
	task_id: 't_1',
	key: 'T3',
	title: '后端接口开发',
	member: '后端',
	state: 'ask',
	runner: 'codex',
	runner_label: 'Codex',
	group: 'codex',
	window: 'five_hour',
	window_label: '5 小时额度',
	reset_at: nowTs() + 72 * 60,
	session: true,
	progress: { done: ['接口定义', '数据库调整'], open: ['单元测试'] },
	saved: 'a1b2c3d4e5',
	backup: ['reclaude'],
	check_minutes: 30,
	...over
});
const RUNNERS = [
	{ name: 'officlaude', label: '官方 Claude', light: 'green', text: '剩余 68%', available: true },
	{ name: 'reclaude', label: 'reclaude', light: 'green', text: '剩余 42%', available: true },
	{ name: 'codex', label: 'Codex', light: 'red', text: '额度耗尽', available: false, takes_model: true },
	{ name: 'cchclaude', label: 'cchclaude', light: 'grey', text: '连不上', available: false }
];
const done = (message = '好') => ({
	results: [{ task_id: 't_1', key: 'T3', ok: true, changed: true, message }],
	holds: []
});

type Root = HTMLElement;
let app: SvelteComponent | null = null;
let target: Root;
const q = (sel: string) => target.querySelector(sel) as HTMLElement;
const all = (sel: string) => [...target.querySelectorAll(sel)] as HTMLElement[];
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const press = async (sel: string) => {
	q(sel).dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
	await sleep(10);
};

const mount = async (path: string, props: Record<string, unknown>) => {
	const Component = (await import(/* @vite-ignore */ path)).default as ComponentType;
	target = document.createElement('div') as unknown as Root;
	document.body.appendChild(target);
	app = new Component({ target, props, context: new Map([['i18n', readable({ t: (s: string) => s })]]) });
	await sleep(10);
	return app;
};

// compiled once, outside the first test's time limit
beforeAll(async () => {
	await Promise.all([import('./TeamWorkbench.svelte'), import('./TeamChatCard.svelte'), import('./TeamsHome.svelte')]);
}, 60000);

beforeEach(() => {
	localStorage.token = 'tok';
	for (const fn of [...Object.values(api), ...Object.values(toast)]) fn.mockReset();
	api.getQuotaRunners.mockResolvedValue({ runners: RUNNERS });
	api.decideQuota.mockResolvedValue(done());
	api.getTeamsMeta.mockResolvedValue(null);
	api.getTeamEvents.mockResolvedValue({ events: [], next_after: 0, has_more: false, latest_seq: 0, reconcile: [] });
});
afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

describe('QuotaDecision', () => {
	it('says the project, the task, the runner, why, when it is back, and what is kept', async () => {
		await mount('./QuotaDecision.svelte', { holds: [hold()], teamId: 'team-1', project: 'Hub', teamState: 'running', waiting: 2 });
		const card = text(q('[data-quota-card]'));
		for (const part of ['额度受限，等待你的决定', 'Hub', 'T3 · 后端接口开发（后端）', 'Codex', '5 小时额度已耗尽', '已完成：接口定义、数据库调整。', '还没做完：单元测试。', '工作区和已有改动都保留着，没提交的部分已存成一次提交'])
			expect(card).toContain(part);
		expect(text(q('[data-quota-reset]'))).toMatch(/^北京时间 (明天 )?\d\d:\d\d，剩余 1 小时 1[12] 分钟$/);
		expect(all('[data-quota-action]').map((b) => b.getAttribute('data-quota-action'))).toEqual(['wait', 'retry', 'switch', 'keep', 'terminate']);
		expect(text(q('[data-quota-decision]'))).toContain('有 2 个后续任务等着它');
		// a known reset: nothing to say about how often to look
		expect(q('[data-quota-every]')).toBeFalsy();
		expect(api.decideQuota).not.toHaveBeenCalled();
	});

	it('waits, with the hold it was shown for, and says what will happen', async () => {
		const changed = vi.fn();
		await mount('./QuotaDecision.svelte', { holds: [hold()], teamId: 'team-1' });
		app!.$on('changed', changed);
		api.decideQuota.mockResolvedValueOnce(done('等额度恢复，23:30 后自动继续'));
		await press('[data-quota-action="wait"]');
		expect(api.decideQuota).toHaveBeenCalledTimes(1);
		expect(api.decideQuota).toHaveBeenCalledWith('tok', 'team-1', {
			action: 'wait',
			holds: [{ task_id: 't_1', hold_id: 'h1' }],
			check_minutes: 30
		});
		expect(toast.success).toHaveBeenCalledWith('等额度恢复，23:30 后自动继续');
		expect(changed).toHaveBeenCalled();
	});

	it('an unknown reset: asks how often to look, and sends that', async () => {
		await mount('./QuotaDecision.svelte', { holds: [hold({ reset_at: null })], teamId: 'team-1' });
		expect(text(q('[data-quota-reset]'))).toBe('恢复时间未知');
		expect(text(q('[data-quota-action="wait"]'))).toContain('定期检查，恢复后自动继续');
		await press('[data-quota-every="60"]');
		expect(api.decideQuota).not.toHaveBeenCalled();
		await press('[data-quota-action="wait"]');
		expect(api.decideQuota.mock.calls[0][2]).toMatchObject({ action: 'wait', check_minutes: 60 });
	});

	it('hands over to another runner: the backup first, this task only unless the round is picked', async () => {
		await mount('./QuotaDecision.svelte', { holds: [hold()], teamId: 'team-1' });
		await press('[data-quota-action="switch"]');
		await until(() => all('[data-quota-runner]').length, 'the runners');
		expect(all('[data-quota-runner]').map((r) => r.getAttribute('data-quota-runner'))).toEqual(['reclaude', 'officlaude', 'cchclaude', 'codex']);
		expect(text(q('[data-quota-runner="reclaude"]'))).toContain('备用 1');
		expect(text(q('[data-quota-runner="officlaude"]'))).toContain('剩余 68%');
		expect(q('[data-quota-runner="cchclaude"] input').hasAttribute('disabled')).toBe(true);
		expect(text(q('[data-quota-handover]'))).toBe('交给 reclaude');
		await press('[data-quota-handover]');
		expect(api.decideQuota.mock.calls[0][2]).toEqual({
			action: 'switch',
			holds: [{ task_id: 't_1', hold_id: 'h1' }],
			runner: 'reclaude',
			scope: 'task'
		});
	});

	it('ends a task only on a second press', async () => {
		await mount('./QuotaDecision.svelte', { holds: [hold()], teamId: 'team-1' });
		await press('[data-quota-action="terminate"]');
		expect(api.decideQuota).not.toHaveBeenCalled();
		expect(text(q('[data-quota-action="terminate"]'))).toContain('再点一次，确认终止');
		await press('[data-quota-action="terminate"]');
		expect(api.decideQuota.mock.calls[0][2]).toMatchObject({ action: 'terminate' });
	});

	it('one account stopped several tasks: decided together, or one by one', async () => {
		const holds = [hold(), hold({ id: 'h2', task_id: 't_2', key: 'T5', title: '写测试', member: '测试' })];
		await mount('./QuotaDecision.svelte', { holds, teamId: 'team-1' });
		expect(all('[data-quota-card]').length).toBe(1);
		expect(text(q('[data-quota-card]'))).toContain('2 个任务');
		await press('[data-quota-action="keep"]');
		expect(api.decideQuota.mock.calls[0][2].holds).toEqual([
			{ task_id: 't_1', hold_id: 'h1' },
			{ task_id: 't_2', hold_id: 'h2' }
		]);
		await press('[data-quota-split]');
		expect(all('[data-quota-card]').length).toBe(2);
		(all('[data-quota-card]')[1].querySelector('[data-quota-action="retry"]') as HTMLElement).dispatchEvent(new Event('click', { bubbles: true }));
		await sleep(10);
		expect(api.decideQuota.mock.calls[1][2]).toEqual({ action: 'retry', holds: [{ task_id: 't_2', hold_id: 'h2' }] });
	});

	it('decided in Telegram meanwhile: says so, and reads the new state', async () => {
		const changed = vi.fn();
		await mount('./QuotaDecision.svelte', { holds: [hold()], teamId: 'team-1' });
		app!.$on('changed', changed);
		api.decideQuota.mockRejectedValueOnce(new Error('这次额度暂停已经处理过了：在Telegram选了「等额度恢复后自动继续」'));
		await press('[data-quota-action="retry"]');
		expect(toast.error.mock.calls[0][0]).toContain('在Telegram选了');
		expect(changed).toHaveBeenCalledTimes(1);
	});

	it('while waiting: the countdown, where it was picked, and still every other choice', async () => {
		await mount('./QuotaDecision.svelte', { holds: [hold({ state: 'waiting', decided_via: 'telegram' })], teamId: 'team-1' });
		const card = text(q('[data-quota-card]'));
		expect(card).toContain('额度受限，等待恢复');
		expect(card).toContain('你在 Telegram 选了等待');
		expect(all('[data-quota-action]').map((b) => b.getAttribute('data-quota-action'))).toEqual(['retry', 'switch', 'keep', 'terminate']);
		expect(text(q('[data-quota-action="keep"]'))).toContain('取消等待');
		expect(q('[data-quota-pause-team]')).toBeFalsy();
	});

	it('pauses the whole team', async () => {
		api.controlTeam.mockResolvedValue({ state: 'paused', changed: true });
		await mount('./QuotaDecision.svelte', { holds: [hold()], teamId: 'team-1', teamState: 'running' });
		await press('[data-quota-pause-team]');
		expect(api.controlTeam).toHaveBeenCalledWith('tok', 'team-1', 'pause');
	});

	it('over all teams: each team gets its own holds', async () => {
		await mount('./QuotaDecision.svelte', {
			holds: [
				hold({ team_id: 'team-1', team_title: 'Hub 改版', project: 'hub' }),
				hold({ id: 'h9', task_id: 't_9', team_id: 'team-2', team_title: 'CF 监控', project: 'cf' })
			]
		});
		expect(text(q('[data-quota-card]'))).toContain('hub、cf');
		await press('[data-quota-action="wait"]');
		expect(api.decideQuota.mock.calls.map((c) => [c[1], c[2].holds])).toEqual([
			['team-1', [{ task_id: 't_1', hold_id: 'h1' }]],
			['team-2', [{ task_id: 't_9', hold_id: 'h9' }]]
		]);
	});
});

const task = (over: Record<string, unknown> = {}) => ({
	id: 't_1', key: 'T3', seq: 3, title: '后端接口开发', member: '后端', executor: 'codex', status: 'blocked', sub_status: 'quota_ask',
	parents: [], children: ['t_2'], created_at: 1, started_at: 2, completed_at: null, attempts: 1, current_run: null, result: '',
	block_reason: '额度受限，等你决定：codex 5 小时额度已用完', consecutive_failures: 0, quota: hold(), ...over
});
const live = (over: Record<string, unknown> = {}) => ({
	team: {
		team_id: 'team-1', board: 'halo-team-1', title: 'Hub 改版', goal: '', summary: '', chat_id: '', workspace: '/w', state: 'running',
		phase: 'attention', created_at: 1, approved_at: 1, completed_at: null, stopped_at: null, max_parallel: 3,
		lead: { name: 'lead', role: '负责人', status: 'waiting_user' }, quota_holds: [hold()], ...over
	},
	members: [{ name: '后端', role: '后端', executor: 'codex', status: 'quota_ask', task_ids: ['t_1'], current_task: 't_1' }],
	tasks: [task(), task({ id: 't_2', key: 'T4', seq: 4, title: '联调', status: 'todo', sub_status: 'waiting_deps', parents: ['t_1'], children: [], quota: undefined, block_reason: '' })],
	counts: {}, latest_seq: 1, generated_at: 1
});
const team = (over: Record<string, unknown> = {}) => ({
	id: 'team-1', chat_id: null, title: 'Hub 改版', goal: '做接口', status: 'running', phase: 'attention', board: 'halo-team-1', error: null,
	created_at: 1, updated_at: nowTs(), approved_at: 1, finished_at: null, member_count: 1, task_count: 2, executors: ['codex'],
	project: { name: 'hub', path: '/p/hub' }, ...over
});
const stage = { key: 'attention', label: '需要你处理', now: '#T3 后端 已暂停，等你决定', at: nowTs(), steps: [] };

describe('where it shows', () => {
	it('the workbench: the card on top, one press away from the head, no 「换执行来源」', async () => {
		api.getTeam.mockResolvedValue({ team: team(), live: live(), stage, live_error: null });
		await mount('./TeamWorkbench.svelte', { teamId: 'team-1' });
		await until(() => q('[data-workbench-quota] [data-quota-card]'), 'the card');
		expect(text(q('[data-workbench-quota]'))).toContain('hub');
		expect(text(q('[data-workbench-quota]'))).toContain('有 1 个后续任务等着它');
		expect(text(q('[data-mission-quota]'))).toBe('去决定额度');
		expect(q('[data-mission-runner]')).toBeFalsy();
	});

	it('the chat card: decided right in the chat, and read again after it', async () => {
		api.getTeam.mockResolvedValue({ team: team(), live: live(), stage, live_error: null });
		await mount('./TeamChatCard.svelte', { teamId: 'team-1' });
		await until(() => q('[data-team-chat-quota] [data-quota-card]'), 'the card');
		// not shown a second time as a failed step
		expect(q('[data-team-chat-needs]')).toBeFalsy();
		const reads = api.getTeam.mock.calls.length;
		api.getTeam.mockResolvedValue({ team: team({ phase: 'running' }), live: live({ quota_holds: [hold({ state: 'waiting' })], phase: 'running' }), stage: { ...stage, key: 'running', label: '成员执行中' }, live_error: null });
		await press('[data-quota-action="wait"]');
		await until(() => q('[data-quota-state="waiting"]'), 'the new state');
		expect(api.getTeam.mock.calls.length).toBeGreaterThan(reads);
	});

	it('a release that stopped on a finished team: asked about, without the plain 恢复发布 button', async () => {
		const release = hold({ task_id: 'release', key: '发布', title: '交付前审查', member: '', step: 'reviewer' });
		api.getTeam.mockResolvedValue({
			team: team({ phase: 'completed', finished_at: 5 }),
			live: live({ phase: 'completed', state: 'completed', quota_holds: [release], deploy: { status: 'interrupted', quota_hold: 'h1', steps: [], error: '额度' } }),
			stage: { ...stage, key: 'deploying', label: '发布等你决定' },
			live_error: null
		});
		await mount('./TeamChatCard.svelte', { teamId: 'team-1' });
		await until(() => q('[data-quota-card]'), 'the card');
		expect(text(q('[data-quota-card]'))).toContain('发布因额度受限暂停，等待你的决定');
		expect(text(q('[data-quota-action="terminate"]'))).toContain('终止这次发布');
		expect(text(q('[data-team-chat-deploy]'))).toContain('额度受限，发布已暂停');
		expect(q('[data-team-chat-redeploy]')).toBeFalsy();
	});

	it('the list: 等你决定 on the row, and one decision for what an account stopped in several teams', async () => {
		api.listTeams.mockResolvedValue({
			teams: [
				team({ progress: { done: 0, running: 0, attention: 1, total: 2, quota: { ask: 1, waiting: 0 } } }),
				team({ id: 'team-2', title: 'CF 监控', phase: 'running', progress: { done: 1, running: 0, attention: 0, total: 2, quota: { ask: 0, waiting: 1 } } })
			]
		});
		api.getQuotaHolds.mockResolvedValue({
			holds: [hold({ team_id: 'team-1', team_title: 'Hub 改版' }), hold({ id: 'h2', task_id: 't_7', team_id: 'team-2', team_title: 'CF 监控' })]
		});
		await mount('./TeamsHome.svelte', {});
		await until(() => q('[data-teams-quota] [data-quota-card]'), 'the decision over all teams');
		expect(text(q('[data-team-row="team-1"] [data-team-quota]'))).toBe('额度受限，等你决定');
		expect(text(q('[data-team-row="team-2"] [data-team-quota]'))).toBe('等待额度恢复');
		expect(all('[data-teams-quota] [data-quota-task]').length).toBe(2);
	});
});
