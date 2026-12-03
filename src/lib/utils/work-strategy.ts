// The /work strategy, version 2 (docs/work-strategy.md): the draft the 「/work 策略」 editor edits,
// what changed, where a seat is used, the defaults to restore and the payload a save sends.
// Hermes validates and resolves the strategy (work_strategy.py); this only shapes the draft.
import type {
	HermesWorkConfigResponse,
	WorkAuditPolicy,
	WorkFixBy,
	WorkPresetKey,
	WorkProfileConfig,
	WorkReviewPolicy,
	WorkRunnerOption,
	WorkRunnerSettings,
	WorkSeat,
	WorkStepKey,
	WorkStepRef,
	WorkStrategy,
	WorkStrategyFlags,
	WorkStrategyProfile,
	WorkSubstepKey
} from '$lib/apis/hermes';
import {
	WORK_PRESET_INFO,
	WORK_PRESET_KEYS,
	WORK_STEP_KEYS,
	workFlowSummary,
	type WorkFlowSummaryItem
} from './hermes-routing';

export const WORK_SUBSTEP_KEYS: readonly WorkSubstepKey[] = [
	'plan_alt',
	'plan_merge',
	'design',
	'copy_review',
	'design_final'
];

/** The profiles' names as Hermes writes them in its messages (seat usage, errors). */
export const PROFILE_LABELS: Record<WorkPresetKey, string> = {
	default: '默认工作流',
	deep: '深度多模型',
	fast: '快速精简'
};

/** The steps' names as Hermes writes them (runners.WORK_STEP_META). */
export const STRATEGY_STEP_LABELS: Record<WorkStepKey, string> = {
	plan: '规划 / 方案顾问',
	plan_review: '规划审阅 / 主控',
	dev: '后端 / 全栈开发',
	frontend: '前端开发',
	review: '审阅修复'
};

export type SubstepInfo = {
	key: WorkSubstepKey;
	label: string;
	inherits: WorkStepKey;
	when: keyof WorkStrategyFlags;
	hint: string;
};

/** The substeps (the GET's substeps_meta says the same; this is the fallback and the order). */
export const SUBSTEP_INFO: Record<WorkSubstepKey, SubstepInfo> = {
	plan_alt: {
		key: 'plan_alt',
		label: '第二方案',
		inherits: 'plan',
		when: 'dual_plan',
		hint: '双方案时独立写对比方案'
	},
	plan_merge: {
		key: 'plan_merge',
		label: '摸底与方案合成',
		inherits: 'plan_review',
		when: 'dual_plan',
		hint: '双方案时摸底现状、对比两份方案合成规划'
	},
	design: {
		key: 'design',
		label: '设计稿',
		inherits: 'plan_review',
		when: 'ui_review',
		hint: 'UI 互审时出交互、界面与文案设计稿'
	},
	copy_review: {
		key: 'copy_review',
		label: '交互文案审稿',
		inherits: 'plan',
		when: 'ui_review',
		hint: 'UI 互审时审设计稿的交互和文案'
	},
	design_final: {
		key: 'design_final',
		label: '设计定稿',
		inherits: 'plan_review',
		when: 'ui_review',
		hint: 'UI 互审时取舍审稿意见、定稿设计'
	}
};

/** The six switches of a profile, with a short line each. */
export const STRATEGY_FLAGS: { key: keyof WorkStrategyFlags; label: string; hint: string }[] = [
	{ key: 'plan_review', label: '规划后审阅', hint: '规划先给另一位审一遍再开工' },
	{ key: 'dual_plan', label: '双方案对照', hint: '两位规划各写一份，对比后合成' },
	{ key: 'plan_approval', label: '方案拍板', hint: '方案定稿后停下等你确认' },
	{ key: 'ui_review', label: 'UI 互审', hint: '开发前出设计稿，审交互和文案' },
	{ key: 'split_dev', label: '前后端分拆', hint: '后端、前端分给两位开发' },
	{ key: 'codex_review', label: '交付前独立审查', hint: '合并前再由独立审查者把关' }
];

