import { describe, expect, it } from 'vitest';
import type { GroupPart, PartState, TeamGroup } from '$lib/apis/team-groups';
import type { QuotaHold } from '$lib/apis/teams';
import {
	acceptanceLines,
	asksUser,
	batches,
	blockedReleases,
	canDelete,
	canPause,
	canStop,
	draftOf,
	groupChip,
	groupHolds,
	groupLabel,
	isMoving,
	namedBatches,
	nowLine,
	partActions,
	planProblem,
	releaseKeys,
	releaseText,
	rollbackKeys,
	tally,
	waitsFor,
	wouldLoop
} from './group';

const part = (key: string, state: PartState, over: Partial<GroupPart> = {}): GroupPart => ({
	key,
	name: key,
	path: `/root/${key}`,
	goal: `做 ${key}`,
	depends_on: [],
	reason: '',
	state,
	note: '',
	unchanged: false,
	team_id: state === 'waiting' || state === 'skipped' ? null : `t_${key}`,
	attempt: 1,
	team: null,
	progress: null,
	quota_holds: [],
	deploy: null,
	rollback: null,
	can_rollback: false,
	deploy_profile: {},
	...over
});
const hold = (state: QuotaHold['state']): QuotaHold => ({ id: 'h', task_id: 't', state, runner: 'codex', group: 'codex' });
const group = (over: Partial<TeamGroup> = {}): TeamGroup => ({
	id: 'g1',
	title: '统一登录',
	goal: '统一登录',
	status: 'running',
	paused: false,
	label: '',
	error: null,
	plan: null,
	revision: 1,
	settings: { max_parallel: 3, auto_release: false },
	projects: [],
	order: [],
	acceptance: { attempt: 0, team_id: null, verdict: null, issues: {}, overridden: false, state: null, note: '', quota_holds: [] },
	created_at: 1,
	updated_at: 1,
	approved_at: null,
	finished_at: null,
	...over
});

// the example of the request: five repositories, two stopped by one account
const five = () => [
	part('Hub', 'quota', { quota_holds: [hold('ask')] }),
	part('HaloWebUI', 'running'),
	part('WebObsidian', 'running'),
	part('CF 监控', 'quota', { quota_holds: [hold('ask')] }),
	part('llm-gateway', 'ready')
];

describe('where a group stands', () => {
	it('says what each repository does, and that the rest goes on past a quota pause', () => {
		const g = group({ projects: five() });
		expect(tally(g.projects)).toBe('5 个仓库 · 2 个额度受限 · 2 个在做 · 1 个做好了');
		expect(nowLine(g)).toBe('Hub、CF 监控 额度受限，等你决定；不依赖它的仓库照常继续，联合验收和发布先等着。');
		expect(groupChip(g)).toBe('quota_ask');
		expect(groupHolds(g)).toHaveLength(2);
		expect(groupLabel({ ...g, label: '开发中' })).toBe('额度受限，等你决定');
		expect(groupLabel({ ...g, label: '已暂停 · 开发中', paused: true })).toBe('已暂停 · 开发中');
	});
	it('the list, which has no holds, goes by the state', () => {
		expect(groupChip(group({ projects: [part('Hub', 'quota')] }))).toBe('quota_ask');
	});
	it('a pause the user chose to wait out is not a question', () => {
		const g = group({ projects: [part('Hub', 'quota', { quota_holds: [hold('waiting')] }), part('B', 'running')] });
		expect(groupChip(g)).toBe('running');
		expect(nowLine(g)).toBe('各仓库在自己的工作区里进行，全部做好后联合验收。');
	});
	it('counts the joint acceptance’s quota pause too', () => {
		const g = group({ status: 'accepting' });
		g.acceptance.quota_holds = [hold('ask')];
		expect(groupChip(g)).toBe('quota_ask');
		expect(nowLine(g)).toBe('联合验收额度受限，等你决定。');
	});
	it('paused beats everything but an end', () => {
		expect(groupChip(group({ paused: true, projects: five() }))).toBe('paused');
		expect(groupChip(group({ paused: true, status: 'done' }))).toBe('done');
	});
	it('waits for the user after the acceptance unless it releases by itself', () => {
		expect(groupChip(group({ status: 'accepted' }))).toBe('waiting_user');
		expect(isMoving(group({ status: 'accepted' }))).toBe(false);
		const auto = group({ status: 'accepted', settings: { max_parallel: 3, auto_release: true } });
		expect(groupChip(auto)).toBe('running');
		expect(isMoving(auto)).toBe(true);
	});
	it('knows what stands still until the user decides', () => {
		expect(['plan_ready', 'rejected', 'release_failed', 'accepted'].map((status) => asksUser(group({ status: status as TeamGroup['status'] })))).toEqual([true, true, true, true]);
		expect(asksUser(group())).toBe(false);
		expect(asksUser(group({ status: 'accepted', settings: { max_parallel: 3, auto_release: true } }))).toBe(false);
	});
	it('every status has a sentence', () => {
		for (const status of ['planning', 'plan_ready', 'plan_failed', 'running', 'accepting', 'accepted', 'rejected', 'releasing', 'release_failed', 'rolling_back', 'rolled_back', 'done', 'stopped'] as const)
			expect(nowLine(group({ status, order: ['a', 'b'] }))).not.toBe('');
	});
});

