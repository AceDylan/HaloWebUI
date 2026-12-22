/**
 * 星核指挥舱 (the 协作台 command deck): pure functions behind its shared parts — the pipeline
 * strip (流程链), the crew (乘组) and the mission header's read-outs. No Svelte, no fetch; every
 * node and figure is read off the team's own data (the /work config, the plan, the live tasks,
 * the deploy pipeline), never made up. Unit-tested in deck.test.ts.
 */
import type { LiveTask, TeamDeployState, TeamPlan } from '$lib/apis/teams';
import { quotaHeld, runnerFamily, runnerLabel, taskDepths, type RunnerFamily, type TaskState } from '../model';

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

// --- the /work strategy fields (docs/work-strategy.md §7) ----------------------------------------
// One place reads them, loosely: every one is optional, and missing means "not shown", never a
// placeholder. A team that is not a /work team (自由协作, older teams) has none of them.

type Loose = Record<string, unknown> | null | undefined;
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const rec = (v: unknown): Loose => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Who a /work step was set to (a strategy `roles` entry, Hermes' role brief). */
export type StrategyRole = {
	key: string;
	label: string;
	/** the runner it really starts on (named in the command, else the configured one) */
	runner: string;
	model: string;
	effort: string;
	/** the backups it walks when it cannot run (empty when it pauses) */
	fallback: string[];
	pause: boolean;
	seat: string;
};

/** A team's /work strategy, as much of it as the data has. */
export type WorkStrategy = {
	presetLabel: string;
	command: string;
	/** the one-line flow (「officlaude 出规划 → … → 提交推送部署清理」) */
	flow: string;
	/** how review findings get fixed (「原作者修 · 前后端分开修 · 复审 1 轮」) */
	review: { text: string; fixBy: string; separate: boolean; rounds: number } | null;
	/** the review before release, when it is on */
	audit: { text: string; rounds: number; runner: string; model: string; effort: string } | null;
	roles: StrategyRole[];
};

/** The order the steps come in a run. */
const RUN_ORDER = [
	'plan_merge',
	'plan',
	'plan_alt',
	'plan_review',
	'design',
	'copy_review',
	'design_final',
	'dev',
	'frontend',
	'merge',
	'review',
	'fix',
	'fix_frontend',
	'audit',
	'audit_fix',
	'audit_fix_frontend'
];

const roleOf = (key: string, v: unknown): StrategyRole | null => {
	const r = rec(v);
	if (!r) return null;
	const runner = str(r.executor) || str(r.locked) || str(r.runner);
	if (!runner) return null;
	// a runner the command named runs on its own defaults (work_strategy._executor_of)
	const named = !!str(r.locked) && str(r.locked) !== str(r.runner);
	return {
		key: str(r.key) || key,
		label: str(r.label) || STEP_LABEL[key] || key,
		runner,
		model: named ? '' : str(r.model),
		effort: named ? '' : str(r.effort),
		fallback: named ? [] : arr(r.fallback).map(str).filter(Boolean),
		pause: str(r.on_fail) === 'pause',
		seat: str(r.seat_label)
	};
};

/**
 * The team's /work strategy: the live snapshot's `team.strategy` (Hermes' strategy_brief), the
 * plan's frozen `strategy` or the team record's `work_strategy` (HaloWebUI's brief, no roles) —
 * pass the containers (`live.team`, `team.plan`, `team`), the first that has one wins and later
 * ones fill in what it lacks (the roles). null for a team without one.
 */
export const strategyOf = (...sources: unknown[]): WorkStrategy | null => {
	let out: WorkStrategy | null = null;
	for (const src of sources) {
		const r = rec(src);
		const o = rec(r?.strategy) ?? rec(r?.work_strategy);
		if (!o) continue;
		const review = rec(o.review);
		const audit = rec(o.audit);
		const reviewer = rec(audit?.reviewer);
		const roles = Object.entries(rec(o.roles) ?? {})
			.map(([k, v]) => roleOf(k, v))
			.filter((x): x is StrategyRole => !!x)
			.sort((a, b) => RUN_ORDER.indexOf(a.key) - RUN_ORDER.indexOf(b.key));
		const auditRole = roleOf('audit', reviewer);
		const found: WorkStrategy = {
			presetLabel: str(o.preset_label),
			command: str(o.command),
			flow: str(o.flow),
			review: review && str(review.text)
				? {
						text: str(review.text),
						fixBy: str(review.fix_by),
						separate: str(review.split_effective) === 'separate',
						rounds: num(review.rounds)
					}
				: null,
			audit:
				audit && audit.enabled && str(audit.text)
					? {
							text: str(audit.text),
							rounds: num(audit.rounds),
							// Hermes' brief has the reviewer's role, HaloWebUI's its name and model
							runner: auditRole?.runner || str(audit.reviewer),
							model: auditRole ? auditRole.model : str(audit.model),
							effort: auditRole?.effort ?? ''
						}
					: null,
			roles
		};
		// the reviewer only lists the findings when someone else fixes them (and reviews the fixes again)
		if (found.review && found.review.fixBy && found.review.fixBy !== 'reviewer')
			found.roles = found.roles.map((r) => (r.key === 'review' ? { ...r, label: found.review?.rounds ? '审阅 / 复审' : '审阅' } : r));
		if (!out) out = found;
		else if (!out.roles.length && found.roles.length) {
			// typed again: inside this loop TS narrows `out` too far to spread it
			const kept: WorkStrategy = out;
			out = { ...kept, roles: found.roles };
		}
		if (out.roles.length) break;
	}
	return out && (out.presetLabel || out.flow || out.review || out.audit || out.roles.length) ? out : null;
};

/**
 * The team's strategy summary (策略摘要): the /work profile, how review findings get fixed and the
 * review before release — 「深度多模型 · 审修：原作者修 · 复审 1 轮 · 交付前独立审查（Codex，最多 2 轮）」.
 * Read off the same containers as `strategyOf`; a plain string or `{ summary }` is taken as it is.
 * Empty for a team without one (自由协作). The flow line itself is not repeated here: the pipeline
 * strip draws it.
 */
export const strategySummary = (...sources: unknown[]): string => {
	for (const src of sources) {
		const r = rec(src);
		for (const key of ['strategy', 'work_strategy']) {
			const s = r?.[key];
			if (typeof s === 'string' && s.trim()) return s.trim();
			if (str(rec(s)?.summary)) return str(rec(s)?.summary);
		}
	}
	const s = strategyOf(...sources);
	if (!s) return '';
	return [s.presetLabel, s.review ? `审修：${s.review.text}` : '', s.audit?.text ?? ''].filter(Boolean).join(' · ');
};

/** The team record's profile (团队列表): 「深度多模型」, empty for a team that is not /work. */
export const strategyPreset = (team: unknown): string => str(rec(rec(team)?.work_strategy)?.preset_label);

// --- a step's runner, model and effort ------------------------------------------------------------

/** What a step runs on: who, on what model and effort; `planned` = what it is set to, not run yet. */
export type StepRun = { runner: string; model: string; effort: string; planned: boolean };

/**
 * What a task runs on. Once it has run: the run's own 「模型 (强度)」 (`task.model`, else
 * `current_run.runner_model`) or the arguments it ran with (`current_run.runner_args`). Before:
 * what its step is set to on its runner (`task.settings`, else the member's `runner_settings`),
 * marked planned. Only the runner when nothing says more (its own default).
 */
export const stepRunOf = (task: unknown, member?: unknown): StepRun | null => {
	const t = rec(task);
	const m = rec(member);
	const runner = str(t?.executor) || str(m?.runner) || str(m?.executor);
	if (!runner) return null;
	const run = rec(t?.current_run);
	const args = rec(run?.runner_args);
	const label = str(t?.model) || str(run?.runner_model);
	if (label) return { runner, model: label, effort: str(args?.effort), planned: false };
	if (str(args?.model) || str(args?.effort))
		return { runner, model: str(args?.model), effort: str(args?.effort), planned: false };
	const set = rec(t?.settings) ?? rec(rec(m?.runner_settings)?.[runner]);
	const model = str(set?.model) || (t ? '' : str(m?.model));
	const effort = str(set?.effort);
	return { runner, model, effort, planned: !!(model || effort) };
};

/** A /work step set to pause when its runner cannot work (`on_fail: "pause"`). */
export const pausesOnFail = (x: unknown): boolean => str(rec(x)?.on_fail) === 'pause';

/** The runners a paused step may be switched to (a member's `backup`). */
export const backupOf = (x: unknown): string[] => arr(rec(x)?.backup).map(str).filter(Boolean);

// --- runner switches -----------------------------------------------------------------------------

/** One move of a task to another runner; `to` null = it stopped, waiting for you to pick one. */
export type RunnerSwitch = { from: string; to: string | null; reason: string; phase: string; at: number };

export const switchesOf = (task: unknown): RunnerSwitch[] =>
	arr(rec(task)?.trail)
		.map((s) => rec(s))
		.filter((s): s is Record<string, unknown> => !!s && !!str(s.from))
		.map((s) => ({
			from: str(s.from),
			to: str(s.to) || null,
			reason: str(s.reason),
			phase: str(s.phase),
			at: num(s.at)
		}));

/** The latest switch that moved it (or stopped it). */
export const lastSwitch = (task: unknown): RunnerSwitch | null =>
	[...switchesOf(task)].reverse().find((s) => s.from !== s.to) ?? null;

const STUCK = new Set(['failed', 'blocked', 'waiting_user', 'triage']);

/**
 * The task stopped because no runner it may use can work (its last switch went nowhere) and waits
 * for you to pick one: needs you, not a failure. `state` is the replayed one, when there is one.
 */
export const needsRunner = (task: unknown, state?: { status?: string; sub_status?: string } | null): boolean => {
	const all = switchesOf(task);
	const last = all[all.length - 1];
	if (!last || last.to !== null) return false;
	const t = rec(task);
	const sub = state?.sub_status ?? str(t?.sub_status);
	const status = state?.status ?? str(t?.status);
	// paused on a spent quota: that has its own choices (QuotaDecision)
	if (quotaHeld(sub)) return false;
	return STUCK.has(sub) || status === 'blocked';
};

/** Why the runner was switched: `switch_reason`, the task's last switch, else a member's note. */
export const switchReasonOf = (x: unknown): string =>
	str(rec(x)?.switch_reason) || lastSwitch(x)?.reason || str(rec(x)?.runner_note);

/** 「codex → cchclaude」 */
export const switchLine = (s: Pick<RunnerSwitch, 'from' | 'to'>) =>
	`${runnerLabel(s.from)} → ${s.to ? runnerLabel(s.to) : '等你换'}`;

// --- the review before release (交付前独立审查) in the deploy pipeline --------------------------------

export type DeployAudit = {
	/** who reviews it (after any switch), on what */
	runner: string;
	model: string;
	effort: string;
	rounds: number;
	/** the round it is at (0 before it starts), from the step's detail */
	round: number;
	/** who is fixing the findings now */
	fixer: string;
	passed: boolean;
	/** 「codex 不可用（额度用完），改由 cchclaude 审查」 */
	switches: { what: string; text: string; at: number }[];
	detail: string;
	state: PipeState;
};

/**
 * The review before release of a deploy run: who reviews (`deploy.audit`, once it started; else the
 * strategy's), the rounds, the round it is at and who fixes now (read off its step's detail:
 * 「第 1/2 轮 Codex 审查中」「第 1 轮发现问题，正由 cchclaude 修复」「第 2 轮审查通过（Codex）」), and the
 * reviewers / fixers it switched to. null when the pipeline has no such step.
 */
export const deployAuditOf = (deploy: unknown, strategy?: WorkStrategy | null): DeployAudit | null => {
	const d = rec(deploy);
	const step = arr(d?.steps)
		.map((s) => rec(s))
		.find((s) => str(s?.key) === 'review');
	if (!step) return null;
	const a = rec(d?.audit);
	const settings = rec(a?.settings);
	const detail = str(step.detail);
	const label = str(step.label);
	const m = detail.match(/第\s*(\d+)\s*(?:\/\s*(\d+))?\s*轮/);
	const fixing = str(step.status) === 'running' ? detail.match(/正由\s*([\w.-]+)\s*修复/) : null;
	const rounds =
		num(a?.rounds) || num(Number(m?.[2])) || strategy?.audit?.rounds || num(Number(label.match(/最多\s*(\d+)\s*轮/)?.[1]));
	const runner = str(a?.reviewer) || strategy?.audit?.runner || (/codex/i.test(label) ? 'codex' : '');
	const status = str(step.status);
	const state: PipeState =
		({ done: 'done', running: 'active', failed: 'failed', skipped: 'skipped' } as Record<string, PipeState>)[status] ??
		(status === 'pending' && ['failed', 'interrupted'].includes(str(d?.status)) && !arr(d?.steps).some((s) => str(rec(s)?.status) !== 'pending')
			? 'stopped'
			: 'pending');
	return {
		runner,
		model: str(settings?.model) || (a ? '' : strategy?.audit?.model ?? ''),
		effort: str(settings?.effort) || (a ? '' : strategy?.audit?.effort ?? ''),
		rounds,
		round: num(Number(m?.[1])),
		fixer: fixing?.[1] ?? '',
		passed: status === 'done' && /通过/.test(detail),
		switches: arr(d?.audit_switches)
			.map((s) => rec(s))
			.filter((s): s is Record<string, unknown> => !!s && !!str(s.text))
			.map((s) => ({ what: str(s.what), text: str(s.text), at: num(s.at) })),
		detail,
		state
	};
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
	merge: '合并',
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
		case 'quota_ask':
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
		case 'quota_paused':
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
	/** a /work step set to pause (not switch) when its runner cannot work */
	pause?: boolean;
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
	if (
		subs.some((s) => s === 'waiting_user' || s === 'triage' || s === 'quota_ask' || s === 'quota_paused') ||
		statuses.includes('triage')
	)
		return 'waiting';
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
	model?: unknown;
	settings?: unknown;
	current_run?: unknown;
	result?: unknown;
	trail?: unknown;
	status?: unknown;
	sub_status?: unknown;
	on_fail?: unknown;
};

const FIX_STEPS = new Set(['fix', 'fix_frontend']);
const stepKeyOf = (t: unknown) => str(rec(t)?.step);

/**
 * A fix step that found nothing of its own to fix (the reviewer passed it, or every finding was the
 * other side's: its receipt says 「无需修复」) — a light skip, not a step done like the others.
 */
export const noFixNeeded = (task: unknown, state?: { status?: string } | null): boolean => {
	const t = rec(task);
	const key = str(t?.step);
	if (!FIX_STEPS.has(key) && !key.startsWith('audit_fix')) return false;
	const status = state?.status ?? str(t?.status);
	return (status === 'done' || status === 'archived') && /无需修复/.test(str(t?.result));
};

/**
 * The names of the layers of a /work review loop — 审阅 → 修复 → 复审, numbered when it
 * goes round more than once — and of a backend-only developer when the frontend is its own step.
 * null: the layer's own name stands.
 */
const loopLabels = (layers: unknown[][]): (string | null)[] => {
	const steps = layers.map((l) => new Set(l.map(stepKeyOf).filter(Boolean)));
	const isFix = (s: Set<string>) => s.size > 0 && [...s].every((k) => FIX_STEPS.has(k));
	const isReview = (s: Set<string>) => s.size === 1 && s.has('review');
	const fixAt = steps.findIndex(isFix);
	const fixes = steps.filter(isFix).length;
	const reReviews = fixAt < 0 ? 0 : steps.filter((s, i) => i > fixAt && isReview(s)).length;
	const split = steps.some((s) => s.has('frontend'));
	let fixN = 0;
	let reviewN = 0;
	return steps.map((s, i) => {
		if (isReview(s)) {
			if (fixAt < 0) return null; // the reviewer fixes it itself: 审阅修复
			if (i < fixAt) return '审阅';
			reviewN += 1;
			return reReviews > 1 ? `复审·${reviewN}` : '复审';
		}
		if (isFix(s)) {
			fixN += 1;
			// fixed apart, the layer's meter (0/2) and its two engines say so; the tooltip names each side
			const base = s.has('fix') ? '修复' : '前端修复';
			return fixes > 1 ? `${base}·${fixN}` : base;
		}
		if (s.size === 1 && s.has('dev') && split) return '后端开发';
		if (s.size === 2 && s.has('plan_review') && s.has('plan_alt')) return '双方案';
		return null;
	});
};

/** One task in a node's tooltip: its step, title and who; what it runs on; how it moved. */
const taskLine = (t: PipeTask, state?: TaskState) => {
	const step = taskStep(t);
	const run = stepRunOf(t);
	const line = run ? runLine(run.runner, run.model, run.effort) : '';
	const moved = lastSwitch(t);
	return [
		`#${t.key} ${step ? `【${step.full}】` : ''}${t.title}（${t.member}）`,
		line ? `  ${line}${run?.planned ? '（设定）' : ''}${pausesOnFail(t) ? ' · 不可用时暂停问你' : ''}` : '',
		moved ? `  ${switchLine(moved)}${moved.reason ? `：${moved.reason}` : ''}` : '',
		noFixNeeded(t, state) ? '  无需修复，直接结束' : ''
	]
		.filter(Boolean)
		.join('\n');
};

const layerNode = (d: number, list: PipeTask[], states: Map<string, TaskState>, label: string | null): PipeNode => {
	const st = list.map((t) => states.get(t.id));
	const done = st.filter((s) => s?.status === 'done' || s?.status === 'archived').length;
	const keys = new Set(list.map(stepKeyOf));
	const one = list.length === 1 ? taskStep(list[0]) : keys.size === 1 && !keys.has('') ? taskStep(list[0]) : null;
	const text =
		label ?? (list.length === 1 ? one?.label || stepLabelOf(list[0].title) : one ? one.label : `${list.length} 项并行`);
	const skipped = list.every((t, i) => noFixNeeded(t, st[i]));
	const needs = list.some((t, i) => needsRunner(t, st[i]));
	return {
		key: `layer-${d}`,
		label: text,
		sub: skipped
			? '无需修复'
			: needs
				? '等你换执行来源'
				: list.length === 1
					? list[0].member
					: list.map((t) => t.member).join(' · '),
		engines: uniqueEngines(list.map((t) => t.executor)),
		...(list.length > 1 ? { meter: { done, total: list.length }, icon: 'parallel' as const } : {}),
		...(list.some((t) => pausesOnFail(t)) ? { pause: true } : {}),
		state: needs ? 'waiting' : skipped ? 'skipped' : layerState(st),
		title: list.map((t, i) => taskLine(t, st[i])).join('\n'),
		taskIds: list.map((t) => t.id)
	};
};

/** The review before release as a node: who reviews, the round it is at, who fixes now. */
const auditNode = (
	a: Pick<DeployAudit, 'runner' | 'model' | 'effort' | 'rounds'> & Partial<DeployAudit>,
	running = true
): PipeNode => {
	let state: PipeState = a.state ?? 'pending';
	if (state === 'active' && !running) state = 'failed';
	const sub = a.fixer
		? `第 ${a.round} 轮 · ${a.fixer} 修复中`
		: a.passed && a.round
			? `第 ${a.round} 轮通过`
			: a.round && state !== 'pending'
				? `第 ${a.round}/${a.rounds || a.round} 轮`
				: a.rounds
					? `最多 ${a.rounds} 轮`
					: '';
	const who = runLine(a.runner, a.model, a.effort);
	return {
		key: 'audit',
		label: '独立审查',
		engines: uniqueEngines([a.runner, a.fixer]),
		...(sub ? { sub } : {}),
		state,
		title: [
			`交付前独立审查${who ? `：${who}` : ''}`,
			a.rounds ? `最多 ${a.rounds} 轮，不通过就修复后再审` : '',
			a.detail ?? '',
			...(a.switches ?? []).map((s) => s.text)
		]
			.filter(Boolean)
			.join('\n')
	};
};

/** The audit a team will run before release, before its deploy starts (its strategy's). */
export type PendingAudit = { runner: string; model?: string; effort?: string; rounds: number };

const shipNodes = (deploy: TeamDeployState | null | undefined, opts: PipeOpts): PipeNode[] => {
	const out: PipeNode[] = [];
	if (deploy?.steps?.length) {
		const review = deploy.steps.find((s) => s.key === 'review');
		if (review) out.push(auditNode(deployAuditOf(deploy, opts.strategy)!, deploy.status === 'running'));
		const rest = deploy.steps.filter((s) => s.key !== 'review');
		const open = !!review && !['done', 'skipped'].includes(review.status);
		out.push({
			key: 'deploy',
			label: '发布',
			icon: 'ship',
			sub: open ? (deploy.status === 'running' ? '等审查通过' : '合并 · 推送 · 部署') : deployHeadline(deploy),
			state: open ? 'pending' : DEPLOY_PIPE[deploy.status] ?? 'pending',
			title: rest.map((s) => `${s.label}：${DEPLOY_STEP_TEXT[s.status] ?? s.status}`).join('\n')
		});
	} else if (opts.ship) {
		const a = opts.audit ?? opts.strategy?.audit ?? null;
		if (a?.runner) out.push(auditNode({ ...a, model: a.model ?? '', effort: a.effort ?? '' }));
		out.push({ key: 'deploy', label: '发布', icon: 'ship', sub: '合并 · 推送 · 部署', state: 'pending' });
	}
	return out;
};

type PipeOpts = {
	ship?: boolean;
	/** the team's strategy: who reviews before release, before its deploy says */
	strategy?: WorkStrategy | null;
	audit?: PendingAudit | null;
};

/** Tasks in dependency layers (the stage filter's `layer-<n>`), in order. */
const layersOf = (tasks: PipeTask[]): PipeTask[][] => {
	const depths = taskDepths(tasks.map((t) => ({ id: t.id, key: t.key, seq: t.seq, parents: t.parents })));
	const layers = new Map<number, PipeTask[]>();
	const sorted = [...tasks].sort(
		(a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.key.localeCompare(b.key, 'en', { numeric: true })
	);
	for (const t of sorted) {
		const d = depths.get(t.id) ?? 0;
		layers.set(d, [...(layers.get(d) ?? []), t]);
	}
	return [...layers.keys()].sort((a, b) => a - b).map((d) => layers.get(d) ?? []);
};

/**
 * A team's tasks as a chain: one node per dependency layer (the ids are the stage filter's,
 * `layer-<n>`), its engines the runners on those tasks, its state the tasks' own. Tasks that say
 * which step (环节) they are get its name — a /work review loop reads 审阅 → 修复 → 复审, a fix that
 * found nothing to fix is a light skip, a step waiting for you to pick a runner waits. The review
 * before release and the deploy pipeline come last (the review once its deploy has it, or ahead of
 * it from the strategy).
 */
export const layerPipeline = (
	tasks: PipeTask[],
	states: Map<string, TaskState>,
	deploy?: TeamDeployState | null,
	opts: PipeOpts = {}
): PipeNode[] => {
	const layers = layersOf(tasks);
	const labels = loopLabels(layers);
	return [...layers.map((list, d) => layerNode(d, list, states, labels[d])), ...shipNodes(deploy, opts)];
};

/** The lead's plan before it runs: its dependency layers, who runs each, then shipping if it ships. */
export const planPipeline = (
	plan: Pick<TeamPlan, 'tasks' | 'layers' | 'members' | 'project' | 'repo_change'>,
	runnerOf: (member: string) => string | null
): PipeNode[] => {
	const byKey = new Map(plan.tasks.map((t) => [t.key, t]));
	const layers = plan.layers?.length ? plan.layers : null;
	const members = new Map((plan.members ?? []).map((m) => [m.name, m as unknown]));
	const tasks: PipeTask[] = plan.tasks.map((t, i) => {
		const runner = runnerOf(t.member);
		const settings = rec(rec(rec(members.get(t.member))?.runner_settings)?.[runner ?? '']);
		return {
			id: t.key,
			key: t.key,
			seq: i,
			title: t.title,
			member: t.member,
			parents: layers ? [] : t.depends_on.filter((k) => byKey.has(k)),
			executor: runner,
			step: (t as unknown as Record<string, unknown>).step,
			...(settings ? { settings } : {}),
			...(pausesOnFail(members.get(t.member)) ? { on_fail: 'pause' } : {})
		};
	});
	const grouped = layers
		? // the plan's own layering: keep it
			layers
				.map((keys) => keys.map((k) => tasks.find((t) => t.key === k)).filter((t): t is PipeTask => !!t))
				.filter((l) => l.length)
		: layersOf(tasks);
	const labels = loopLabels(grouped);
	const pseudo = new Map<string, TaskState>();
	const nodes = grouped.map((list, d) => layerNode(d, list, pseudo, labels[d]));
	if (plan.project && plan.repo_change !== false)
		nodes.push(...shipNodes(null, { ship: true, strategy: strategyOf(plan) }));
	return nodes;
};

/** One profile's resolution in a `GET /hermes/work-config` response (`preview[profile]`), loosely. */
export const workPreviewOf = (config: unknown, profile: string): Record<string, unknown> | null =>
	rec(rec(rec(config)?.preview)?.[profile || 'default']) ?? null;

/**
 * A /work profile as the server resolves it (`GET /hermes/work-config` → `preview[profile]`, the same
 * `build` that plans the team): its steps in dependency layers, who runs each on what, the review
 * before release, shipping. `prefs` are the runners picked per engine family on the launch pad: as
 * the plugin does, a named runner takes its family's steps over and runs on its own defaults. null
 * when the response has no preview (an older Hermes).
 */
export const previewPipeline = (preview: unknown, prefs: Record<string, string> = {}): PipeNode[] | null => {
	const p = rec(preview);
	const steps = arr(p?.steps).map((s) => rec(s)).filter((s): s is Record<string, unknown> => !!s);
	if (!steps.length) return null;
	const named = (runner: string) => prefs[FAMILY_KEY[runnerFamily(runner)]] || '';
	const tasks: PipeTask[] = [];
	const audit: Record<string, unknown>[] = [];
	steps.forEach((s, i) => {
		const key = str(s.task);
		if (!key) {
			audit.push(s);
			return;
		}
		const base = str(s.runner);
		const runner = named(base) || base;
		const own = runner === base;
		const settings = own ? { model: str(s.model), effort: str(s.effort) } : null;
		tasks.push({
			id: key,
			key,
			seq: i,
			title: str(s.title),
			member: str(s.member),
			parents: arr(s.depends_on).map(str).filter(Boolean),
			executor: runner,
			step: str(s.step),
			step_label: str(s.step_label),
			...(settings && (settings.model || settings.effort) ? { settings } : {}),
			// a named runner never falls back nor pauses to ask (work_strategy.member_spec)
			...(!named(base) && str(s.on_fail) === 'pause' ? { on_fail: 'pause' } : {})
		});
	});
	const layers = layersOf(tasks);
	const labels = loopLabels(layers);
	const nodes = layers.map((list, d) => {
		const node = layerNode(d, list, new Map(), labels[d]);
		// before it runs, the node says who and on what (the model it is set to)
		const run = list.length === 1 ? stepRunOf(list[0]) : null;
		const what = run ? runLine(null, run.model, run.effort) || runnerLabel(run.runner) : '';
		return what ? { ...node, sub: what } : node;
	});
	const reviewer = audit.find((s) => str(s.step) === 'audit');
	const a = rec(p?.audit);
	if (reviewer) {
		const base = str(reviewer.runner);
		const runner = named(base) || base;
		const own = runner === base;
		const fixers = audit
			.filter((s) => str(s.step) !== 'audit')
			.map((s) => `${str(s.title) || str(s.step_label)}：${str(s.runner) ? runnerLabel(named(str(s.runner)) || str(s.runner)) : 'Claude 家族自动挑'}`);
		const node = auditNode({
			runner,
			model: own ? str(reviewer.model) : '',
			effort: own ? str(reviewer.effort) : '',
			rounds: num(a?.rounds)
		});
		nodes.push({ ...node, title: [node.title, ...fixers].join('\n') });
	}
	nodes.push({ key: 'ship', label: '发布', icon: 'ship', sub: '合并 · 推送 · 部署', state: 'pending' });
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
export const deployPipeline = (
	deploy: Pick<TeamDeployState, 'status' | 'steps'> | null | undefined,
	strategy?: WorkStrategy | null
): PipeNode[] => {
	const steps = deploy?.steps ?? [];
	const audit = deployAuditOf(deploy, strategy);
	const nodes: PipeNode[] = steps.map((s) => {
		const state =
			({ done: 'done', running: 'active', failed: 'failed', skipped: 'skipped', pending: 'pending' } as Record<string, PipeState>)[s.status] ??
			'pending';
		// the review before release: who reviews (after a switch), the round, who fixes now
		if (s.key === 'review' && audit) {
			const node = auditNode({ ...audit, state }, true);
			return { ...node, key: s.key, title: [s.label, node.title].filter(Boolean).join('\n') };
		}
		return { key: s.key, label: s.label, ...(s.detail ? { sub: s.detail } : {}), state };
	});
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