const FLAG_KEYS = STRATEGY_FLAGS.map((flag) => flag.key);

export const SEAT_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
export const SEAT_LABEL_MAX = 20;
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._\-:/@+[\]]{0,127}$/;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** A value from the wire, read field by field (Hermes may send more or less than the types say). */
type Raw = Record<string, unknown> | null | undefined;
const obj = (v: unknown): Raw =>
	v && typeof v === 'object' ? (v as Record<string, unknown>) : null;

// ---- shape ----

/** A GET from a gateway with the strategy engine (an older one has no `strategy`). */
export const hasStrategy = (res: HermesWorkConfigResponse | null | undefined): boolean => {
	const s = res?.strategy as WorkStrategy | undefined;
	return Boolean(
		s &&
			typeof s === 'object' &&
			s.version === 2 &&
			Array.isArray(s.seats) &&
			s.steps &&
			s.presets?.deep &&
			s.presets?.fast
	);
};

const settingsOf = (value: unknown): WorkRunnerSettings => {
	const raw = obj(value);
	return {
		runner: String(raw?.runner ?? ''),
		fallback: Array.isArray(raw?.fallback) ? raw.fallback.map(String) : [],
		model: String(raw?.model ?? ''),
		effort: String(raw?.effort ?? ''),
		on_fail: raw?.on_fail === 'pause' ? 'pause' : 'fallback'
	};
};

/** A step ref as the editor keeps it: `{seat}` alone, a custom runner, or null (inherit). */
export const normRef = (value: unknown): WorkStepRef | null => {
	const raw = obj(value);
	if (!raw || raw.inherit) return null;
	if (raw.seat) return { seat: String(raw.seat) };
	if (!raw.runner) return null;
	return { seat: null, ...settingsOf(raw) };
};

const normReview = (value: unknown): WorkReviewPolicy => {
	const raw = obj(value);
	return {
		fix_by:
			raw?.fix_by === 'author' || raw?.fix_by === 'fixer' ? (raw.fix_by as WorkFixBy) : 'reviewer',
		split: raw?.split === 'separate' ? 'separate' : 'together',
		rounds: Number.isInteger(raw?.rounds) ? Number(raw?.rounds) : 1,
		fixer: normRef(raw?.fixer),
		fixer_frontend: normRef(raw?.fixer_frontend)
	};
};

const normAudit = (value: unknown): WorkAuditPolicy => {
	const raw = obj(value);
	return {
		reviewer: normRef(raw?.reviewer),
		rounds: Number.isInteger(raw?.rounds) ? Number(raw?.rounds) : 2,
		fixer: normRef(raw?.fixer),
		fixer_frontend: normRef(raw?.fixer_frontend),
		split: raw?.split === 'separate' ? 'separate' : 'together'
	};
};

const normProfile = (value: unknown): WorkStrategyProfile => {
	const raw = obj(value);
	const rawSteps = obj(raw?.steps);
	const rawSubsteps = obj(raw?.substeps);
	const steps = {} as Record<WorkStepKey, WorkStepRef>;
	for (const key of WORK_STEP_KEYS) {
		steps[key] = normRef(rawSteps?.[key]) ?? { seat: null, ...settingsOf({ runner: 'hermes' }) };
	}
	const substeps = {} as Record<WorkSubstepKey, WorkStepRef | null>;
	for (const key of WORK_SUBSTEP_KEYS) substeps[key] = normRef(rawSubsteps?.[key]);
	const flags = Object.fromEntries(
		FLAG_KEYS.map((key) => [key, Boolean(raw?.[key])])
	) as WorkStrategyFlags;
	return {
		...flags,
		steps,
		substeps,
		review: normReview(raw?.review),
		audit: normAudit(raw?.audit)
	};
};

