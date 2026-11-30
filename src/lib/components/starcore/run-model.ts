// 星核执行舱 (starcore): one vocabulary for a run's steps, whichever mode ran it (精答 / 讨论 /
// 协作 / 生图 / 视频 / 自动分流) and wherever it is shown (its page or its card in a chat). Pure
// functions only: every figure here is read off the run's own fields, never estimated.

export type RunStepState = 'done' | 'active' | 'pending' | 'failed' | 'stopped' | 'skipped';

export type RunStep = {
	key: string;
	label: string;
	state: RunStepState;
	note?: string;
	/**
	 * A real count inside the step (讨论: rounds spoken of 3, 协作: tasks done of 7); never a guess.
	 * `current`: the unit at work now, 1-based (讨论 round 2 while it is being spoken).
	 */
	meter?: { done: number; total: number; current?: number };
};

/** How the run reads as a whole: what colour the stage and its lamp take. */
export type RunTone = 'moving' | 'waiting' | 'attention' | 'paused' | 'arriving' | 'done' | 'ended';

export type RunKind = 'answer' | 'discuss' | 'team' | 'image' | 'video' | 'auto';

/**
 * One read-out of a console (阶段 / 当前动作 / 用时 / 来源 …). Only given when it has a real value;
 * `attrs` go on the cell, `valueAttrs` on the value (hooks such as data-mode-dispatch-clock).
 */
export type TelemetryItem = {
	key: string;
	label: string;
	value: string;
	/** the long line (当前动作): takes the rest of the band, its own row when narrow */
	wide?: boolean;
	/** a figure: monospace, tabular */
	num?: boolean;
	/** being worked on (a light passes over it, fine pointer only) */
	live?: boolean;
	/** colour of the value; `lamp` puts the status lamp before the label */
	tone?: RunTone | 'hue';
	lamp?: RunTone;
	title?: string;
	attrs?: Record<string, string | boolean | undefined>;
	valueAttrs?: Record<string, string | boolean | undefined>;
};

/** The HUD code of each mode (the eyebrow of its console). */
export const KIND_CODE: Record<RunKind, string> = {
	answer: 'ANSWER',
	discuss: 'DISCUSS',
	team: 'TEAM',
	image: 'IMAGE',
	video: 'VIDEO',
	auto: 'AUTO'
};

export const STEP_STATE_LABEL: Record<RunStepState, string> = {
	done: '已完成',
	active: '进行中',
	pending: '未开始',
	failed: '出错',
	stopped: '已停止',
	skipped: '已跳过'
};

/** A record's short id for the eyebrow: "#f515e9". */
export const shortId = (id: string | null | undefined) => {
	const clean = (id ?? '').replace(/[^0-9a-z]/gi, '');
	return clean ? `#${clean.slice(0, 6).toLowerCase()}` : '';
};

const ended = (s: RunStep) => s.state === 'failed' || s.state === 'stopped';
const lastEnded = (steps: RunStep[]) => {
	for (let i = steps.length - 1; i >= 0; i--) if (ended(steps[i])) return i;
	return -1;
};

/**
 * A run that ended before it finished, marked where it ended: the (last) step that says so already
 * — failed / stopped — or else the first step it had not finished. Nothing after that step ran, so
 * those wait; a step that itself recorded how it ended keeps it, and steps before it keep what they
 * were (done, or skipped because not needed).
 */
export const settleSteps = (steps: RunStep[], how: 'failed' | 'stopped' | null): RunStep[] => {
	if (!how || !steps.length) return steps;
	let at = lastEnded(steps);
	if (at === -1) at = steps.findIndex((s) => s.state !== 'done' && s.state !== 'skipped');
	if (at === -1) return steps;
	return steps.map((step, i) => {
		if (i < at) return step;
		if (i === at) return ended(step) ? step : { ...step, state: how };
		return step.state === 'active' || step.state === 'skipped' ? { ...step, state: 'pending' } : step;
	});
};

