// 再来一次 / 定时: the team page's dialog makes a new team or sets a schedule, and the 定时任务
// page lists the schedules with 立即运行 / 暂停 / 修改 / 取消.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/teams/t1');

const teams = vi.hoisted(() => ({
	repeatTeam: vi.fn(),
	getTeamSchedule: vi.fn(),
	setTeamSchedule: vi.fn(),
	setTeamScheduleEnabled: vi.fn(),
	deleteTeamSchedule: vi.fn(),
	listTeamSchedules: vi.fn()
}));
vi.mock('$lib/apis/teams', () => teams);
const hermes = vi.hoisted(() => ({
	listHermesJobs: vi.fn(),
	createHermesJob: vi.fn(),
	updateHermesJob: vi.fn(),
	deleteHermesJob: vi.fn(),
	hermesJobAction: vi.fn(),
	getHermesJobOutputs: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => hermes);
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 15000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out; text: ${document.body.textContent?.slice(0, 300)}`);
		await sleep(20);
	}
};
const q = (selector: string) => document.querySelector(selector) as any;

const TEAM = {
	id: 't1',
	title: '每周新闻汇总',
	goal: '汇总本周 AI 新闻',
	status: 'running',
	phase: 'completed',
	member_count: 2,
	task_count: 3,
	plan: { members: [{}, {}], tasks: [{}, {}, {}] }
};
const SCHEDULE = {
	schedule_id: 's1',
	rule_revision: 'revision1',
	team_id: 't1',
	freq: 'weekly',
	time: '09:00',
	weekday: 0,
	day: null,
	tz: 'Asia/Shanghai',
	enabled: true,
	next_run_at: 4_000_000_000,
	last_run_at: 3_900_000_000,
	last_team_id: 't9',
	last_error: null,
	label: '每周一 09:00'
};

let TeamRepeat: any;
let Schedules: any;
let app: any;
let target: any;

beforeAll(async () => {
	TeamRepeat = (await import('./TeamRepeat.svelte')).default;
	Schedules = (await import('../workspace/Schedules.svelte')).default;
}, 120_000);

beforeEach(() => {
	[...Object.values(teams), ...Object.values(hermes), nav.goto, toast.success, toast.error].forEach((fn: any) =>
		fn.mockReset()
	);
	(globalThis as any).localStorage.token = 'tok';
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

const mount = async (Component: any, props = {}) => {
	const { writable } = await import('svelte/store');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Component({ target, props, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
};

describe('TeamRepeat', () => {
	it('repeats the team at once and opens the new one', async () => {
		teams.getTeamSchedule.mockResolvedValue({ schedule: null, repeatable: true });
		teams.repeatTeam.mockResolvedValue({ ...TEAM, id: 't2', status: 'running' });
		await mount(TeamRepeat, { team: TEAM });
		await until(() => teams.getTeamSchedule.mock.calls.length === 1);
		expect(q('[data-team-repeat]').textContent).toContain('再来一次');
		q('[data-team-repeat]').click();
		await until(() => !!q('[data-team-repeat-dialog]'));
		expect(q('[data-team-repeat-dialog]').textContent).toContain('2 人、3 个任务');
		q('[data-team-repeat-start]').click();
		await until(() => nav.goto.mock.calls.length === 1);
		expect(teams.repeatTeam).toHaveBeenCalledWith('tok', 't1', true, expect.any(String));
		expect(nav.goto).toHaveBeenCalledWith('/teams/t2');
	});

	it('reuses a lost manual receipt after reopening and never calls an uncertain launch successful', async () => {
		teams.getTeamSchedule.mockResolvedValue({ schedule: null, repeatable: true });
		teams.repeatTeam.mockRejectedValueOnce(new Error('请求响应丢失'))
			.mockResolvedValueOnce({ ...TEAM, id: 'same', status: 'starting' })
			.mockResolvedValueOnce({ ...TEAM, id: 'later', status: 'start_failed' });
		await mount(TeamRepeat, { team: TEAM });
		q('[data-team-repeat]').click();
		await until(() => !!q('[data-team-repeat-start]'));
		q('[data-team-repeat-start]').click();
		await until(() => toast.error.mock.calls.length === 1);
		const firstKey = teams.repeatTeam.mock.calls[0][3];
		app.$destroy(); target.remove();
		await mount(TeamRepeat, { team: TEAM });
		q('[data-team-repeat]').click();
		await until(() => !!q('[data-team-repeat-start]'));
		q('[data-team-repeat-start]').click();
		await until(() => nav.goto.mock.calls.length === 1 && !q('[data-team-repeat-start]'));
		expect(teams.repeatTeam.mock.calls[1][3]).toBe(firstKey);
		expect(nav.goto).toHaveBeenCalledWith('/teams/same');
		expect(toast.info).toHaveBeenCalledWith('本次协作：启动待确认');
		expect(toast.success).not.toHaveBeenCalled();
		q('[data-team-repeat]').click();
		await until(() => !!q('[data-team-repeat-start]'));
		q('[data-team-repeat-start]').click();
		await until(() => nav.goto.mock.calls.length === 2);
		expect(teams.repeatTeam.mock.calls[2][3]).not.toBe(firstKey);
		expect(toast.error).toHaveBeenCalledWith('本次协作：启动失败');
	});

	it('sets a weekly schedule and the button then reads it', async () => {
		teams.getTeamSchedule.mockResolvedValue({ schedule: null, repeatable: true });
		teams.setTeamSchedule.mockResolvedValue({ schedule: { ...SCHEDULE, weekday: 2, time: '07:30', label: '每周三 07:30' } });
		await mount(TeamRepeat, { team: TEAM });
		await until(() => teams.getTeamSchedule.mock.calls.length === 1);
		q('[data-team-repeat]').click();
		await until(() => !!q('[data-team-schedule-freq]'));
		q('[data-team-schedule-freq] [data-value="weekly"]').click();
		await sleep(10);
		q('[data-team-schedule-weekday] [data-value="2"]').click();
		const input = q('[data-team-schedule-time]');
		input.value = '07:30';
		input.dispatchEvent(new (window as any).Event('input'));
		await sleep(10);
		q('[data-team-schedule-save]').click();
		await until(() => teams.setTeamSchedule.mock.calls.length === 1);
		expect(teams.setTeamSchedule.mock.calls[0].slice(1)).toEqual([
			't1',
			{ schedule_id: null, freq: 'weekly', time: '07:30', enabled: true, weekday: 2, day: null }
		]);
		await until(() => q('[data-team-repeat]').textContent.includes('每周三 07:30'));
		expect(q('[data-team-schedule-state]').textContent).toContain('已开启');
	});
});

describe('TeamRepeat schedule replacement', () => {
	it('binds save and cancel to the viewed schedule and never retries against the replacement', async () => {
		const conflict = Object.assign(new Error('定时已在别处变更'), { status: 409 });
		const newer = { ...SCHEDULE, schedule_id: 'new', time: '17:30', label: '每周一 17:30' };
		teams.getTeamSchedule.mockResolvedValueOnce({ schedule: SCHEDULE }).mockResolvedValue({ schedule: newer });
		teams.setTeamSchedule.mockRejectedValue(conflict);
		teams.deleteTeamSchedule.mockRejectedValue(conflict);
		await mount(TeamRepeat, { team: TEAM });
		await until(() => q('[data-team-repeat]').textContent.includes('09:00'));
		q('[data-team-repeat]').click();
		await until(() => !!q('[data-team-schedule-save]'));
		const time = q('[data-team-schedule-time]');
		time.value = '08:00';
		time.dispatchEvent(new window.Event('input', { bubbles: true }));
		q('[data-team-schedule-save]').click();
		await until(() => toast.error.mock.calls.length === 1);
		expect(teams.setTeamSchedule).toHaveBeenCalledWith(
			'tok', 't1', expect.objectContaining({ schedule_id: 's1', rule_revision: 'revision1', tz: 'Asia/Shanghai', time: '08:00' })
		);
		expect(time.value).toBe('08:00'); // leave unsaved edits visible on conflict
		q('[data-team-schedule-delete]').click();
		await until(() => toast.error.mock.calls.length === 2);
		expect(teams.deleteTeamSchedule.mock.calls).toEqual([['tok', 't1', 's1', 'revision1']]);
		expect(q('[data-team-schedule-state]').textContent).toContain('17:30');
		expect(teams.setTeamSchedule).toHaveBeenCalledTimes(1);
		expect(toast.success).not.toHaveBeenCalled();
	});
});

it('keeps a conflicted same-ID draft until the user discards it and never resubmits automatically', async () => {
	const newer = { ...SCHEDULE, rule_revision: 'revision2', time: '17:30', label: '每周一 17:30' };
	teams.getTeamSchedule.mockResolvedValueOnce({ schedule: SCHEDULE }).mockResolvedValue({ schedule: newer });
	teams.setTeamSchedule.mockRejectedValueOnce(Object.assign(new Error('定时已在别处变更'), { status: 409 }));
	await mount(TeamRepeat, { team: TEAM });
	await until(() => q('[data-team-repeat]').textContent.includes('09:00'));
	q('[data-team-repeat]').click();
	await until(() => !!q('[data-team-schedule-save]'));
	const time = q('[data-team-schedule-time]');
	time.value = '13:00';
	time.dispatchEvent(new window.Event('input', { bubbles: true }));
	q('[data-team-schedule-save]').click();
	await until(() => !!q('[data-team-schedule-reload]'));
	expect(time.value).toBe('13:00');
	expect(q('[data-team-schedule-save]').disabled).toBe(true);
	expect(teams.getTeamSchedule).toHaveBeenCalledTimes(1);
	q('[data-team-schedule-reload]').click();
	await until(() => !q('[data-team-schedule-reload]'));
	expect(time.value).toBe('17:30');
	expect(teams.setTeamSchedule).toHaveBeenCalledTimes(1);
	expect(toast.success).not.toHaveBeenCalled();
});

describe('TeamRepeat schedule toggle', () => {
	it('uses the saved rule to pause and resume without submitting local edits', async () => {
		teams.getTeamSchedule.mockResolvedValue({ schedule: SCHEDULE, repeatable: true });
		const latest = { ...SCHEDULE, time: '17:30', label: '每周一 17:30' };
		teams.setTeamScheduleEnabled.mockResolvedValueOnce({ schedule: { ...latest, enabled: false, next_run_at: null } })
			.mockResolvedValueOnce({ schedule: latest });
		await mount(TeamRepeat, { team: TEAM });
		await until(() => q('[data-team-repeat]').textContent.includes('09:00'));
		q('[data-team-repeat]').click();
		await until(() => !!q('[data-team-repeat-toggle]'));
		const time = q('[data-team-schedule-time]');
		time.value = '08:00';
		time.dispatchEvent(new window.Event('input', { bubbles: true }));
		q('[data-team-repeat-toggle]').click();
		await until(() => q('[data-team-repeat-toggle]').textContent.includes('恢复'));
		expect(teams.setTeamScheduleEnabled).toHaveBeenNthCalledWith(1, 'tok', 't1', 's1', false);
		expect(q('[data-team-schedule-time]').value).toBe('17:30');
		q('[data-team-repeat-toggle]').click();
		await until(() => q('[data-team-schedule-state]').textContent.includes('17:30'));
		expect(teams.setTeamScheduleEnabled).toHaveBeenNthCalledWith(2, 'tok', 't1', 's1', true);
		expect(teams.setTeamSchedule).not.toHaveBeenCalled();
	});
});

describe('定时任务 page: 协作台定时', () => {
	it('lists team schedules and runs, pauses or cancels them', async () => {
		const { config } = await import('$lib/stores');
		config.set({ features: { enable_agent_teams: true } } as any);
		hermes.listHermesJobs.mockResolvedValue([]);
		teams.listTeamSchedules.mockResolvedValue({
			schedules: [
				{
					...SCHEDULE,
					team: { id: 't1', title: '每周新闻汇总', goal: '汇总' },
					last_team: { id: 't9', title: '每周新闻汇总', status: 'running', phase: 'completed', chat_id: 'c9' }
				}
			]
		});
		teams.repeatTeam.mockResolvedValue({ ...TEAM, id: 't3' });
		teams.setTeamScheduleEnabled.mockResolvedValue({ schedule: { ...SCHEDULE, enabled: false } });
		await mount(Schedules);
		await until(() => !!q('[data-team-schedule="t1"]'));
		const card = q('[data-team-schedule="t1"]');
		expect(card.textContent).toContain('每周一 09:00');
		expect(card.textContent).toContain('已完成');
		expect(card.querySelector('[data-team-schedule-edit]').getAttribute('href')).toBe('/teams/t1?schedule=1');
		// no hermes job is queued: the team's schedule leads the page
		expect(q('[data-schedule-next-up]').textContent).toContain('协作 · 每周新闻汇总');
		card.querySelector('[data-team-schedule-run]').click();
		await until(() => teams.repeatTeam.mock.calls.length === 1);
		expect(teams.repeatTeam).toHaveBeenCalledWith('tok', 't1', true, expect.any(String));
		// one action at a time per team: the run's receipt shows and the buttons free up first
		await until(() => !!q('[data-team-manual-receipt]') && !q('[data-team-schedule-toggle]').disabled);
		expect(q('[data-team-manual-receipt]').textContent).toContain('查看本次协作');
		q('[data-team-schedule-toggle]').click();
		await until(() => teams.setTeamScheduleEnabled.mock.calls.length === 1);
		expect(teams.setTeamScheduleEnabled).toHaveBeenCalledWith('tok', 't1', 's1', false);
		expect(teams.setTeamSchedule).not.toHaveBeenCalled();
		await until(() => !q('[data-team-schedule-remove]').disabled);
		teams.deleteTeamSchedule.mockRejectedValue(Object.assign(new Error('原定时已被替换'), { status: 409 }));
		q('[data-team-schedule-remove]').click();
		await until(() => !!q('[role="dialog"] button:last-child'));
		const replacement = { ...SCHEDULE, schedule_id: 'other', label: '每天 22:00', team: TEAM, last_team: null };
		teams.listTeamSchedules.mockResolvedValue({ schedules: [replacement] });
		q('[role="dialog"] button:last-child').click();
		await until(() => q('[data-team-schedule="t1"]').textContent.includes('每天 22:00'));
		expect(teams.deleteTeamSchedule.mock.calls).toEqual([['tok', 't1', 's1', 'revision1']]);
		expect(toast.success).not.toHaveBeenCalledWith('已取消定时');
		config.set(undefined as any);
	});
});