describe('order', () => {
	const parts = [part('web', 'waiting', { depends_on: ['api'] }), part('api', 'running'), part('app', 'waiting', { depends_on: ['web', 'api'] })];
	it('groups the repositories by when they can start', () => {
		expect(batches(parts).map((b) => b.map((p) => p.key))).toEqual([['api'], ['web'], ['app']]);
	});
	it('puts what is left out last, and counts the rest without it', () => {
		const names = (rows: GroupPart[]) =>
			namedBatches(rows, (p) => p.state === 'skipped').map((b) => [b.name, b.parts.map((p) => p.key)]);
		expect(names([part('wiki', 'skipped'), ...parts])).toEqual([
			['先做', ['api']],
			['第 2 批', ['web']],
			['第 3 批', ['app']],
			['这次不做', ['wiki']]
		]);
		expect(names([part('web', 'waiting', { depends_on: ['api'] }), part('api', 'skipped')])).toEqual([
			['同时做', ['web']],
			['这次不做', ['api']]
		]);
	});
	it('names what a repository still waits for', () => {
		expect(waitsFor(parts[0], parts)).toEqual(['api']);
		expect(waitsFor(parts[2], [parts[0], part('api', 'ready'), parts[2]])).toEqual(['web']);
		expect(waitsFor(parts[1], parts)).toEqual([]);
	});
	it('finds a dependency that would close a loop', () => {
		expect(wouldLoop(parts, 'api', 'app')).toBe(true);
		expect(wouldLoop(parts, 'app', 'api')).toBe(false);
		expect(wouldLoop(parts, 'api', 'api')).toBe(true);
	});
});

describe('what can be done', () => {
	it('offers a repository only what the server takes', () => {
		const g = group();
		expect(partActions(g, part('a', 'ready'))).toEqual(['rework']);
		expect(partActions(g, part('a', 'ready', { unchanged: true }))).toEqual([]);
		expect(partActions(g, part('a', 'failed'))).toEqual(['retry', 'skip']);
		expect(partActions(g, part('a', 'waiting'))).toEqual(['skip']);
		expect(partActions(g, part('a', 'quota'))).toEqual(['skip']);
		expect(partActions(g, part('a', 'running'))).toEqual([]);
		expect(partActions(group({ status: 'releasing' }), part('a', 'failed'))).toEqual([]);
		expect(partActions(group({ status: 'done' }), part('a', 'ready'))).toEqual([]);
	});
	it('pauses, stops and deletes in the states that allow it', () => {
		expect(canPause(group())).toBe(true);
		expect(canPause(group({ status: 'planning' }))).toBe(false);
		expect(canStop(group({ status: 'rejected' }))).toBe(true);
		expect(canStop(group({ status: 'done' }))).toBe(false);
		expect(canDelete(group())).toBe(false);
		expect(canDelete(group({ status: 'plan_failed' }))).toBe(true);
	});
	it('takes releases back in reverse, only what can be', () => {
		const g = group({
			status: 'release_failed',
			order: ['api', 'web', 'app'],
			projects: [part('api', 'released', { can_rollback: true }), part('web', 'released', { can_rollback: true }), part('app', 'release_failed')]
		});
		expect(rollbackKeys(g)).toEqual(['web', 'api']);
		expect(rollbackKeys({ ...g, status: 'releasing' })).toEqual([]);
		expect(releaseKeys(g)).toEqual(['app']);
	});
	it('says what a release does, and what stops one', () => {
		expect(releaseText({ has_ci: true, has_command: true })).toBe('合并并推送 → 等 CI → 部署');
		expect(releaseText({ has_ci: false, has_command: false })).toBe('合并并推送（没有配置部署，线上不会自动更新）');
		expect(releaseText({ blocked: '缺少部署脚本' })).toBe('现在发布不了：缺少部署脚本');
		expect(blockedReleases([{ key: 'a', deploy_profile: { blocked: 'x' } }, { key: 'b', skip: true, deploy_profile: { blocked: 'y' } }])).toEqual([{ key: 'a', why: 'x' }]);
	});
});

describe('the plan as edited', () => {
	const plan = { contract: 'POST /login', acceptance: ['能登录', '旧接口还在'], projects: [{ key: 'api', path: '/r/api', goal: '接口', depends_on: [] }, { key: 'web', path: '/r/web', goal: '', depends_on: ['api'], skip: true, reason: '不用改' }] };
	it('copies the plan, so that editing does not touch what is shown', () => {
		const draft = draftOf(group({ plan }));
		draft.projects[1].depends_on.push('x');
		expect(plan.projects[1].depends_on).toEqual(['api']);
		expect(draft.acceptance).toBe('能登录\n旧接口还在');
		expect(planProblem(draft)).toBe('');
	});
	it('asks for a goal where one is missing, and for one repository at least', () => {
		const draft = draftOf(group({ plan }));
		draft.projects[1].skip = false;
		expect(planProblem(draft)).toBe('写一下 web 要做什么，或者选择不改它');
		draft.projects.forEach((p) => (p.skip = true));
		expect(planProblem(draft)).toBe('至少要做一个仓库');
	});
	it('reads one check a line, list marks or not', () => {
		expect(acceptanceLines('1. 能登录\n- 旧接口还在\n\n  3、错误码一致')).toEqual(['能登录', '旧接口还在', '错误码一致']);
	});
});
