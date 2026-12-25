/**
 * 任务航线 (the mission track): the pure functions behind it — the team's tasks in waves (what can
 * run together), how one task relates to the others (upstream / downstream), the state, clock and
 * progress of one task pod, and the stations after the tasks (整理结论 → 验收 → 独立审查 → 发布 →
 * 归档), read off the data the team already has. No Svelte, no fetch; unit-tested in track.test.ts.
 */
import type {
	Acceptance,
	ConclusionEntry,
	LiveTask,
	StageRunningLine,
	TeamDeployState,
	TeamStage,
	VaultArchive
} from '$lib/apis/teams';
import { acceptanceCount } from '../acceptance';
import { elapsed } from '../clock';
import { openParents, taskDepths, type TaskState } from '../model';
import {
	crewTone,
	deployAuditOf,
	deployPipeline,
	needsRunner,
	runLine,
	type DeployAudit,
	type PipeNode,
	type PipeState,
	type WorkStrategy
} from './deck';

type TrackTask = Pick<LiveTask, 'id' | 'key' | 'parents'> & {
	seq?: number;
	started_at?: number | null;
	completed_at?: number | null;
	status?: string;
	sub_status?: string;
	trail?: unknown;
};

const DONE = new Set(['done', 'archived']);
const isDone = (s?: TaskState | null) => DONE.has(s?.status ?? '');

// --- waves ---------------------------------------------------------------------------------------

/** One wave: the tasks that may run side by side (a dependency layer of the plan). */
export type Wave = {
	index: number;
	ids: string[];
	/** when its first task started (null before, and while replaying a moment before it) */
	startedAt: number | null;
	state: PipeState;
};

const order = (a: TrackTask, b: TrackTask) =>
	(a.seq ?? 0) - (b.seq ?? 0) || a.key.localeCompare(b.key, 'en', { numeric: true });

/** The state of a group of tasks: someone waits for you, failed, at work, all done, stopped, or not yet. */
export const groupState = (tasks: TrackTask[], states: Map<string, TaskState>): PipeState => {
	const st = tasks.map((t) => states.get(t.id));
	const subs = st.map((s) => s?.sub_status ?? 'pending');
	if (
		tasks.some((t, i) => needsRunner(t, st[i])) ||
		subs.some((s) => s === 'waiting_user' || s === 'triage' || s === 'quota_ask' || s === 'quota_paused')
	)
		return 'waiting';
	if (st.some((s) => s?.status === 'triage')) return 'waiting';
	if (subs.some((s) => s === 'failed' || s === 'blocked')) return 'failed';
	if (subs.some((s) => s === 'running' || s === 'review' || s === 'quota_wait')) return 'active';
	if (st.length && st.every((s) => isDone(s))) return 'done';
	if (subs.some((s) => s === 'stopped')) return 'stopped';
	return 'pending';
};

/**
 * The tasks in waves: the plan's own `layers` (task keys) when they cover every task on the board,
 * else the dependency depth (a task the lead added later has no place in the plan's layers). In each
 * wave the tasks keep their planned order. A wave's time is when its first task started — only for
 * a task that has started in `states` (a replay before it has none).
 */
export const trackWaves = (
	tasks: TrackTask[],
	states: Map<string, TaskState>,
	layers?: string[][] | null
): Wave[] => {
	if (!tasks.length) return [];
	const byKey = new Map(tasks.map((t) => [t.key, t]));
	const planned = layers?.length && tasks.every((t) => layers.some((l) => l.includes(t.key)));
	let groups: TrackTask[][];
	if (planned) {
		groups = layers!
			.map((keys) => keys.map((k) => byKey.get(k)).filter((t): t is TrackTask => !!t))
			.filter((g) => g.length)
			.map((g) => [...g].sort(order));
	} else {
		const depths = taskDepths(tasks);
		const by = new Map<number, TrackTask[]>();
		for (const t of [...tasks].sort(order)) {
			const d = depths.get(t.id) ?? 0;
			by.set(d, [...(by.get(d) ?? []), t]);
		}
		groups = [...by.keys()].sort((a, b) => a - b).map((d) => by.get(d) ?? []);
	}
	return groups.map((g, index) => {
		const started = g
			.filter((t) => {
				const s = states.get(t.id);
				return !!t.started_at && !!s && s.sub_status !== 'pending' && s.sub_status !== 'waiting_deps';
			})
			.map((t) => t.started_at as number);
		return {
			index,
			ids: g.map((t) => t.id),
			startedAt: started.length ? Math.min(...started) : null,
			state: groupState(g, states)
		};
	});
};