/** The editable draft of a GET's strategy (refs trimmed, every field present). */
export const strategyDraftFrom = (raw: WorkStrategy): WorkStrategy => ({
	version: 2,
	seats: (raw.seats ?? []).map((seat) => ({
		id: String(seat.id),
		label: String(seat.label),
		...settingsOf(seat)
	})),
	...normProfile(raw),
	presets: {
		deep: normProfile(raw.presets?.deep),
		fast: normProfile(raw.presets?.fast)
	}
});

export const strategyProfile = (s: WorkStrategy, preset: WorkPresetKey): WorkStrategyProfile => {
	if (preset === 'deep' || preset === 'fast') return s.presets[preset];
	const flags = Object.fromEntries(FLAG_KEYS.map((key) => [key, s[key]])) as WorkStrategyFlags;
	return { ...flags, steps: s.steps, substeps: s.substeps, review: s.review, audit: s.audit };
};

export const withStrategyProfile = (
	s: WorkStrategy,
	preset: WorkPresetKey,
	profile: WorkStrategyProfile
): WorkStrategy =>
	preset === 'deep' || preset === 'fast'
		? { ...s, presets: { ...s.presets, [preset]: profile } }
		: { ...s, ...profile, version: 2, seats: s.seats, presets: s.presets };

/** What a save sends: the whole strategy, `version: 2`, seats by id, custom refs in full. */
export const strategyPayload = (s: WorkStrategy): WorkStrategy => {
	const out = clone(s);
	const strip = (ref: WorkStepRef | null) => {
		if (!ref) return null;
		if (ref.seat) return { seat: ref.seat };
		return settingsOf(ref) as WorkStepRef;
	};
	const fix = (p: WorkStrategyProfile) => {
		for (const key of WORK_STEP_KEYS) p.steps[key] = strip(p.steps[key]) as WorkStepRef;
		for (const key of WORK_SUBSTEP_KEYS) p.substeps[key] = strip(p.substeps[key]);
		p.review.fixer = strip(p.review.fixer);
		p.review.fixer_frontend = strip(p.review.fixer_frontend);
		p.audit.reviewer = strip(p.audit.reviewer);
		p.audit.fixer = strip(p.audit.fixer);
		p.audit.fixer_frontend = strip(p.audit.fixer_frontend);
	};
	fix(out);
	fix(out.presets.deep);
	fix(out.presets.fast);
	out.version = 2;
	return out;
};

// ---- refs ----

export type RefKind = 'seat' | 'custom' | 'inherit';
export const refKind = (ref: WorkStepRef | null | undefined): RefKind =>
	!ref ? 'inherit' : ref.seat ? 'seat' : 'custom';

export const seatOf = (s: { seats: WorkSeat[] }, id: string | null | undefined) =>
	id ? s.seats.find((seat) => seat.id === id) : undefined;

export type ResolvedRef = WorkRunnerSettings & { seat?: WorkSeat };

/** Who a ref runs: a seat's settings (and the seat), the custom settings, or null. */
export const resolveRef = (
	ref: WorkStepRef | null | undefined,
	seats: WorkSeat[]
): ResolvedRef | null => {
	if (!ref) return null;
	if (ref.seat) {
		const seat = seats.find((item) => item.id === ref.seat);
		return seat ? { ...settingsOf(seat), seat } : null;
	}
	return settingsOf(ref);
};

/** A substep's ref, or its main step's when it inherits. */
export const substepRef = (profile: WorkStrategyProfile, key: WorkSubstepKey) =>
	profile.substeps[key] ?? profile.steps[SUBSTEP_INFO[key].inherits];

export const customRef = (settings: WorkRunnerSettings): WorkStepRef => ({
	seat: null,
	...settingsOf(settings)
});

/** 「gpt-6.2-astra (xhigh)」, or 「强度 xhigh」 without a model: how Hermes (`runners.model_label`)
 *  and the 协作台 (`deck.runLine`) write a run's model and effort. */
