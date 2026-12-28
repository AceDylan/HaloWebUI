// 跨项目协作 mounted in a DOM: the plan is changed and approved by the user, a repository out of quota is
// decided here while the others go on, the acceptance and the release wait for a press, and a release
// can be taken back. Every press reaches the server once.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readable } from 'svelte/store';
import type { ComponentType, SvelteComponent } from 'svelte';
import type { GroupPart, TeamGroup } from '$lib/apis/team-groups';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/teams/group/g1');

const api = vi.hoisted(() => ({
	approveGroup: vi.fn(),
	cancelGroup: vi.fn(),
	controlGroup: vi.fn(),
	createGroup: vi.fn(),
	decideAcceptance: vi.fn(),
	deleteGroup: vi.fn(),
	deleteProjectSet: vi.fn(),
	getGroup: vi.fn(),
	groupPartAction: vi.fn(),
	listGroups: vi.fn(),
	listProjectSets: vi.fn(),
	releaseGroup: vi.fn(),
	replanGroup: vi.fn(),
	rollbackGroup: vi.fn(),
	saveGroupPlan: vi.fn(),
	saveProjectSet: vi.fn()
}));
vi.mock('$lib/apis/team-groups', () => api);
const teams = vi.hoisted(() => ({
	decideQuota: vi.fn(),
	getQuotaRunners: vi.fn(async () => ({ runners: [] })),
	getQuotaHolds: vi.fn(async () => ({ holds: [] })),
	controlTeam: vi.fn(),
	checkRunners: vi.fn(),
	createTeam: vi.fn(),
	deleteTeam: vi.fn(),
	getTeamsMeta: vi.fn(),
	listTeams: vi.fn()
}));
vi.mock('$lib/apis/teams', () => teams);
vi.mock('$lib/apis/hermes', () => ({ getHermesWorkConfig: vi.fn(async () => Promise.reject(new Error('403'))) }));
vi.mock('$lib/apis/assistant-library', () => ({ listLibrary: vi.fn(async () => ({ assistants: [] })) }));
const goto = vi.hoisted(() => vi.fn());
vi.mock('$app/navigation', () => ({ goto, replaceState: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => unknown, what: string, ms = 8000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out: ${what}`);
		await sleep(10);
	}
};

const part = (key: string, state: GroupPart['state'], over: Partial<GroupPart> = {}): GroupPart => ({
	key,
	name: key,
	path: `/root/${key}`,
	goal: `改 ${key}`,
	depends_on: [],
	reason: '',
	state,
	note: '',
	unchanged: false,
	team_id: state === 'waiting' ? null : `t-${key}`,
	attempt: 1,
	team: state === 'waiting' ? null : { id: `t-${key}`, title: key, status: 'running', phase: 'running', executors: ['codex'] },
	progress: { total: 4, done: 1 },
	quota_holds: [],
	deploy: null,
	rollback: null,
	can_rollback: false,
	deploy_profile: { has_ci: true, has_command: true },
	...over
});
const PLAN = {
	title: '统一登录',
	summary: '先改接口，再改网页',
	contract: 'POST /login 返回 {token}',
	acceptance: ['字段一致'],
	projects: [
		{ key: 'hub', name: 'hub', path: '/root/hub', goal: '出接口', depends_on: [], deploy_profile: { has_ci: true } },
		{ key: 'web', name: 'web', path: '/root/web', goal: '接接口', depends_on: ['hub'], deploy_profile: {} },
		{ key: 'monitor', name: 'monitor', path: '/root/monitor', goal: '', depends_on: [], skip: true, reason: '不受影响', deploy_profile: {} }
	]
};
const group = (over: Partial<TeamGroup> = {}): TeamGroup => ({
	id: 'g1',
	title: '统一登录',
	goal: '三个仓库统一登录',
	status: 'running',
	paused: false,
	label: '开发中',
	error: null,
	plan: PLAN,
	revision: 3,
	settings: { max_parallel: 3, auto_release: false },
	projects: [part('hub', 'running'), part('web', 'waiting', { depends_on: ['hub'] })],
	order: ['hub', 'web'],
	acceptance: { attempt: 0, team_id: null, verdict: null, issues: {}, overridden: false, state: null, note: '', quota_holds: [] },
	created_at: 1,
	updated_at: 1,
	approved_at: 1,
	finished_at: null,
	...over
});

let app: SvelteComponent | null = null;
let target: HTMLElement;
const q = (sel: string) => target.querySelector(sel) as HTMLElement;
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const click = async (el: Element | null | undefined) => {
	if (!el) throw new Error('nothing to press');
	el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
	await sleep(15);
};
const press = (sel: string) => click(q(sel));
const answer = async (label: string) =>
	click(Array.from(document.querySelectorAll('[role="dialog"] button')).find((b) => text(b) === label));
const type = async (sel: string, value: string) => {
	const el = q(sel) as HTMLTextAreaElement;
	el.value = value;
	el.dispatchEvent(new Event('input', { bubbles: true }));
	await sleep(5);
};

const mount = async (path: string, props: Record<string, unknown>) => {
	const Component = (await import(/* @vite-ignore */ path)).default as ComponentType;
	target = document.createElement('div') as unknown as HTMLElement;
	document.body.appendChild(target);
	app = new Component({ target, props, context: new Map([['i18n', readable({ t: (s: string) => s })]]) });
	await sleep(10);
};
const open = async (g: TeamGroup) => {
	api.getGroup.mockResolvedValue(g);
	await mount('./GroupPage.svelte', { groupId: 'g1' });
	await until(() => q('[data-group-goal]'), 'the group is shown');
};

beforeAll(async () => {
	await Promise.all([import('./GroupPage.svelte'), import('../TeamsHome.svelte')]);
}, 60000);
beforeEach(() => {
	localStorage.token = 'tok';
	for (const fn of [...Object.values(api), ...Object.values(toast), goto, teams.createTeam]) fn.mockReset();
	api.listGroups.mockResolvedValue({ groups: [], next: null, total: 0 });
	api.listProjectSets.mockResolvedValue({ sets: [] });
	teams.getQuotaRunners.mockResolvedValue({ runners: [] });
	teams.listTeams.mockResolvedValue({ teams: [], next: null, total: 0, counts: { all: 0, active: 0, review: 0, done: 0, ended: 0 } });
	teams.getTeamsMeta.mockResolvedValue({
		projects: ['hub', 'web', 'monitor'].map((n) => ({ name: n, path: `/root/${n}`, aliases: [] })),
		assistants: [],
		registry: { runners: [], kinds: [], order: [], families: {} }
	});
});
afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

describe('the plan', () => {
	const ready = (over: Partial<TeamGroup> = {}) => group({ status: 'plan_ready', label: '等你批准计划', projects: [], approved_at: null, ...over });

	it('shows who does what, who waits for whom and what is agreed; approving starts it', async () => {
		await open(ready());
		expect(text(q('[data-plan-project="hub"]'))).toContain('出接口');
		expect(text(q('[data-plan-project="web"]'))).toContain('等 hub');
		expect(text(q('[data-plan-project="monitor"]'))).toContain('这次不改 不受影响');
		expect(text(q('[data-group-contract]'))).toBe('POST /login 返回 {token}');
		expect(text(q('[data-group-plan-settings]'))).toContain('等你决定发布');
		api.approveGroup.mockResolvedValue(group());
		await press('[data-group-approve]');
		expect(api.approveGroup).toHaveBeenCalledTimes(1);
		expect(!!q('[data-group-approve]')).toBe(false);
		expect(text(q('[data-group-part="web"]'))).toContain('等 hub 做完再开始');
	});

	it('is changed by hand: goals, dependencies without a loop, what is left out; saved on the revision it was read at', async () => {
		await open(ready());
		await press('[data-group-edit]');
		await type('[data-plan-goal="web"]', '接接口，保留旧入口');
		// web waits for hub already: hub cannot wait for web
		expect((q('[data-plan-dep="hub:web"]') as HTMLButtonElement).disabled).toBe(true);
		await press('[data-plan-dep="web:hub"]');
		await type('[data-plan-acceptance]', '1. 字段一致\n2. 旧入口能用');
		await type('[data-plan-goal="hub"]', '  ');
		expect(text(q('[data-plan-problem]'))).toContain('写一下 hub 要做什么');
		expect((q('[data-plan-save]') as HTMLButtonElement).disabled).toBe(true);
		await type('[data-plan-goal="hub"]', '出接口');
		api.saveGroupPlan.mockResolvedValue(ready({ revision: 4 }));
		await press('[data-plan-save]');
		const [, id, form] = api.saveGroupPlan.mock.calls[0];
		expect([id, form.revision, form.acceptance]).toEqual(['g1', 3, ['字段一致', '旧入口能用']]);
		expect(form.projects.map((p: { key: string; depends_on: string[]; skip: boolean }) => [p.key, p.depends_on, p.skip])).toEqual([
			['hub', [], false],
			['web', [], false],
			['monitor', [], true]
		]);
		expect(form.projects[1].goal).toBe('接接口，保留旧入口');
		expect(!!q('[data-group-plan-edit]')).toBe(false);
	});

	it('says which repository gets which file, and lets the user move them', async () => {
		const plan = { ...PLAN, projects: PLAN.projects.map((p) => ({ ...p, files: p.key === 'hub' ? ['接口.pdf'] : [] })) };
		await open(ready({ plan, files: ['接口.pdf', '图.png'] }));
		expect(text(q('[data-plan-files="hub"]'))).toBe('附件：接口.pdf');
		expect(!!q('[data-plan-files="web"]')).toBe(false);
		await press('[data-group-edit]');
		await press('[data-plan-file="web:图.png"]');
		await press('[data-plan-file="hub:接口.pdf"]');
		api.saveGroupPlan.mockResolvedValue(ready({ revision: 4 }));
		await press('[data-plan-save]');
		const form = api.saveGroupPlan.mock.calls[0][2];
		expect(form.projects.map((p: { files: string[] }) => p.files)).toEqual([[], ['图.png'], []]);
	});

	it('goes back to the lead with what to change', async () => {
		await open(ready());
		await press('[data-group-ask]');
		await type('[data-group-feedback]', '监控也要改');
		api.replanGroup.mockResolvedValue(group({ status: 'planning', plan: null, projects: [] }));
		await press('[data-group-replan]');
		expect(api.replanGroup).toHaveBeenCalledWith('tok', 'g1', '监控也要改');
		expect(!!q('[data-group-planning]')).toBe(true);
	});

	it('a repository that cannot be released keeps an automatic release from being approved', async () => {
		const plan = { ...PLAN, projects: [{ ...PLAN.projects[0], deploy_profile: { blocked: '缺少部署脚本' } }, PLAN.projects[1]] };
		await open(ready({ plan, settings: { max_parallel: 3, auto_release: true } }));
		expect(text(q('[data-group-blocked]'))).toContain('hub：缺少部署脚本。要批准的话先关掉自动发布');
		expect((q('[data-group-approve]') as HTMLButtonElement).disabled).toBe(true);
	});
});

describe('at work', () => {
	const hold = (key: string) => ({
		id: `h-${key}`,
		task_id: `task-${key}`,
		key: 'T3',
		title: '后端接口开发',
		state: 'ask' as const,
		runner: 'codex',
		runner_label: 'Codex',
		group: 'codex',
		window_label: '5 小时额度',
		reset_at: Math.floor(Date.now() / 1000) + 3600,
		team_id: `t-${key}`,
		team_title: key,
		project: key
	});

	it('one spent account over two repositories is one decision, sent to each of them; the rest goes on', async () => {
		await open(
			group({
				projects: [
					part('hub', 'quota', { quota_holds: [hold('hub')], note: '5 小时额度用完；等你决定' }),
					part('web', 'running'),
					part('monitor', 'quota', { quota_holds: [hold('monitor')] }),
					part('gateway', 'ready')
				]
			})
		);
		expect(text(q('[data-group-now]'))).toContain('hub、monitor 额度受限，等你决定；不依赖它的仓库照常继续');
		expect(text(q('[data-group-tally]'))).toBe('4 个仓库 · 2 个额度受限 · 1 个在做 · 1 个做好了');
		expect(target.querySelectorAll('[data-quota-card]').length || target.querySelectorAll('.qc').length).toBe(1);
		teams.decideQuota.mockResolvedValue({ results: [{ task_id: 'x', ok: true, changed: true, message: '好' }], holds: [] });
		await click(Array.from(target.querySelectorAll('button')).find((b) => text(b).includes('等待额度恢复后自动继续')));
		await until(() => teams.decideQuota.mock.calls.length === 2, 'both repositories are told');
		expect(teams.decideQuota.mock.calls.map((c) => c[1]).sort()).toEqual(['t-hub', 't-monitor']);
	});

	it('the whole group is paused and goes on from here', async () => {
		await open(group());
		api.controlGroup.mockResolvedValue(group({ paused: true, label: '已暂停 · 开发中' }));
		await press('[data-group-pause]');
		expect(api.controlGroup).toHaveBeenCalledWith('tok', 'g1', 'pause');
		expect(text(q('[data-group-now]'))).toContain('整个协作已暂停');
		api.controlGroup.mockResolvedValue(group());
		await press('[data-group-resume]');
		expect(api.controlGroup).toHaveBeenLastCalledWith('tok', 'g1', 'resume');
	});

	it('a stopped group goes on from here, when there is something to go on with', async () => {
		await open(group({ status: 'stopped', label: '已停止', can_continue: true, finished_at: 2 }));
		api.controlGroup.mockResolvedValue(group());
		await press('[data-group-continue]');
		expect(api.controlGroup).toHaveBeenLastCalledWith('tok', 'g1', 'continue');
		expect(q('[data-group-continue]')).toBeFalsy();
	});

	it('leaving a repository out takes a second press; doing it again does not', async () => {
		await open(group({ projects: [part('hub', 'failed', { note: '计划没做出来' }), part('web', 'waiting', { depends_on: ['hub'] })] }));
		api.groupPartAction.mockResolvedValue(group());
		await press('[data-group-part="hub"] [data-part-action="skip"]');
		expect(api.groupPartAction).not.toHaveBeenCalled();
		await press('[data-group-part="hub"] [data-part-action="skip"]');
		expect(api.groupPartAction).toHaveBeenCalledWith('tok', 'g1', 'hub', 'skip', '');
	});
});

describe('acceptance and release', () => {
	const done = [part('hub', 'ready'), part('web', 'ready', { depends_on: ['hub'] })];
	const acceptance = (over = {}) => ({ ...group().acceptance, attempt: 1, team_id: 't-acc', ...over });

	it('what did not pass is named per repository and can go back to them', async () => {
		await open(group({ status: 'rejected', projects: done, acceptance: acceptance({ verdict: 'fail', issues: { web: ['字段写成了 accessToken'] } }) }));
		expect(text(q('[data-acceptance-issues]'))).toBe('web 字段写成了 accessToken');
		expect(!!q('[data-release-start]')).toBe(false);
		api.decideAcceptance.mockResolvedValue(group());
		await press('[data-acceptance-rework]');
		expect(api.decideAcceptance).toHaveBeenCalledWith('tok', 'g1', 'rework');
	});

	it('who checks can be changed, also while it is still checking', async () => {
		teams.getQuotaRunners.mockResolvedValue({
			runners: [
				{ name: 'codex', available: false },
				{ name: 'offiagy', available: true }
			]
		} as never);
		await open(group({ status: 'accepting', projects: done, acceptance: acceptance({ state: 'running' }) }));
		await until(() => q('[data-acceptance-runner] option[value="offiagy"]'), 'the runners are read');
		const pick = q('[data-acceptance-runner]') as HTMLSelectElement;
		expect((q('[data-acceptance-runner] option[value="codex"]') as HTMLOptionElement).disabled).toBe(true);
		Object.defineProperty(pick, 'value', { value: 'offiagy', configurable: true, writable: true });
		pick.dispatchEvent(new Event('change'));
		await sleep(15);
		api.decideAcceptance.mockResolvedValue(group({ status: 'accepting', projects: done, acceptance: acceptance({ attempt: 2, runner: 'offiagy' }) }));
		await press('[data-acceptance-again]');
		expect(api.decideAcceptance).toHaveBeenCalledWith('tok', 'g1', 'again', 'offiagy');
	});

	it('going on without a pass asks first', async () => {
		await open(group({ status: 'rejected', projects: done, acceptance: acceptance({ verdict: 'unclear' }) }));
		expect(!!q('[data-acceptance-rework]')).toBe(false);
		await press('[data-acceptance-override]');
		expect(api.decideAcceptance).not.toHaveBeenCalled();
		api.decideAcceptance.mockResolvedValue(group({ status: 'accepted', projects: done, acceptance: acceptance({ verdict: 'unclear', overridden: true }) }));
		await answer('当作通过');
		expect(api.decideAcceptance).toHaveBeenCalledWith('tok', 'g1', 'override');
	});

	it('releases in order, only after a press and a yes', async () => {
		await open(group({ status: 'accepted', projects: done, acceptance: acceptance({ verdict: 'pass' }) }));
		expect(text(q('[data-release-order]'))).toBe('1hub合并并推送 → 等 CI → 部署 2web合并并推送 → 等 CI → 部署');
		await press('[data-release-start]');
		expect(api.releaseGroup).not.toHaveBeenCalled();
		api.releaseGroup.mockResolvedValue(group({ status: 'releasing', projects: done }));
		await answer('开始发布');
		expect(api.releaseGroup).toHaveBeenCalledWith('tok', 'g1', 'start');
	});

	it('a release that stopped half way goes on, stays, or is taken back', async () => {
		await open(
			group({
				status: 'release_failed',
				label: '发布没有完成',
				projects: [part('hub', 'released', { can_rollback: true }), part('web', 'release_failed', { depends_on: ['hub'], note: 'CI 没通过' })],
				acceptance: acceptance({ verdict: 'pass' })
			})
		);
		expect(text(q('[data-group-part="web"] [data-part-note]'))).toBe('CI 没通过');
		expect(text(q('[data-release-rollback]'))).toBe('回滚已发布的（1 个）');
		await press('[data-release-rollback]');
		api.rollbackGroup.mockResolvedValue(group({ status: 'rolling_back' }));
		await answer('开始回滚');
		expect(api.rollbackGroup).toHaveBeenCalledWith('tok', 'g1', ['hub']);
	});
});

describe('starting one', () => {
	it('多个仓库: two at least, one goal, and the page of the group opens', async () => {
		api.listProjectSets.mockResolvedValue({ sets: [{ id: 's1', name: '登录三件套', projects: ['/root/hub', '/root/web', '/root/gone'] }] });
		await mount('../TeamsHome.svelte', {});
		await until(() => q('[data-team-project] option[value="many"]'), 'the repositories are read');
		const where = q('[data-team-project] select') as HTMLSelectElement;
		// Domino does not implement select.value; Svelte reads option:checked.
		Array.from(where.options).forEach((o) => (o.selected = o.value === 'many'));
		where.dispatchEvent(new Event('change'));
		await until(() => q('[data-project-set]'), 'the picker is open');
		await type('#team-goal', '统一登录');
		const submit = q('[data-create-team]') as HTMLButtonElement;
		expect(submit.disabled).toBe(true);
		await press('[data-project-set="登录三件套"]');
		expect(toast.info).toHaveBeenCalledWith('「登录三件套」里有 1 个仓库现在找不到，没有选上');
		expect(submit.disabled).toBe(false);
		api.createGroup.mockResolvedValue(group({ status: 'planning' }));
		q('[data-team-composer]').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await until(() => goto.mock.calls.length, 'the group opens');
		expect(goto).toHaveBeenCalledWith('/teams/group/g1');
		expect(teams.createTeam).not.toHaveBeenCalled();
		expect(api.createGroup.mock.calls[0][1]).toMatchObject({ goal: '统一登录', projects: ['/root/hub', '/root/web'], auto_release: false, max_parallel: 3 });
	});

	it('the list says what each one waits for', async () => {
		api.listGroups.mockResolvedValue({ groups: [group({ projects: [part('hub', 'quota'), part('web', 'running')] }), group({ id: 'g2', title: '旧的', status: 'done', label: '已完成' })] });
		await mount('../TeamsHome.svelte', {});
		await until(() => q('[data-group-row="g1"]'), 'groups listed');
		expect(text(q('[data-group-row="g1"]'))).toContain('额度受限，等你决定');
		expect(q('[data-group-row="g1"]').getAttribute('href')).toBe('/teams/group/g1');
		expect(text(q('[data-group-row="g2"]'))).toContain('已完成');
	});

	// a row as the server lists it: no plan, order or acceptance
	const row = (id: string, status: TeamGroup['status'], updated_at: number) => ({
		id, title: `协作 ${id}`, status, paused: false, label: status, error: null, updated_at,
		settings: { auto_release: false },
		projects: status === 'planning' ? [] : [{ key: 'hub', name: 'hub', state: 'released' as const, quota_holds: [] }]
	});
	const rows = (within = '[data-group-list=""]') => Array.from(target.querySelectorAll(`${within} [data-group-row]`)).map((r) => (r as HTMLElement).dataset.groupRow);

	it('shows every one going on, and reads the ended ones a page at a time', async () => {
		const going = [row('a1', 'planning', 5), row('a2', 'accepted', 4)];
		api.listGroups.mockImplementation(async (_t: string, { before = '' } = {}) =>
			before
				? { groups: [row('e3', 'done', 97), row('a2', 'done', 96)], next: null, total: null }
				: { groups: [...going, row('e1', 'done', 99), row('e2', 'stopped', 98)], next: '98:e2', total: 5 }
		);
		await mount('../TeamsHome.svelte', {});
		await until(() => q('[data-group-row="a1"]'), 'groups listed');
		expect(rows()).toEqual(['a1', 'a2', 'e1']);
		expect(text(q('[data-group-more]'))).toBe('看全部 5 个');
		await press('[data-group-more]');
		expect(rows()).toEqual(['a1', 'a2', 'e1', 'e2']);
		expect(api.listGroups).toHaveBeenCalledTimes(1);
		await press('[data-group-list] [data-load-more-button]');
		expect(api.listGroups).toHaveBeenLastCalledWith('tok', { q: '', before: '98:e2' });
		// one that is going on again is not listed twice
		expect(rows()).toEqual(['a1', 'a2', 'e1', 'e2', 'e3']);
		expect(q('[data-group-list] [data-load-more-button]')).toBeFalsy();
	});

	it('the search finds them too, and leaves the ones above alone', async () => {
		api.listGroups.mockImplementation(async (_t: string, { q: wanted = '' } = {}) =>
			wanted
				? { groups: wanted === '登录' ? ['s1', 's2', 's3', 's4'].map((id, i) => row(id, 'done', 50 - i)) : [], next: null, total: 4 }
				: { groups: [row('e1', 'done', 99)], next: null, total: 1 }
		);
		await mount('../TeamsHome.svelte', {});
		await until(() => q('[data-group-row="e1"]'), 'groups listed');
		await type('input[type="search"]', '登录');
		await until(() => q('[data-group-list="found"]'), 'the search found some');
		expect(rows('[data-group-list="found"]')).toEqual(['s1', 's2', 's3', 's4']);
		expect(rows()).toEqual(['e1']);
		await type('input[type="search"]', '没有的');
		await until(() => !q('[data-group-list="found"]'), 'nothing matches');
		expect(rows()).toEqual(['e1']);
	});
});

describe('the sidebar', () => {
	it('says once when a group waits for the user, not when one of its repositories is done', async () => {
		Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
		(toast as Record<string, unknown>).custom = vi.fn();
		const custom = (toast as unknown as { custom: ReturnType<typeof vi.fn> }).custom;
		const child = (phase: string) => ({ id: 't-hub', title: 'hub', status: 'running', phase, group: { id: 'g9', key: 'hub' }, chat_id: null });
		teams.listTeams.mockResolvedValue({ teams: [child('running')] });
		api.listGroups.mockResolvedValue({ groups: [group({ id: 'g9', status: 'accepting' })] });
		await mount('../TeamsBadge.svelte', {});
		await until(() => q('[data-teams-badge]'), 'the team at work is counted');
		teams.listTeams.mockResolvedValue({ teams: [child('completed')] });
		api.listGroups.mockResolvedValue({ groups: [group({ id: 'g9', status: 'accepted' })] });
		document.dispatchEvent(new Event('visibilitychange'));
		await until(() => custom.mock.calls.length, 'the group is announced');
		document.dispatchEvent(new Event('visibilitychange'));
		await sleep(50);
		expect(custom).toHaveBeenCalledTimes(1);
		expect(custom.mock.calls[0][1].componentProps).toMatchObject({ title: '跨项目协作 · 统一登录', content: '联合验收通过，等你开始发布' });
		expect(q('[data-teams-badge] [aria-label]').getAttribute('aria-label')).toBe('1 个等你决定');
	});
});
