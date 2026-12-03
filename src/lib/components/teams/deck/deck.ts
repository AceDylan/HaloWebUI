/**
 * 星核指挥舱 (the 协作台 command deck): pure functions behind its shared parts — the pipeline
 * strip (流程链), the crew (乘组) and the mission header's read-outs. No Svelte, no fetch; every
 * node and figure is read off the team's own data (the /work config, the plan, the live tasks,
 * the deploy pipeline), never made up. Unit-tested in deck.test.ts.
 */
import type { LiveTask, TeamDeployState, TeamPlan } from '$lib/apis/teams';
import { runnerFamily, runnerLabel, taskDepths, type RunnerFamily, type TaskState } from '../model';

// --- engines -------------------------------------------------------------------------------------

/** The engine family's short name, as a crew card and a pipeline node say it. */
export const ENGINE_NAME: Record<RunnerFamily, string> = {
	claude: 'Claude',
	codex: 'Codex',
	gemini: 'AGY',
	hermes: 'Hermes',
	other: ''
};

export const engineOf = (runner: string | null | undefined): RunnerFamily => runnerFamily(runner);

/** The runners of a step, each engine family once, in the order they come. */
export const uniqueEngines = (runners: (string | null | undefined)[]): string[] => {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const r of runners) {
		if (!r) continue;
		const fam = runnerFamily(r);
		const key = fam === 'other' ? r : fam;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(r);
	}
	return out;
};

// --- fields the backend is adding (strategy, a task's step, model effort, why it switched) -------
// One place reads them, so wiring the real names in later touches only this block. Every one is
// optional: missing means "not shown", never a placeholder.

type Loose = Record<string, unknown> | null | undefined;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const rec = (v: unknown): Loose => (v && typeof v === 'object' ? (v as Record<string, unknown>) : null);

/**
 * The team's strategy summary (策略摘要): the /work profile, how review findings get fixed and the
 * review before release — 「深度多模型 · 审修：原作者修 · 复审 1 轮 · 交付前独立审查（codex，最多 2 轮）」.
 * Read from the live snapshot's `strategy` (Hermes' strategy_brief), the team record's
 * `work_strategy` (HaloWebUI's work_strategy_brief) or the plan's frozen `strategy`; a plain string
 * or `{ summary }` is taken as it is. Empty for a team without one (自由协作). The flow line itself
 * is not repeated here: the pipeline strip draws it.
 */
export const strategySummary = (...sources: unknown[]): string => {
	for (const src of sources) {
		const r = rec(src);
		for (const key of ['strategy', 'work_strategy']) {
			const s = r?.[key];
			if (typeof s === 'string' && s.trim()) return s.trim();
			const o = rec(s);
			if (!o) continue;
			if (str(o.summary)) return str(o.summary);
			const review = str(rec(o.review)?.text);
			const audit = rec(o.audit);
			const auditText = audit && audit.enabled !== false ? str(audit.text) : '';
			const parts = [str(o.preset_label), review ? `审修：${review}` : '', auditText].filter(Boolean);
			if (parts.length) return parts.join(' · ');
		}
	}
	return '';
};

/**
 * Short names of the /work steps (环节) a task can be (the backend's step keys: work_strategy
 * ROLE_LABELS), for a pipeline node; the backend's own `step_label` is the full name.
 */
export const STEP_LABEL: Record<string, string> = {
	survey: '摸底',
	plan: '规划',
	plan_alt: '第二方案',
	dual_plan: '双方案',
	plan_merge: '方案合成',
	plan_review: '规划审阅',
	design: '设计稿',
	copy_review: '文案审稿',
	design_final: '设计定稿',
	ui_review: '设计稿互审',
	dev: '开发',
	backend: '后端开发',
	frontend: '前端开发',
	review: '审阅修复',
	fix: '修复',
	fix_frontend: '前端修复',
	codex_review: '独立审查',
	audit: '独立审查',
	audit_fix: '审查后修复',
	audit_fix_frontend: '审查后修前端',
	deploy: '发布',
	ship: '发布'
};

/**
 * The step (环节) a task is: `{ key, label, full }` from the snapshot's `task.step` /
 * `task.step_label`. null when the task does not say (自由协作, or a team planned before steps).
 */