// --- voyage progress -----------------------------------------------------------------------------

export type GaugeSegment = {
	/** The original zero-based Wave.index. */
	index: number;
	/** The number of distinct tasks in this wave that are present on the track. */
	weight: number;
	state: PipeState;
};

export type TrackGauge = {
	total: number;
	done: number;
	ratio: number;
	/** The first unfinished segment's one-based position among the displayed segments. */
	current: number | null;
	running: number;
	needs: number;
	failed: number;
	segments: GaugeSegment[];
};

/** Summarize the same tasks, states and waves the track is displaying. */
export const trackGauge = (
	tasks: TrackTask[],
	states: Map<string, TaskState>,
	waves: Wave[]
): TrackGauge => {
	const total = tasks.length;
	const taskIds = new Set<string>();
	const counts = { run: 0, user: 0, fail: 0 };
	let done = 0;
	for (const task of tasks) {
		taskIds.add(task.id);
		const state = states.get(task.id);
		if (isDone(state)) done++;
		const tone = podTone(task, state);
		if (tone === 'run' || tone === 'user' || tone === 'fail') counts[tone]++;
	}

	const segments: GaugeSegment[] = [];
	for (const { index, ids, state } of waves) {
		const weight = new Set(ids.filter((id) => taskIds.has(id))).size;
		if (weight > 0) segments.push({ index, weight, state });
	}
	const current = segments.findIndex(({ state }) => state !== 'done' && state !== 'skipped');

	return {
		total,
		done,
		ratio: total > 0 ? done / total : 0,
		current: current >= 0 ? current + 1 : null,
		running: counts.run,
		needs: counts.user,
		failed: counts.fail,
		segments
	};
};

// --- related tasks -------------------------------------------------------------------------------

/** Everything a task waits on (up, transitively) and everything that waits on it (down). */
export const relatedTasks = (
	tasks: Pick<LiveTask, 'id' | 'parents'>[],
	id: string | null
): { up: Set<string>; down: Set<string> } => {
	const up = new Set<string>();
	const down = new Set<string>();
	if (!id) return { up, down };
	const byId = new Map(tasks.map((t) => [t.id, t]));
	const children = new Map<string, string[]>();
	for (const t of tasks) for (const p of t.parents) children.set(p, [...(children.get(p) ?? []), t.id]);
	const walk = (from: string, next: (x: string) => string[], into: Set<string>) => {
		for (const n of next(from)) {
			if (n === id || into.has(n) || !byId.has(n)) continue;
			into.add(n);
			walk(n, next, into);
		}
	};
	walk(id, (x) => byId.get(x)?.parents ?? [], up);
	walk(id, (x) => children.get(x) ?? [], down);
	return { up, down };
};

/** How a pod stands to the one in focus: itself, upstream, downstream, unrelated (dimmed), or none in focus. */
export const relationOf = (
	id: string,
	focus: string | null,
	rel: { up: Set<string>; down: Set<string> }
): 'self' | 'up' | 'down' | 'other' | null =>
	!focus ? null : id === focus ? 'self' : rel.up.has(id) ? 'up' : rel.down.has(id) ? 'down' : 'other';

// --- one pod -------------------------------------------------------------------------------------

