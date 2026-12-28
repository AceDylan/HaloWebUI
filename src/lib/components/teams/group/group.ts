import type {
	GroupBrief,
	GroupPart,
	GroupPlan,
	GroupPlanProject,
	GroupStatus,
	PartState,
	TeamGroup
} from '$lib/apis/team-groups';
import type { QuotaHold } from '$lib/apis/teams';
import type { Tone } from '../model';
import { taskDepths } from '../model';

export const MAX_PROJECTS = 8;
export const MAX_PARALLEL = 5;

export const PART_LABEL: Record<PartState, string> = {
	waiting: '还没开始',
	planning: '制定计划',
	running: '开发中',
	rework: '返工中',
	paused: '已暂停',
	quota: '额度受限',
	attention: '需要处理',
	ready: '已完成',
	failed: '没做成',
	stopped: '已停止',
	releasing: '发布中',
	released: '已发布',
	release_failed: '发布失败',
	rolling_back: '回滚中',
	rollback_failed: '回滚失败',
	rolled_back: '已回滚',
	skipped: '已跳过'
};

export const PART_TONE: Record<PartState, Tone> = {
	waiting: 'idle',
	planning: 'run',
	running: 'run',
	rework: 'run',
	paused: 'stop',
	quota: 'quota',
	attention: 'user',
	ready: 'done',
	failed: 'fail',
	stopped: 'stop',
	releasing: 'run',
	released: 'done',
	release_failed: 'fail',
	rolling_back: 'run',
	rollback_failed: 'fail',
	rolled_back: 'stop',
	skipped: 'idle'
};

/** A group as its page has it, or as a row of the list (without order and acceptance). */
type Listed = GroupBrief & Partial<Pick<TeamGroup, 'order' | 'acceptance'>>;

/** Repositories stopped on a spent quota that wait for the user (the list has no holds: the state says it). */
const askingParts = (parts: GroupBrief['projects']) =>
	parts.filter((p) => p.state === 'quota' && (!p.quota_holds.length || p.quota_holds.some((h) => h.state !== 'waiting')));
const asksQuota = (group: Listed) =>
	!isOver(group.status) &&
	(askingParts(group.projects).length > 0 || groupHolds(group).some((h) => h.state !== 'waiting'));

/** The status in words; a quota that waits for the user is said instead of the stage. */
export const groupLabel = (group: Listed): string =>
	!group.paused && asksQuota(group) ? '额度受限，等你决定' : group.label;

/** The status key StatusChip draws a group's state with. */
export const groupChip = (group: Listed): string => {
	if (group.paused && !isOver(group.status)) return 'paused';
	if (asksQuota(group)) return 'quota_ask';
	return (
		{
			planning: 'running',
			plan_ready: 'waiting_user',
			plan_failed: 'failed',
			running: 'running',
			accepting: 'running',
			accepted: group.settings.auto_release ? 'running' : 'waiting_user',
			rejected: 'waiting_user',
			releasing: 'running',
			release_failed: 'failed',
			rolling_back: 'running',
			rolled_back: 'stopped',
			done: 'done',
			stopped: 'stopped',
			cancelled: 'stopped'
		} as Record<GroupStatus, string>
	)[group.status];
};

const OVER: GroupStatus[] = ['done', 'rolled_back', 'stopped', 'cancelled'];
export const isOver = (status: GroupStatus) => OVER.includes(status);
/** It moves on by itself: worth reading again soon. */
export const isMoving = (group: TeamGroup) =>
	['planning', 'running', 'accepting', 'releasing', 'rolling_back'].includes(group.status) ||
	(group.status === 'accepted' && !!group.settings.auto_release);

/** It stands still until the user says what next (a spent quota is asked for by its team). */
export const asksUser = (group: Listed) =>
	!group.paused &&
	(['plan_ready', 'plan_failed', 'rejected', 'release_failed'].includes(group.status) ||
		(group.status === 'accepted' && !group.settings.auto_release));

/** Every quota pause of the group, its joint acceptance included. */
export const groupHolds = (group: Listed | null | undefined): QuotaHold[] => [
	...(group?.projects ?? []).flatMap((p) => p.quota_holds ?? []),
	...(group?.acceptance?.quota_holds ?? [])
];

/** The repositories in the order they can start: 第 1 批 waits for nothing, the next for those before. */
export const batches = <T extends { key: string; depends_on: string[] }>(parts: T[]): T[][] => {
	const depths = taskDepths(parts.map((p) => ({ id: p.key, parents: p.depends_on ?? [] })));
	const out: T[][] = [];
	for (const part of parts) (out[depths.get(part.key) ?? 0] ??= []).push(part);
	return out.filter((b) => b?.length);
};