export const modelEffortText = (model?: string | null, effort?: string | null) => {
	const m = (model ?? '').trim();
	const e = (effort ?? '').trim();
	return m ? (e ? `${m} (${e})` : m) : e ? `强度 ${e}` : '';
};

/** One line for a runner and its settings: 「codex · gpt-6.2-astra (xhigh) › officlaude · 暂停问我」. */
export const settingsText = (settings: WorkRunnerSettings | null | undefined) => {
	if (!settings?.runner) return '—';
	const what = modelEffortText(settings.model, settings.effort);
	const head = `${settings.runner}${what ? ` · ${what}` : ''}`;
	const chain = settings.fallback.length ? ` › ${settings.fallback.join(' › ')}` : '';
	return `${head}${chain}${settings.on_fail === 'pause' ? ' · 暂停问我' : ''}`;
};

export const refText = (ref: WorkStepRef | null | undefined, seats: WorkSeat[], empty = '继承') => {
	if (!ref) return empty;
	if (ref.seat) return `席位「${seatOf({ seats }, ref.seat)?.label ?? ref.seat}」`;
	return `自定义 ${settingsText(ref as WorkRunnerSettings)}`;
};

// ---- runners' capabilities (from the GET's runners[]; never by a runner's name) ----

export const capsOf = (runners: WorkRunnerOption[], name: string) =>
	runners.find((runner) => runner.name === name);

export const canSetModel = (caps: WorkRunnerOption | undefined) => Boolean(caps?.model?.per_run);
export const canSetEffort = (caps: WorkRunnerOption | undefined) => Boolean(caps?.effort?.per_run);
/** Can review before release (no capability info: let Hermes decide on save). */
export const canAudit = (caps: WorkRunnerOption | undefined) => caps?.audit?.can !== false;
/** Can fix in the release pipeline. */
export const canPipeline = (caps: WorkRunnerOption | undefined) => caps?.pipeline !== false;

/** A new runner for some settings: drop it from the chain, and model / effort it cannot take. */
export const withRunner = (
	settings: WorkRunnerSettings,
	runner: string,
	runners: WorkRunnerOption[]
): WorkRunnerSettings => {
	const caps = capsOf(runners, runner);
	const same = runner === settings.runner;
	const effortOk = canSetEffort(caps) && (caps?.effort?.choices ?? []).includes(settings.effort);
	return {
		...settings,
		runner,
		fallback: settings.fallback.filter((name) => name !== runner),
		model: same && canSetModel(caps) ? settings.model : '',
		effort: same && effortOk ? settings.effort : ''
	};
};

/** The family dot of a runner (its family from runners[]; the dots are the model families'). */
export const runnerFamily = (caps: WorkRunnerOption | undefined) => {
	const family = caps?.family ?? '';
	if (family === 'claude') return 'claude';
	if (family === 'codex') return 'gpt';
	if (family === 'agy') return 'gemini';
	return 'other';
};

export const RUNNER_STATE_LABELS: Record<string, string> = {
	ok: '可用',
	quota: '额度用尽',
	down: '不可用',
	unknown: '未检测'
};

/** 「 · 额度用尽」 after a runner's name in a list; nothing when it is fine. */
export const runnerStateText = (caps: WorkRunnerOption | undefined) => {
	const state = caps?.status?.state;
	return state && state !== 'ok' ? ` · ${RUNNER_STATE_LABELS[state] ?? state}` : '';
};

/** Why a runner cannot take a job, or '': review before release, or fix in the pipeline. */
export const unfitReason = (
	caps: WorkRunnerOption | undefined,
	need: '' | 'audit' | 'pipeline'
) => {
	if (need === 'audit' && !canAudit(caps)) return '不能做独立审查';
	if (need === 'pipeline' && !canPipeline(caps)) return '不能在发布流水线里修复';
	return '';
};