export const taskStep = (task: unknown): { key: string; label: string; full: string } | null => {
	const t = rec(task);
	const key = str(t?.step);
	if (!key) return null;
	const full = str(t?.step_label) || STEP_LABEL[key] || key;
	return { key, label: STEP_LABEL[key] || full, full };
};

/** The reasoning effort a run is set to: the task's `settings.effort` (a /work step's own), else
 *  an `effort` on the object itself. */
export const effortOf = (x: unknown): string => str(rec(rec(x)?.settings)?.effort) || str(rec(x)?.effort);

/** Why the runner was switched: `switch_reason`, else the older fields that say so. */
export const switchReasonOf = (x: unknown): string => str(rec(x)?.switch_reason) || str(rec(x)?.runner_note);

/**
 * 「codex · gpt-5.5 (xhigh)」: who runs it, on what. A model label that already carries its effort
 * in brackets (the backend's 「模型 (强度)」) is not given a second one.
 */
export const runLine = (runner: string | null | undefined, model?: string | null, effort?: string | null) => {
	const who = runner ? runnerLabel(runner) : '';
	const m = (model ?? '').trim();
	const e = (effort ?? '').trim();
	const what = m ? (e && !/[(（]/.test(m) ? `${m} (${e})` : m) : e ? `强度 ${e}` : '';
	return [who, what].filter(Boolean).join(' · ');
};

// --- crew ------------------------------------------------------------------------------------

/** The one colour a crew member's state takes (its ring, its lamp). */
export type CrewTone = 'run' | 'user' | 'fail' | 'wait' | 'done' | 'stop' | 'idle';

export const crewTone = (status: string | null | undefined): CrewTone => {
	switch (status) {
		case 'running':
		case 'review':
		case 'coordinating':
			return 'run';
		case 'waiting_user':
		case 'triage':
			return 'user';
		case 'failed':
		case 'blocked':
			return 'fail';
		case 'queued':
		case 'waiting_deps':
		case 'quota_wait':
		case 'scheduled':
			return 'wait';
		case 'done':
			return 'done';
		case 'stopped':
		case 'paused':
		case 'archived':
			return 'stop';
		default:
			return 'idle';
	}
};

// --- the pipeline strip ----------------------------------------------------------------------

export type PipeState = 'done' | 'active' | 'waiting' | 'failed' | 'pending' | 'skipped' | 'stopped';

export type PipeNode = {
	key: string;
	label: string;
	/** one short line under the label (who, a detail) */
	sub?: string;
	/** the runners doing this step: the node shows their engine marks */
	engines?: string[];
	/** a node no runner does: what it is (发布, 你批准 …) */
	icon?: 'ship' | 'approve' | 'conclude' | 'check' | 'lead' | 'parallel';
	state: PipeState;
	/** parallel tasks in the step: done of total */
	meter?: { done: number; total: number };
	title?: string;
	taskIds?: string[];
};

/** The node the run is at: the one at work / waiting for you, else where it ended, else the last done. */
export const currentNode = (nodes: PipeNode[]): PipeNode | null => {
	if (!nodes.length) return null;
	const at =
		nodes.find((n) => n.state === 'waiting') ??
		nodes.find((n) => n.state === 'active') ??
		[...nodes].reverse().find((n) => n.state === 'failed' || n.state === 'stopped');
	if (at) return at;
	if (nodes.every((n) => n.state === 'done' || n.state === 'skipped'))
		return [...nodes].reverse().find((n) => n.state === 'done') ?? nodes[nodes.length - 1];
	// between two steps: the next one up
	return nodes.find((n) => n.state === 'pending') ?? nodes[0];
};

/** 1-based position of the current node ("03/06"); 0 before anything started. */
export const nodePosition = (nodes: PipeNode[]) => {
	const cur = currentNode(nodes);
	if (!cur || nodes.every((n) => n.state === 'pending')) return { index: 0, total: nodes.length };
	return { index: nodes.indexOf(cur) + 1, total: nodes.length };
};

/** The shape of one /work preset (`GET /hermes/work-config`, workProfileOf). */
export type WorkProfileLike = {
	plan_review: boolean;
	dual_plan: boolean;
	plan_approval: boolean;
	ui_review: boolean;
	split_dev: boolean;
	codex_review: boolean;
	steps: Record<'plan' | 'plan_review' | 'dev' | 'frontend' | 'review', { runner: string }>;
};

const FAMILY_KEY: Record<RunnerFamily, string> = {
	claude: 'claude',
	codex: 'codex',
	gemini: 'agy',
	hermes: 'hermes',
	other: ''
};

/**
 * The steps a /work preset runs, as `workflow.work_flow` in the plugin lays them out: planning
 * (one plan, plan + review, or two plans merged — with the user's sign-off when 拍板 is on), the
 * design review, development (one developer, or backend then frontend), review and fix, the
 * independent Codex review, then shipping. `prefs` are the runners picked per engine family on the
 * launch pad (they replace the family's runner, as the plugin does).
 */
export const workPipeline = (profile: WorkProfileLike, prefs: Record<string, string> = {}): PipeNode[] => {
	const who = (step: keyof WorkProfileLike['steps']) => {
		const runner = profile.steps?.[step]?.runner ?? '';
		return prefs[FAMILY_KEY[runnerFamily(runner)]] || runner;
	};
	const p = who('plan');
	const pr = who('plan_review');
	const out: PipeNode[] = [];
	const pend = (node: Omit<PipeNode, 'state'>): PipeNode => ({ ...node, state: 'pending' });
	if (profile.dual_plan) {
		out.push(
			pend({ key: 'survey', label: '摸底', engines: [pr] }),
			pend({ key: 'dual_plan', label: '双方案', engines: uniqueEngines([pr, p]) }),
			pend({ key: 'plan_review', label: profile.plan_approval ? '合成并拍板' : '对比合成', engines: [pr] })
		);
	} else if (profile.plan_review) {
		out.push(
			pend({ key: 'plan', label: '出规划', engines: [p] }),
			pend({ key: 'plan_review', label: profile.plan_approval ? '审阅并拍板' : '审阅规划', engines: [pr] })
		);
	} else {
		out.push(pend({ key: 'plan', label: profile.plan_approval ? '规划并拍板' : '出规划', engines: [p] }));
	}
	if (profile.ui_review) out.push(pend({ key: 'design', label: '设计稿互审', engines: uniqueEngines([pr, p]) }));
	if (profile.split_dev) {
		out.push(
			pend({ key: 'backend', label: '后端开发', engines: [who('dev')] }),
			pend({ key: 'frontend', label: '前端开发', engines: [who('frontend')] })
		);
	} else {
		out.push(pend({ key: 'dev', label: '开发', engines: [who('dev')] }));
	}
	out.push(pend({ key: 'review', label: '审阅修复', engines: [who('review')] }));
	if (profile.codex_review) out.push(pend({ key: 'codex_review', label: '独立审查', engines: ['codex'], sub: '最多 2 轮' }));
	out.push(pend({ key: 'ship', label: '发布', icon: 'ship', sub: '合并 · 推送 · 部署' }));
	return out;
};

/** 自由协作: the stages every team goes through (the lead plans, you approve, members work …). */
export const freePipeline = (opts: { autoStart?: boolean } = {}): PipeNode[] => [
	{ key: 'plan', label: '负责人拆计划', icon: 'lead', engines: ['hermes'], state: 'pending' },
	{
		key: 'approve',
		label: opts.autoStart ? '直接开始' : '你批准',
		icon: 'approve',
		state: opts.autoStart ? 'skipped' : 'pending'
	},
	{ key: 'run', label: '成员并行', icon: 'parallel', sub: '按任务选引擎', state: 'pending' },
	{ key: 'conclude', label: '整理结果', icon: 'conclude', engines: ['hermes'], state: 'pending' },
	{ key: 'check', label: '验收', icon: 'check', state: 'pending' }
];

// A task title often starts with who does it (「AGY 出规划」「Codex 写成块后端并交回执」): the node
// shows the engine already.
const RUNNER_PREFIX = /^(?:官方\s*Claude|Claude|Codex|AGY|Hermes|offiagy|officlaude|codex|agy)\s+/;
export const stepLabelOf = (title: string) => (title ?? '').replace(RUNNER_PREFIX, '').trim() || title;

const layerState = (states: (TaskState | undefined)[]): PipeState => {
	const subs = states.map((s) => s?.sub_status ?? 'pending');
	const statuses = states.map((s) => s?.status ?? 'pending');
	if (subs.some((s) => s === 'waiting_user' || s === 'triage') || statuses.includes('triage')) return 'waiting';
	if (subs.some((s) => s === 'failed' || s === 'blocked')) return 'failed';
	if (subs.some((s) => s === 'running' || s === 'review' || s === 'quota_wait')) return 'active';
	if (statuses.length && statuses.every((s) => s === 'done' || s === 'archived')) return 'done';
	if (subs.some((s) => s === 'stopped')) return 'stopped';
	return 'pending';
};

type PipeTask = Pick<LiveTask, 'id' | 'key' | 'title' | 'member' | 'parents'> & {
	seq?: number;
	executor?: string | null;
	step?: unknown;
	step_label?: unknown;
};

/**
 * A team's tasks as a chain: one node per dependency layer (the ids are the stage filter's,
 * `layer-<n>`), its engines the runners on those tasks, its state the tasks' own. Tasks that say
 * which step (环节) they are get its name. The deploy pipeline, once there, is the last node.
 */
export const layerPipeline = (
	tasks: PipeTask[],
	states: Map<string, TaskState>,
	deploy?: TeamDeployState | null,
	opts: { ship?: boolean } = {}
): PipeNode[] => {
	const depths = taskDepths(tasks.map((t) => ({ id: t.id, key: t.key, seq: t.seq, parents: t.parents })));
	const layers = new Map<number, PipeTask[]>();
	const sorted = [...tasks].sort(
		(a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.key.localeCompare(b.key, 'en', { numeric: true })
	);
	for (const t of sorted) {
		const d = depths.get(t.id) ?? 0;
		layers.set(d, [...(layers.get(d) ?? []), t]);
	}
	const out: PipeNode[] = [];
	for (const d of [...layers.keys()].sort((a, b) => a - b)) {
		const list = layers.get(d) ?? [];
		const st = list.map((t) => states.get(t.id));
		const done = st.filter((s) => s?.status === 'done' || s?.status === 'archived').length;
		const step = list.length === 1 ? taskStep(list[0]) : null;
		const label =
			list.length === 1
				? step?.label || stepLabelOf(list[0].title)
				: `${list.length} 项并行`;
		out.push({
			key: `layer-${d}`,
			label,
			sub: list.length === 1 ? list[0].member : list.map((t) => t.member).join(' · '),
			engines: uniqueEngines(list.map((t) => t.executor)),
			...(list.length > 1 ? { meter: { done, total: list.length }, icon: 'parallel' as const } : {}),
			state: layerState(st),
			title: list
				.map((t) => {
					const st = taskStep(t);
					return `#${t.key} ${st ? `【${st.full}】` : ''}${t.title}（${t.member}）`;
				})
				.join('\n'),
			taskIds: list.map((t) => t.id)
		});
	}
	if (deploy?.steps?.length) {
		out.push({
			key: 'deploy',
			label: '发布',
			icon: 'ship',
			sub: deployHeadline(deploy),
			state: DEPLOY_PIPE[deploy.status] ?? 'pending',
			title: deploy.steps.map((s) => `${s.label}：${DEPLOY_STEP_TEXT[s.status] ?? s.status}`).join('\n')
		});
	} else if (opts.ship) {
		out.push({ key: 'deploy', label: '发布', icon: 'ship', sub: '合并 · 推送 · 部署', state: 'pending' });
	}
	return out;
};

/** The lead's plan before it runs: its dependency layers, who runs each, then shipping if it ships. */
export const planPipeline = (
	plan: Pick<TeamPlan, 'tasks' | 'layers' | 'members' | 'project' | 'repo_change'>,
	runnerOf: (member: string) => string | null
): PipeNode[] => {
	const byKey = new Map(plan.tasks.map((t) => [t.key, t]));
	const layers = plan.layers?.length ? plan.layers : null;
	const tasks: PipeTask[] = plan.tasks.map((t, i) => ({
		id: t.key,
		key: t.key,
		seq: i,
		title: t.title,
		member: t.member,
		parents: layers ? [] : t.depends_on.filter((k) => byKey.has(k)),
		executor: runnerOf(t.member)
	}));
	let nodes: PipeNode[];
	if (layers) {
		// the plan's own layering: keep it
		const pseudo = new Map<string, TaskState>();
		nodes = layers
			.map((keys, d): PipeNode | null => {
				const list = keys.map((k) => tasks.find((t) => t.key === k)).filter(Boolean) as PipeTask[];
				if (!list.length) return null;
				return {
					key: `layer-${d}`,
					label: list.length === 1 ? stepLabelOf(list[0].title) : `${list.length} 项并行`,
					sub: list.length === 1 ? list[0].member : list.map((t) => t.member).join(' · '),
					engines: uniqueEngines(list.map((t) => t.executor)),
					...(list.length > 1 ? { icon: 'parallel' as const } : {}),
					state: layerState(list.map((t) => pseudo.get(t.id))),
					title: list.map((t) => `#${t.key} ${t.title}（${t.member}）`).join('\n'),
					taskIds: list.map((t) => t.key)
				};
			})
			.filter((n): n is PipeNode => !!n);
	} else {
		nodes = layerPipeline(tasks, new Map());
	}
	if (plan.project && plan.repo_change !== false)
		nodes.push({ key: 'deploy', label: '发布', icon: 'ship', sub: '合并 · 推送 · 部署', state: 'pending' });
	return nodes;
};

const DEPLOY_PIPE: Record<string, PipeState> = {
	running: 'active',
	succeeded: 'done',
	failed: 'failed',
	interrupted: 'stopped',
	skipped: 'skipped'
};
const DEPLOY_STEP_TEXT: Record<string, string> = {
	done: '完成',
	running: '进行中',
	failed: '失败',
	skipped: '跳过',
	pending: '未开始'
};

export const deployHeadline = (deploy: Pick<TeamDeployState, 'status'>) =>
	({
		running: '推送部署中',
		succeeded: '已上线',
		failed: '部署失败',
		interrupted: '已中断',
		skipped: '已跳过'
	})[deploy.status] ?? '';

/**
 * The deploy pipeline (审查 → 合并 → 推送 → CI → 部署 → 核实 → 清理) as the server reports it; one
 * that failed or was cut off is marked where (the steps after it wait).
 */
export const deployPipeline = (deploy: Pick<TeamDeployState, 'status' | 'steps'> | null | undefined): PipeNode[] => {
	const steps = deploy?.steps ?? [];
	const nodes: PipeNode[] = steps.map((s) => ({
		key: s.key,
		label: s.label,
		...(s.detail ? { sub: s.detail } : {}),
		state: ({ done: 'done', running: 'active', failed: 'failed', skipped: 'skipped', pending: 'pending' } as Record<string, PipeState>)[s.status] ?? 'pending'
	}));
	const how: PipeState | null = deploy?.status === 'failed' ? 'failed' : deploy?.status === 'interrupted' ? 'stopped' : null;
	if (!how || !nodes.length) return nodes;
	let at = -1;
	for (let i = nodes.length - 1; i >= 0; i--)
		if (nodes[i].state === 'failed' || nodes[i].state === 'stopped') {
			at = i;
			break;
		}
	if (at === -1) at = nodes.findIndex((n) => n.state !== 'done' && n.state !== 'skipped');
	if (at === -1) return nodes;
	return nodes.map((n, i) =>
		i < at ? n : i === at ? (n.state === 'failed' || n.state === 'stopped' ? n : { ...n, state: how }) : n.state === 'active' ? { ...n, state: 'pending' } : n
	);
};

/** One line on where a pipeline is: 「03/06 · 后端开发」, or the steps it went through. */
export const pipelineSummary = (nodes: PipeNode[]) => {
	const pos = nodePosition(nodes);
	const cur = currentNode(nodes);
	const pad = (n: number) => String(n).padStart(2, '0');
	return { pos: `${pad(pos.index)}/${pad(pos.total)}`, label: cur?.label ?? '', node: cur };
};