/** The same with a name for each batch; what is left out comes last, under its own name. */
export const namedBatches = <T extends { key: string; depends_on: string[] }>(
	parts: T[],
	leftOut: (part: T) => boolean
): { name: string; parts: T[] }[] => {
	const rows = batches(parts.filter((p) => !leftOut(p)));
	const out = rows.map((b, i) => ({
		name: rows.length === 1 ? '同时做' : i === 0 ? '先做' : `第 ${i + 1} 批`,
		parts: b
	}));
	const rest = parts.filter(leftOut);
	return rest.length ? [...out, { name: '这次不做', parts: rest }] : out;
};

/** What a repository still waits for: the ones it depends on that are not done. */
export const waitsFor = (part: GroupPart, parts: GroupPart[]): string[] =>
	part.state === 'waiting'
		? part.depends_on.filter((key) => {
				const other = parts.find((p) => p.key === key);
				return !!other && !['ready', 'released', 'skipped'].includes(other.state);
			})
		: [];

const FACTS: [PartState[], string][] = [
	[['quota'], '额度受限'],
	[['attention', 'failed', 'stopped'], '需要你处理'],
	[['planning', 'running', 'rework'], '在做'],
	[['paused'], '已暂停'],
	[['waiting'], '在等'],
	[['ready'], '做好了'],
	[['releasing'], '发布中'],
	[['release_failed', 'rollback_failed'], '发布没成功'],
	[['released'], '已发布'],
	[['rolling_back'], '回滚中'],
	[['rolled_back'], '已回滚'],
	[['skipped'], '跳过']
];
/** 「5 个仓库 · 2 个在做 · 1 个额度受限」 */
export const tally = (parts: Pick<GroupPart, 'state'>[]): string =>
	[
		`${parts.length} 个仓库`,
		...FACTS.map(([states, word]) => [parts.filter((p) => states.includes(p.state)).length, word] as const)
			.filter(([n]) => n)
			.map(([n, word]) => `${n} 个${word}`)
	].join(' · ');

/** One sentence: what happens now, and what it waits for. */
export const nowLine = (group: Listed): string => {
	const parts = group.projects;
	const asking = askingParts(parts);
	const stuck = parts.filter((p) => ['attention', 'failed', 'stopped'].includes(p.state));
	const names = (rows: Pick<GroupPart, 'name'>[]) => rows.map((p) => p.name).join('、');
	if (group.paused && !isOver(group.status)) return '整个协作已暂停：不会开始新的仓库，验收和发布也不会进行。';
	switch (group.status) {
		case 'planning':
			return '负责人在看各仓库的现状，写统一计划和跨项目约定。';
		case 'plan_ready':
			return '看一遍各仓库要做什么、谁等谁、约定和验收标准，批准后开始。';
		case 'plan_failed':
			return group.error || '计划没做出来，可以重新生成。';
		case 'running': {
			if (asking.length)
				return `${names(asking)} 额度受限，等你决定；不依赖它的仓库照常继续，联合验收和发布先等着。`;
			if (stuck.length) return `${names(stuck)} 需要你处理，处理好才能联合验收；其他仓库照常继续。`;
			return '各仓库在自己的工作区里进行，全部做好后联合验收。';
		}
		case 'accepting':
			return group.acceptance?.quota_holds.some((h) => h.state !== 'waiting')
				? '联合验收额度受限，等你决定。'
				: '各仓库都做好了，正在把改动放在一起验收。';
		case 'accepted':
			return group.settings.auto_release
				? '联合验收已过，马上按依赖顺序发布。'
				: '联合验收已过，等你开始发布。';
		case 'rejected':
			return group.acceptance?.verdict === 'unclear'
				? '联合验收没有写清结论，看一下再决定。'
				: '联合验收没通过，还没有发布任何仓库。';
		case 'releasing':
			return `按依赖顺序一个一个发布：${(group.order ?? []).join(' → ')}。`;
		case 'release_failed':
			return '发布停在没成功的仓库，后面的还没发布；已发布的可以保留，也可以回滚。';
		case 'rolling_back':
			return '正在按相反的顺序撤回已发布的改动。';
		case 'rolled_back':
			return '已发布的改动都撤回了，各仓库的分支和结论还在。';
		case 'done':
			return '全部完成。';
		case 'stopped':
			return '已停止，已有的改动和记录都保留。';
		default:
			return '';
	}
};

// --- what can be done ----------------------------------------------------------------------------------------

const PART_OPEN: GroupStatus[] = ['running', 'accepting', 'accepted', 'rejected', 'release_failed'];