export const modelError = (model: string) =>
	!model || MODEL_RE.test(model) ? '' : '模型名只能用字母数字和 . _ - : / @ + [ ]，最长 128';

/** Why a ref cannot take a job (audit: review before release; pipeline: fix in it), or ''. */
export const refProblem = (
	ref: WorkStepRef | null | undefined,
	seats: WorkSeat[],
	runners: WorkRunnerOption[],
	need: '' | 'audit' | 'pipeline'
) => {
	const resolved = need ? resolveRef(ref, seats) : null;
	if (!resolved) return '';
	for (const name of [resolved.runner, ...resolved.fallback]) {
		const caps = capsOf(runners, name);
		if (need === 'audit' && !canAudit(caps)) return `${name} 不能做独立审查`;
		if (need === 'pipeline' && !canPipeline(caps)) return `${name} 不能在发布流水线里修复`;
	}
	return '';
};

// ---- seats ----

/** A fresh seat id (`seat-<n>`, the first free one). */
export const newSeatId = (seats: WorkSeat[]) => {
	let n = seats.length + 1;
	while (seats.some((seat) => seat.id === `seat-${n}`)) n += 1;
	return `seat-${n}`;
};

export const seatLabelError = (label: string, seats: WorkSeat[], selfId = '') => {
	const name = label.trim();
	if (!name) return '席位要有名称';
	if ([...name].length > SEAT_LABEL_MAX) return `名称最多 ${SEAT_LABEL_MAX} 个字`;
	if (seats.some((seat) => seat.id !== selfId && seat.label.trim() === name)) return '已有同名席位';
	return '';
};

/** A free name for a new seat: 「新席位」, 「新席位 2」… */
export const newSeatLabel = (seats: WorkSeat[], base = '新席位') => {
	if (!seats.some((seat) => seat.label === base)) return base;
	let n = 2;
	while (seats.some((seat) => seat.label === `${base} ${n}`)) n += 1;
	return `${base} ${n}`;
};

export const addSeat = (
	s: WorkStrategy,
	settings: WorkRunnerSettings,
	label = newSeatLabel(s.seats)
): { strategy: WorkStrategy; id: string } => {
	const id = newSeatId(s.seats);
	return {
		strategy: { ...s, seats: [...s.seats, { id, label, ...settingsOf(settings) }] },
		id
	};
};

export const updateSeat = (
	s: WorkStrategy,
	id: string,
	patch: Partial<WorkSeat>
): WorkStrategy => ({
	...s,
	seats: s.seats.map((seat) => (seat.id === id ? { ...seat, ...patch, id } : seat))
});

export type RefPlace = {
	preset: WorkPresetKey;
	/** 「默认工作流 · 后端 / 全栈开发」, as Hermes words it */
	where: string;
	jump: string;
	ref: WorkStepRef | null;
};

/** Every ref of a profile with where it sits on the page. */
export const profileRefs = (profile: WorkStrategyProfile, preset: WorkPresetKey): RefPlace[] => {
	const label = PROFILE_LABELS[preset];
	const out: RefPlace[] = WORK_STEP_KEYS.map((key) => ({
		preset,
		where: `${label} · ${STRATEGY_STEP_LABELS[key]}`,
		jump: key === 'review' ? 'work-review' : `work-step:${key}`,
		ref: profile.steps[key]
	}));
	for (const key of WORK_SUBSTEP_KEYS) {
		out.push({
			preset,
			where: `${label} · ${SUBSTEP_INFO[key].label}`,
			jump: `work-sub:${key}`,
			ref: profile.substeps[key]
		});
	}
	out.push(
		{
			preset,
			where: `${label} · 审修策略 · 修复者`,
			jump: 'work-review',
			ref: profile.review.fixer
		},
		{
			preset,
			where: `${label} · 审修策略 · 前端修复者`,
			jump: 'work-review',
			ref: profile.review.fixer_frontend
		},
		{
			preset,
			where: `${label} · 交付前独立审查 · 审查者`,
			jump: 'work-audit',
			ref: profile.audit.reviewer
		},
		{
			preset,
			where: `${label} · 交付前独立审查 · 修复者`,
			jump: 'work-audit',
			ref: profile.audit.fixer
		},
		{
			preset,
			where: `${label} · 交付前独立审查 · 前端修复者`,
			jump: 'work-audit',
			ref: profile.audit.fixer_frontend
		}
	);
	return out;
};