/**
 * The step the run is at: the one at work, else where it ended (the last failed / stopped one),
 * else — all of them through — the last one done; null before there are any.
 */
export const currentStep = (steps: RunStep[]): RunStep | null => {
	if (!steps.length) return null;
	const at = lastEnded(steps);
	return (
		steps.find((s) => s.state === 'active') ??
		(at >= 0 ? steps[at] : undefined) ??
		(steps.every((s) => s.state === 'done' || s.state === 'skipped')
			? [...steps].reverse().find((s) => s.state === 'done') ?? steps[steps.length - 1]
			: steps.find((s) => s.state === 'pending') ?? steps[0])
	);
};

/** Where the current step sits, 1-based ("03/05"); 0 when none has started yet. */
export const stepPosition = (steps: RunStep[]): { index: number; total: number } => {
	const total = steps.length;
	const current = currentStep(steps);
	if (!current) return { index: 0, total };
	if (current.state === 'pending' && !steps.some((s) => s.state !== 'pending')) return { index: 0, total };
	return { index: steps.indexOf(current) + 1, total };
};

/** All the steps it went through (none at work, none failed or stopped). */
export const allThrough = (steps: RunStep[]) =>
	steps.length > 0 && steps.every((s) => s.state === 'done' || s.state === 'skipped');

/** "03/05" */
export const pad2 = (n: number) => String(Math.max(0, Math.floor(n))).padStart(2, '0');

/**
 * 「发回对话」: the result of a run sent from a chat going back into it. Done once it is there,
 * at work once the result is written (and drawn), waiting before that.
 */
export const reportStep = (opts: { delivered: boolean; ready: boolean }): RunStep => ({
	key: 'report',
	label: '发回对话',
	state: opts.delivered ? 'done' : opts.ready ? 'active' : 'pending'
});

// --- worked time --------------------------------------------------------------------------------

/** A part of a run that started (and maybe ended): epoch milliseconds, as the backend stores them. */
export type Span = { from?: number | null; to?: number | null };

/**
 * While the run works, a pause between two recorded parts shorter than this is the run moving
 * from one part to the next (the clock keeps going); a longer one is the run having stopped and
 * been picked up again later, and does not count.
 */
export const BRIDGE_MS = 90_000;

/**
 * How long a run actually worked, in seconds: the union of its parts' spans. A run picked up again
 * hours later (重试 / 继续 / 再讨论一轮) keeps its first start, so "end − start" would count the
 * hours it sat stopped; the parts' own spans do not. While it works, an open part runs to `nowMs`.
 * `fallback` (the run's own start and end) is used when no part carries times (older records).
 * null when nothing can be told.
 */
export const workedSeconds = (
	spans: Span[],
	opts: { live: boolean; nowMs: number; fallback?: Span | null }
): number | null => {
	const ranges: [number, number][] = [];
	for (const span of spans) {
		const from = Number(span?.from) || 0;
		if (!from) continue;
		let to = Number(span?.to) || 0;
		if (!to) {
			// a part never closed: still going (live), or cut off with no end recorded (skip it)
			if (!opts.live) continue;
			to = opts.nowMs;
		}
		if (to < from) continue;
		ranges.push([from, to]);
	}
	if (!ranges.length) {
		const from = Number(opts.fallback?.from) || 0;
		const to = Number(opts.fallback?.to) || (opts.live ? opts.nowMs : 0);
		return from && to && to >= from ? (to - from) / 1000 : null;
	}
	ranges.sort((a, b) => a[0] - b[0]);
	let total = 0;
	let [start, end] = ranges[0];
	for (const [from, to] of ranges.slice(1)) {
		if (from <= end) end = Math.max(end, to);
		else {
			total += end - start;
			[start, end] = [from, to];
		}
	}
	if (opts.live && opts.nowMs > end && opts.nowMs - end < BRIDGE_MS) end = opts.nowMs;
	total += end - start;
	return total / 1000;
};