/**
 * The colour of a pod (its top edge, its lamp): at work, needs you (a question, or a runner to pick),
 * failed, queued, done, stopped — and idle for one still waiting for the tasks before it (the
 * track would be loud if every future pod glowed amber).
 */
export type PodTone = 'run' | 'user' | 'fail' | 'wait' | 'done' | 'stop' | 'idle';

export const podTone = (task: TrackTask, state?: TaskState | null): PodTone => {
	if (needsRunner(task, state)) return 'user';
	if (isDone(state)) return 'done';
	if (state?.status === 'triage') return 'user';
	const sub = state?.sub_status ?? 'pending';
	if (sub === 'waiting_deps' || sub === 'pending') return 'idle';
	return crewTone(sub);
};

/** The word under a pod's lamp. */
export const POD_WORD: Record<PodTone, string> = {
	run: '执行中',
	user: '等你',
	fail: '失败',
	wait: '排队',
	done: '完成',
	stop: '已停止',
	idle: '未开始'
};

/** A pod's state word: the tone's, finer where the status says more (受阻, 额度受限, 审阅中, 等前置). */
export const podWord = (task: TrackTask, state?: TaskState | null): string => {
	if (needsRunner(task, state)) return '等你换执行器';
	const sub = state?.sub_status ?? '';
	if (sub === 'blocked') return '受阻';
	if (sub === 'quota_ask') return '额度受限，等你';
	if (sub === 'quota_wait') return '等额度恢复';
	if (sub === 'quota_paused') return '保持暂停';
	if (sub === 'review') return '审阅中';
	if (sub === 'waiting_user' || state?.status === 'triage') return '等你回复';
	if (sub === 'waiting_deps') return '等前置';
	return POD_WORD[podTone(task, state)];
};

/**
 * A pod's clock: how long it took (done), how long it has been at it (running, follows `now`), or
 * which tasks it waits for (「等 T1、T3」). Nothing while replaying a running task (the clock is
 * the wall's, not the replay's) or when the data has no times.
 */
export const podClock = (
	task: TrackTask,
	state: TaskState | null | undefined,
	keyOf: Map<string, string>,
	states: Map<string, TaskState>,
	now: number,
	replay = false
): { kind: 'took' | 'running' | 'waits'; text: string } | null => {
	if (isDone(state) && task.started_at && task.completed_at && !replay)
		return { kind: 'took', text: elapsed(task.completed_at - task.started_at) };
	const tone = podTone(task, state);
	if ((tone === 'run' || tone === 'user' || tone === 'wait') && task.started_at && !replay && state?.sub_status !== 'queued')
		return { kind: 'running', text: elapsed(now - task.started_at) };
	if (state?.sub_status === 'waiting_deps') {
		const open = openParents(task, states).map((p) => keyOf.get(p) ?? p);
		if (open.length) return { kind: 'waits', text: `等 ${open.join('、')}` };
	}
	return null;
};

/**
 * How far a running task is against how long such tasks usually take here (the stage's `typical`
 * for it): 0–1, `over` once past it (the bar stops full and turns amber). null without a typical.
 */
export const podProgress = (
	line: Pick<StageRunningLine, 'since' | 'typical'> | null | undefined,
	startedAt: number | null | undefined,
	now: number
): { ratio: number; over: boolean } | null => {
	const typical = line?.typical ?? 0;
	const since = line?.since ?? startedAt ?? 0;
	if (!typical || !since) return null;
	const spent = Math.max(0, now - since);
	return { ratio: Math.min(1, spent / typical), over: spent > typical };
};

// --- stations after the tasks --------------------------------------------------------------------

export type StationKey = 'conclude' | 'accept' | 'audit' | 'deploy' | 'archive';