export const strategyRefs = (s: WorkStrategy) =>
	WORK_PRESET_KEYS.flatMap((preset) => profileRefs(strategyProfile(s, preset), preset));

/** Where each seat is used in a draft (the same places and words as the GET's seat_usage). */
export const seatUsage = (s: WorkStrategy): Record<string, RefPlace[]> => {
	const usage: Record<string, RefPlace[]> = Object.fromEntries(
		s.seats.map((seat) => [seat.id, []])
	);
	for (const place of strategyRefs(s)) {
		const id = place.ref?.seat;
		if (id && usage[id]) usage[id].push(place);
	}
	return usage;
};

/** Delete a seat no step uses; one still in use stays (the caller shows where). */
export const removeSeat = (s: WorkStrategy, id: string): WorkStrategy =>
	(seatUsage(s)[id] ?? []).length ? s : { ...s, seats: s.seats.filter((seat) => seat.id !== id) };

// ---- defaults ----

const withDefaultSeats = (s: WorkStrategy, defaults: WorkStrategy, refs: RefPlace[]) => {
	let seats = s.seats;
	for (const place of refs) {
		const id = place.ref?.seat;
		if (!id || seats.some((seat) => seat.id === id)) continue;
		const seat = defaults.seats.find((item) => item.id === id);
		if (!seat) continue;
		let label = seat.label;
		if (seats.some((item) => item.label === label))
			label = `${seat.label}（默认）`.slice(0, SEAT_LABEL_MAX);
		seats = [...seats, { ...clone(seat), label }];
	}
	return seats;
};

/** This profile back to the built-in one (seats it needs come back too); still a draft. */
export const restoreProfile = (
	s: WorkStrategy,
	defaults: WorkStrategy,
	preset: WorkPresetKey
): WorkStrategy => {
	const profile = clone(strategyProfile(strategyDraftFrom(defaults), preset));
	const seats = withDefaultSeats(s, defaults, profileRefs(profile, preset));
	return withStrategyProfile({ ...s, seats }, preset, profile);
};

export const restoreAll = (defaults: WorkStrategy): WorkStrategy => strategyDraftFrom(defaults);

// ---- changes ----

export type StrategyChangeItem = { preset?: WorkPresetKey; jump: string; line: string };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const onOff = (v: boolean) => (v ? '开启' : '关闭');
const FIX_BY_TEXT: Record<string, string> = {
	reviewer: '审阅者直接修',
	author: '原作者修',
	fixer: '指定修复者'
};
const SPLIT_TEXT: Record<string, string> = { together: '一起修', separate: '前后端分开修' };