/** What a repository offers now (the server checks the same again). */
export const partActions = (group: TeamGroup, part: GroupPart): ('retry' | 'skip' | 'rework')[] => {
	if (!PART_OPEN.includes(group.status)) return [];
	const out: ('retry' | 'skip' | 'rework')[] = [];
	if (part.team_id && ['ready', 'release_failed'].includes(part.state) && !part.unchanged) out.push('rework');
	if (['failed', 'stopped', 'attention'].includes(part.state)) out.push('retry');
	if (['failed', 'stopped', 'attention', 'waiting', 'quota'].includes(part.state)) out.push('skip');
	return out;
};

export const canPause = (group: TeamGroup) =>
	['running', 'accepting', 'accepted', 'releasing', 'rolling_back'].includes(group.status);
export const canStop = (group: TeamGroup) => canPause(group) || ['rejected', 'release_failed'].includes(group.status);
export const canDelete = (group: TeamGroup) => isOver(group.status) || ['plan_ready', 'plan_failed'].includes(group.status);

/** The joint acceptance can be started over, by someone else if wanted: under way, or when it did not pass. */
export const canRecheck = (group: TeamGroup) =>
	!group.paused && (group.status === 'accepting' || group.status === 'rejected') && !!group.acceptance.team_id;

/** Released repositories that can be taken back, in the order they would be (the last released first). */
export const rollbackKeys = (group: TeamGroup): string[] =>
	['done', 'release_failed', 'stopped', 'rolled_back'].includes(group.status)
		? [...group.order].reverse().filter((key) => group.projects.find((p) => p.key === key)?.can_rollback)
		: [];

/** What a release would touch: done, changed, not skipped, not out yet. */
export const releaseKeys = (group: TeamGroup): string[] =>
	group.order.filter((key) => {
		const p = group.projects.find((x) => x.key === key);
		return !!p && !p.unchanged && !['skipped', 'released'].includes(p.state);
	});

/** Repositories that cannot be released now, with the reason. */
export const blockedReleases = (parts: { key: string; skip?: boolean; deploy_profile?: { blocked?: string } | null }[]) =>
	parts.filter((p) => !p.skip && p.deploy_profile?.blocked).map((p) => ({ key: p.key, why: p.deploy_profile!.blocked! }));

/** 「已推送后等 CI、自动部署」: what a release of this repository does. */
export const releaseText = (profile: GroupPlanProject['deploy_profile']): string => {
	if (!profile) return '';
	if (profile.blocked) return `现在发布不了：${profile.blocked}`;
	if (!profile.has_ci && !profile.has_command) return '合并并推送（没有配置部署，线上不会自动更新）';
	return ['合并并推送', profile.has_ci && '等 CI', profile.has_command && '部署', profile.has_verify && '核实线上']
		.filter(Boolean)
		.join(' → ');
};

// --- editing the plan ----------------------------------------------------------------------------------------

export type PlanDraft = {
	contract: string;
	acceptance: string;
	max_parallel: number;
	auto_release: boolean;
	projects: { key: string; name: string; path: string; goal: string; depends_on: string[]; skip: boolean; reason: string; files: string[] }[];
};

export const draftOf = (group: Pick<TeamGroup, 'plan' | 'settings'>): PlanDraft => {
	const plan: GroupPlan = group.plan ?? { projects: [] };
	return {
		contract: plan.contract ?? '',
		acceptance: (plan.acceptance ?? []).join('\n'),
		max_parallel: group.settings.max_parallel,
		auto_release: !!group.settings.auto_release,
		projects: plan.projects.map((p) => ({
			key: p.key,
			name: p.name || p.key,
			path: p.path,
			goal: p.goal ?? '',
			depends_on: [...(p.depends_on ?? [])],
			skip: !!p.skip,
			reason: p.reason ?? '',
			files: [...(p.files ?? [])]
		}))
	};
};

export const acceptanceLines = (text: string): string[] =>
	text
		.split('\n')
		.map((l) => l.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').trim())
		.filter(Boolean)
		.slice(0, 10);

/** Whether *key* would, through others, wait for itself if it also waited for *dep*. */
export const wouldLoop = (projects: { key: string; depends_on: string[] }[], key: string, dep: string): boolean => {
	const needs = new Map(projects.map((p) => [p.key, p.depends_on]));
	const seen = new Set<string>();
	const reaches = (at: string): boolean => {
		if (at === key) return true;
		if (seen.has(at)) return false;
		seen.add(at);
		return (needs.get(at) ?? []).some(reaches);
	};
	return reaches(dep);
};

export const planProblem = (draft: PlanDraft): string => {
	const at = draft.projects.filter((p) => !p.skip);
	if (!at.length) return '至少要做一个仓库';
	const empty = at.find((p) => !p.goal.trim());
	if (empty) return `写一下 ${empty.name} 要做什么，或者选择不改它`;
	return '';
};