export type Station = {
	key: StationKey;
	label: string;
	state: PipeState;
	/** one line of read-out (who, a verdict, a path) */
	readout: string;
	/** 验收: met / partial / unmet; the gaps' count */
	verdict?: Acceptance['verdict'];
	gaps?: number;
	/** 独立审查: who reviews, the rounds */
	audit?: DeployAudit;
	/** 发布: its steps (合并 推送 CI 部署 清理 核实), the commit and the CI run */
	steps?: PipeNode[];
	sha?: string;
	ciUrl?: string;
	title?: string;
};

const STEP_STATE: Record<string, PipeState> = { done: 'done', active: 'active', pending: 'pending' };

const VERDICT_TEXT: Record<string, string> = { met: '目标已达成', partial: '部分达成', unmet: '没有达成' };

const ARCHIVE_STATE: Record<VaultArchive['status'], PipeState> = {
	pending: 'active',
	running: 'active',
	saved: 'done',
	skipped: 'skipped',
	failed: 'failed'
};

export type StationInput = {
	/** the team ran all its tasks (or stopped): what comes after them is under way */
	stage?: Pick<TeamStage, 'steps'> | null;
	conclusion?: ConclusionEntry | null;
	deploy?: TeamDeployState | null;
	strategy?: WorkStrategy | null;
	/** a project team that merges, pushes and deploys on its own once done */
	ships?: boolean;
	/** a replay: only the tasks are replayed, nothing after them is drawn */
	replay?: boolean;
	stopped?: boolean;
};

/**
 * The stations after the tasks, only those the data has: the conclusion and the check against the
 * goal (every team that runs gets both: the stage's steps say where they are), the review before
 * release and the release itself (a team that ships, or a deploy record), and the Obsidian archive
 * (once the lead decided). A stopped team that never got to them shows none of the future ones.
 */