const profileChanges = (
	before: WorkStrategyProfile,
	after: WorkStrategyProfile,
	beforeSeats: WorkSeat[],
	afterSeats: WorkSeat[],
	preset: WorkPresetKey
): StrategyChangeItem[] => {
	const prefix = `${WORK_PRESET_INFO[preset].laneTitle} · `;
	const items: StrategyChangeItem[] = [];
	const add = (jump: string, line: string) =>
		items.push({ preset, jump, line: `${prefix}${line}` });
	const ref = (
		label: string,
		jump: string,
		a: WorkStepRef | null,
		b: WorkStepRef | null,
		empty = '继承'
	) => {
		if (!same(a, b))
			add(jump, `${label}：${refText(a, beforeSeats, empty)} → ${refText(b, afterSeats, empty)}`);
	};
	for (const flag of STRATEGY_FLAGS) {
		if (before[flag.key] !== after[flag.key])
			add('work-flags', `${flag.label}：${onOff(before[flag.key])} → ${onOff(after[flag.key])}`);
	}
	for (const key of WORK_STEP_KEYS) {
		const jump = key === 'review' ? 'work-review' : `work-step:${key}`;
		ref(STRATEGY_STEP_LABELS[key], jump, before.steps[key], after.steps[key]);
	}
	for (const key of WORK_SUBSTEP_KEYS) {
		const parent = STRATEGY_STEP_LABELS[SUBSTEP_INFO[key].inherits];
		ref(
			SUBSTEP_INFO[key].label,
			`work-sub:${key}`,
			before.substeps[key],
			after.substeps[key],
			`继承${parent}`
		);
	}
	const r0 = before.review;
	const r1 = after.review;
	if (r0.fix_by !== r1.fix_by)
		add('work-review', `审出问题：${FIX_BY_TEXT[r0.fix_by]} → ${FIX_BY_TEXT[r1.fix_by]}`);
	if (r0.split !== r1.split)
		add('work-review', `审修：${SPLIT_TEXT[r0.split]} → ${SPLIT_TEXT[r1.split]}`);
	if (r0.rounds !== r1.rounds) add('work-review', `修完复审：${r0.rounds} 轮 → ${r1.rounds} 轮`);
	ref('修复者', 'work-review', r0.fixer, r1.fixer, '未选');
	ref('前端修复者', 'work-review', r0.fixer_frontend, r1.fixer_frontend, '同修复者');
	const a0 = before.audit;
	const a1 = after.audit;
	ref('独立审查者', 'work-audit', a0.reviewer, a1.reviewer, '默认');
	if (a0.rounds !== a1.rounds) add('work-audit', `独立审查轮数：${a0.rounds} → ${a1.rounds}`);
	ref('独立审查修复者', 'work-audit', a0.fixer, a1.fixer, '自动（Claude 家族）');
	ref('独立审查前端修复者', 'work-audit', a0.fixer_frontend, a1.fixer_frontend, '同修复者');
	if (a0.split !== a1.split)
		add('work-audit', `独立审查修复：${SPLIT_TEXT[a0.split]} → ${SPLIT_TEXT[a1.split]}`);
	return items;
};

/** Every change from the saved strategy to the draft, one line each with where to edit it. */
export const strategyChanges = (before: WorkStrategy, after: WorkStrategy) => {
	const items: StrategyChangeItem[] = [];
	for (const seat of after.seats) {
		const old = before.seats.find((item) => item.id === seat.id);
		const jump = `work-seat:${seat.id}`;
		if (!old) {
			items.push({ jump, line: `新增席位「${seat.label}」：${settingsText(seat)}` });
			continue;
		}
		if (old.label !== seat.label)
			items.push({ jump, line: `席位改名：${old.label} → ${seat.label}` });
		if (!same(settingsOf(old), settingsOf(seat)))
			items.push({
				jump,
				line: `席位「${seat.label}」：${settingsText(old)} → ${settingsText(seat)}`
			});
	}
	for (const seat of before.seats) {
		if (!after.seats.some((item) => item.id === seat.id))
			items.push({ jump: 'work-seats', line: `删除席位「${seat.label}」` });
	}
	for (const preset of WORK_PRESET_KEYS) {
		items.push(
			...profileChanges(
				strategyProfile(before, preset),
				strategyProfile(after, preset),
				before.seats,
				after.seats,
				preset
			)
		);
	}
	return { changed: items.length > 0, lines: items.map((item) => item.line), items };
};

// ---- errors ----

/** Where a Hermes error (「深度多模型 · 交付前独立审查 · 审查者：…」, 「席位「规划席」：…」) points. */
export const locateStrategyError = (
	message: string,
	seats: WorkSeat[],
	/** seats just edited: when two share the name in the message, the edited one is meant */
	prefer: Set<string> = new Set()
): { preset?: WorkPresetKey; jump?: string } => {
	const text = String(message ?? '');
	const seat = /^席位「([^」]+)」/.exec(text);
	if (seat) {
		const named = seats.filter((item) => item.label === seat[1]);
		const found = named.find((item) => prefer.has(item.id)) ?? named[0];
		return { jump: found ? `work-seat:${found.id}` : 'work-seats' };
	}
	const preset = WORK_PRESET_KEYS.find((key) => text.startsWith(PROFILE_LABELS[key]));
	if (!preset) return {};
	const head = text.slice(PROFILE_LABELS[preset].length).split('：')[0];
	if (head.includes('审修策略')) return { preset, jump: 'work-review' };
	if (head.includes('交付前独立审查')) return { preset, jump: 'work-audit' };
	const sub = WORK_SUBSTEP_KEYS.find((key) => head.includes(SUBSTEP_INFO[key].label));
	if (sub) return { preset, jump: `work-sub:${sub}` };
	const step = WORK_STEP_KEYS.find((key) => head.includes(STRATEGY_STEP_LABELS[key]));
	if (step) return { preset, jump: step === 'review' ? 'work-review' : `work-step:${step}` };
	return { preset };
};

/** Where a preview step is edited. */
export const previewStepJump = (step: string) => {
	if ((WORK_SUBSTEP_KEYS as readonly string[]).includes(step)) return `work-sub:${step}`;
	if (step === 'review' || step === 'fix' || step === 'fix_frontend') return 'work-review';
	if (step.startsWith('audit')) return 'work-audit';
	if ((WORK_STEP_KEYS as readonly string[]).includes(step)) return `work-step:${step}`;
	return 'work-flags';
};

// ---- the route map's lanes ----

/** A profile's flow for the route map, its runners resolved through the seats (so an unsaved
 * seat edit shows on every lane that uses it). */
export const strategyFlowSummary = (
	s: WorkStrategy,
	preset: WorkPresetKey
): WorkFlowSummaryItem[] => {
	const profile = strategyProfile(s, preset);
	const resolved = (ref: WorkStepRef | null) => resolveRef(ref, s.seats);
	const steps = {} as WorkProfileConfig['steps'];
	for (const key of WORK_STEP_KEYS) {
		const r = resolved(profile.steps[key]);
		steps[key] = { runner: r?.runner || '—', fallback: r?.fallback ?? [] };
	}
	const flags = Object.fromEntries(
		FLAG_KEYS.map((key) => [key, profile[key]])
	) as WorkStrategyFlags;
	const items = workFlowSummary({ ...flags, steps }, preset).filter(
		(item) => item.key !== 'codex_review'
	);
	const review = profile.review;
	if (review.fix_by !== 'reviewer') {
		const reviewItem = items.find((item) => item.key === 'review');
		if (reviewItem) reviewItem.title = '审阅';
		const separate = review.split === 'separate' && profile.split_dev;
		let runner: string;
		if (review.fix_by === 'author') {
			runner = separate ? `${steps.dev.runner} + ${steps.frontend.runner}` : steps.dev.runner;
		} else {
			const back = resolved(review.fixer)?.runner || '—';
			const front = resolved(review.fixer_frontend)?.runner || back;
			runner = separate && front !== back ? `${back} + ${front}` : back;
		}
		items.push({
			key: 'fix',
			title: review.fix_by === 'author' ? '原作者修' : '修复',
			runner,
			fallback: []
		});
	}
	if (profile.codex_review) {
		const auditor = resolved(profile.audit.reviewer);
		items.push({
			key: 'audit',
			title: `独立审查×${profile.audit.rounds}`,
			runner: auditor?.runner || '—',
			fallback: auditor?.fallback ?? []
		});
	}
	return items;
};