export const trackStations = (input: StationInput): Station[] => {
	if (input.replay) return [];
	const out: Station[] = [];
	const steps = new Map((input.stage?.steps ?? []).map((s) => [s.key, STEP_STATE[s.state] ?? 'pending']));
	const c = input.conclusion ?? null;
	const future = !input.stopped;

	// 整理结论
	const cState: PipeState | null =
		c?.status === 'ready'
			? 'done'
			: c?.status === 'generating'
				? 'active'
				: c?.status === 'failed'
					? 'failed'
					: (steps.get('conclude') ?? (future ? 'pending' : null));
	if (cState && (c || steps.has('conclude') || future)) {
		out.push({
			key: 'conclude',
			label: '整理结论',
			state: cState,
			readout:
				cState === 'done'
					? [c?.model, c?.chars ? `${(c.chars / 1000).toFixed(1)}k 字` : ''].filter(Boolean).join(' · ') || '完整结果已整理好'
					: cState === 'active'
						? '负责人在整合各成员的成果'
						: cState === 'failed'
							? '没写成，可以在「结论」里重新生成'
							: '全部任务完成后由负责人整合'
		});
	}

	// 验收
	const a = c?.acceptance ?? null;
	const aState: PipeState | null = a
		? a.status === 'ready'
			? a.verdict === 'unmet'
				? 'failed'
				: 'done'
			: a.status === 'checking'
				? 'active'
				: 'failed'
		: (steps.get('check') ?? null);
	if (aState && (a || steps.has('check'))) {
		const gaps = a?.gaps?.length ?? 0;
		out.push({
			key: 'accept',
			label: '验收',
			state: aState,
			...(a?.verdict ? { verdict: a.verdict } : {}),
			...(gaps ? { gaps } : {}),
			readout: a
				? a.status === 'ready'
					? [VERDICT_TEXT[a.verdict ?? ''] ?? '已验收', acceptanceCount(a)].filter(Boolean).join(' · ')
					: a.status === 'checking'
						? '负责人在对照目标验收'
						: '验收没做成'
				: aState === 'pending'
					? '负责人对照目标验收'
					: aState === 'done'
						? '已验收'
						: '',
			...(a?.summary ? { title: a.summary } : {})
		});
	}

	// 交付前独立审查 + 发布
	const d = input.deploy ?? null;
	if (d?.steps?.length || (input.ships && future)) {
		const audit = d ? deployAuditOf(d, input.strategy) : null;
		const plannedAudit = !d && input.strategy?.audit ? input.strategy.audit : null;
		if (audit || plannedAudit) {
			const who = audit
				? runLine(audit.runner, audit.model, audit.effort)
				: runLine(plannedAudit!.runner, plannedAudit!.model, plannedAudit!.effort);
			const rounds = audit ? audit.rounds : plannedAudit!.rounds;
			const where = audit
				? audit.fixer
					? `第 ${audit.round} 轮 · ${audit.fixer} 修复中`
					: audit.passed && audit.round
						? `第 ${audit.round} 轮通过`
						: audit.round
							? `第 ${audit.round}/${audit.rounds || audit.round} 轮`
							: rounds
								? `最多 ${rounds} 轮`
								: ''
				: rounds
					? `最多 ${rounds} 轮`
					: '';
			out.push({
				key: 'audit',
				label: '独立审查',
				state: audit ? (audit.state === 'active' && d?.status !== 'running' ? 'failed' : audit.state) : 'pending',
				readout: [who, where].filter(Boolean).join(' · '),
				...(audit ? { audit } : {})
			});
		}
		const steps = d ? deployPipeline(d, input.strategy).filter((s) => s.key !== 'review') : [];
		const reviewOpen = !!audit && !['done', 'skipped'].includes(audit.state);
		const state: PipeState = !d
			? 'pending'
			: reviewOpen
				? 'pending'
				: ({ running: 'active', succeeded: 'done', failed: 'failed', interrupted: 'stopped', skipped: 'skipped' } as Record<string, PipeState>)[d.status] ?? 'pending';
		out.push({
			key: 'deploy',
			label: '发布',
			state,
			readout: !d
				? '合并 · 推送 · 部署'
				: state === 'done'
					? `已上线${d.seconds ? ` · ${elapsed(d.seconds)}` : ''}`
					: state === 'failed'
						? d.error || '部署失败'
						: state === 'stopped'
							? '已中断'
							: state === 'skipped'
								? '已暂停自动部署'
								: reviewOpen
									? '等审查通过'
									: '推送部署中',
			...(steps.length ? { steps } : {}),
			...(d?.sha ? { sha: d.sha.slice(0, 7) } : {}),
			...(d?.ci_url ? { ciUrl: d.ci_url } : {})
		});
	}

	// 归档（Obsidian）
	const v = c?.vault_archive ?? null;
	if (v) {
		const name = (v.path ?? '').split('/').pop()?.replace(/\.md$/, '') ?? '';
		out.push({
			key: 'archive',
			label: '归档',
			state: ARCHIVE_STATE[v.status] ?? 'pending',
			readout:
				v.status === 'saved'
					? `Obsidian · ${name || '已写入'}`
					: v.status === 'skipped'
						? `未写入${v.reason ? ` · ${v.reason}` : ''}`
						: v.status === 'failed'
							? `写入失败${v.error ? ` · ${v.error}` : ''}`
							: '判断要不要写进知识库',
			...(v.path ? { title: v.path } : {})
		});
	}
	return out;
};

/** How the whole run ended (the ring at the end of the spine): null while it is not over. */
export const trackEnd = (input: {
	phase: string;
	stopped?: boolean;
	deploy?: Pick<TeamDeployState, 'status'> | null;
	stations?: Station[];
}): 'done' | 'fail' | 'stop' | null => {
	if (input.stopped || input.phase === 'stopped') return 'stop';
	if (input.phase !== 'completed') return null;
	const open = (input.stations ?? []).some((s) => s.state === 'active');
	if (open) return null;
	if (input.deploy?.status === 'failed') return 'fail';
	return 'done';
};
