/**
 * 额度决策: pure helpers behind the 「额度受限，等你决定」 card (QuotaDecision / QuotaCard). Which holds
 * are one decision, when the quota is back (Beijing time and what is left), what can be picked now,
 * and in which order the runners are offered. No Svelte, no fetch; unit-tested in quota.test.ts.
 */
import type {
	LiveTask,
	QuotaAction,
	QuotaDecisionResult,
	QuotaHold,
	QuotaRunner
} from '$lib/apis/teams';
import { runnerLabel } from './model';

export const RECHECK_CHOICES = [10, 30, 60, 180] as const;
export const recheckLabel = (minutes: number) =>
	minutes < 60 ? `每 ${minutes} 分钟` : `每 ${minutes / 60} 小时`;

const RELEASE = 'release';
export const isRelease = (hold: Pick<QuotaHold, 'task_id'>) =>
	hold.task_id === RELEASE || hold.task_id.startsWith(`${RELEASE}@`);

/** Holds that one decision can settle together: the same spent account, in the same state. */
export type HoldGroup = { key: string; state: QuotaHold['state']; holds: QuotaHold[] };

const STATE_ORDER: Record<QuotaHold['state'], number> = { ask: 0, paused: 1, waiting: 2 };

/** What asks for a choice first, then what stays paused, then what waits for its reset. */
export const groupHolds = (holds: QuotaHold[] | null | undefined): HoldGroup[] => {
	const groups = new Map<string, HoldGroup>();
	for (const hold of holds ?? []) {
		const key = `${hold.group}|${hold.state}`;
		const group = groups.get(key) ?? { key, state: hold.state, holds: [] };
		group.holds.push(hold);
		groups.set(key, group);
	}
	return [...groups.values()].sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
};

export const holdKey = (hold: QuotaHold) => `${hold.team_id ?? ''}:${hold.task_id}:${hold.id}`;

/** 「T3 · 后端接口开发」 / 「发布 · 交付前审查」 */
export const holdName = (hold: QuotaHold): string => {
	if (isRelease(hold)) return hold.title ? `发布 · ${hold.title}` : '发布';
	return [hold.key, hold.title].filter(Boolean).join(' · ') || hold.member || '任务';
};

const BEIJING_MS = 8 * 3600 * 1000;
const beijingParts = (ts: number) => {
	const d = new Date(ts * 1000 + BEIJING_MS);
	const two = (n: number) => String(n).padStart(2, '0');
	return {
		day: Math.floor((ts * 1000 + BEIJING_MS) / 86400000),
		clock: `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`,
		date: `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`
	};
};

/** 「23:30」 today, 「明天 02:10」, else 「12月28日 09:00」, in Beijing time wherever the browser is. */
export const beijing = (ts: number | null | undefined, now: number): string => {
	if (!ts) return '';
	const at = beijingParts(ts);
	const days = at.day - beijingParts(now).day;
	return days === 0 ? at.clock : days === 1 ? `明天 ${at.clock}` : `${at.date} ${at.clock}`;
};

/** 「1 小时 12 分钟」 until `ts`; under a minute counts seconds; '' once it passed. */
export const timeLeft = (ts: number | null | undefined, now: number): string => {
	const s = Math.ceil((ts ?? 0) - now);
	if (s <= 0) return '';
	if (s < 60) return `${s} 秒`;
	const minutes = Math.ceil(s / 60);
	const days = Math.floor(minutes / 1440);
	const hours = Math.floor((minutes % 1440) / 60);
	const rest = minutes % 60;
	if (days) return `${days} 天${hours ? ` ${hours} 小时` : ''}`;
	if (hours) return `${hours} 小时${rest ? ` ${rest} 分钟` : ''}`;
	return `${rest} 分钟`;
};

/** The latest reset of the holds (an account is back when its last window is), null = unknown. */
export const resetOf = (holds: QuotaHold[]): number | null => {
	const known = holds.map((h) => h.reset_at ?? 0).filter((n) => n > 0);
	return known.length === holds.length && known.length ? Math.max(...known) : null;
};

/** When the waiting holds are looked at next. */
export const nextCheckOf = (holds: QuotaHold[]): number | null => {
	const known = holds.map((h) => h.next_check ?? 0).filter((n) => n > 0);
	return known.length ? Math.min(...known) : null;
};

/** 「5 小时额度已耗尽」 */
export const causeOf = (hold: QuotaHold) => `${hold.window_label || '额度'}已耗尽`;

/** What is picked from: everything but what it already is. */
export const choicesFor = (state: QuotaHold['state']): QuotaAction[] =>
	(['wait', 'retry', 'switch', 'keep', 'terminate'] as QuotaAction[]).filter(
		(a) => !(state === 'waiting' && a === 'wait') && !(state === 'paused' && a === 'keep')
	);

export const viaLabel = (via: string | null | undefined) =>
	({ web: '网页', telegram: 'Telegram', qq: 'QQ', auto: '设置' })[via ?? ''] ?? '';

/** What it had done and what was still open, in one sentence each ('' = the runner left no list). */
export const progressText = (hold: QuotaHold): { done: string; open: string } => ({
	done: (hold.progress?.done ?? []).join('、'),
	open: (hold.progress?.open ?? []).join('、')
});

export type RunnerChoice = QuotaRunner & {
	/** its place among the step's configured backups (1 = first), 0 = not one */
	rank: number;
	/** the runner that ran out: only with another model */
	current: boolean;
	/** why it cannot be picked now ('' = it can) */
	why: string;
};

/**
 * The runners to hand over to: the configured backups first and in their order, then the others
 * that can work, then what cannot (still shown, with why). The runner that ran out comes last,
 * unless only one of its models is spent: then another model of it is a choice too.
 */
export const runnerChoices = (runners: QuotaRunner[], holds: QuotaHold[]): RunnerChoice[] => {
	const spent = new Set(holds.map((h) => h.runner));
	const modelOnly = holds.length > 0 && holds.every((h) => h.window === 'model');
	const release = holds.some(isRelease);
	const order: string[] = [];
	for (const h of holds) for (const n of h.backup ?? []) if (!order.includes(n)) order.push(n);
	const rows = runners
		.filter((r) => !(release && r.name === 'hermes'))
		.map((r): RunnerChoice => {
			const current = spent.has(r.name);
			const swapModel = current && modelOnly && !!r.takes_model;
			return {
				...r,
				current,
				rank: current ? 0 : order.indexOf(r.name) + 1,
				why: swapModel ? '' : current ? '就是额度用完的这个' : r.available ? '' : r.text || '现在不可用'
			};
		});
	const weight = (r: RunnerChoice) =>
		(r.why ? 1000 : 0) + (r.current ? 500 : 0) + (r.rank ? r.rank : 100);
	return rows
		.map((r, i) => ({ r, i }))
		.sort((a, b) => weight(a.r) - weight(b.r) || a.i - b.i)
		.map((x) => x.r);
};

/** The runner the picker starts on: the first backup that can work, else the first that can. */
export const firstChoice = (choices: RunnerChoice[]): string =>
	(choices.find((c) => !c.why && c.rank) ?? choices.find((c) => !c.why && !c.current))?.name ?? '';

/** The tasks that cannot start before the held ones are done: they wait too. */
export const waitingOn = (
	tasks: Pick<LiveTask, 'id' | 'parents' | 'status'>[],
	held: string[]
): string[] => {
	const stuck = new Set(held);
	let grew = true;
	while (grew) {
		grew = false;
		for (const t of tasks) {
			if (stuck.has(t.id) || ['done', 'archived'].includes(t.status)) continue;
			if (t.parents.some((p) => stuck.has(p))) {
				stuck.add(t.id);
				grew = true;
			}
		}
	}
	return tasks.filter((t) => stuck.has(t.id) && !held.includes(t.id)).map((t) => t.id);
};

/** The outcome of a decision, for the toast: what went through and what did not. */
export const outcomeOf = (
	results: QuotaDecisionResult['results'],
	failures: string[] = []
): { ok: boolean; text: string } => {
	const bad = results.filter((r) => !r.ok);
	const good = results.filter((r) => r.ok);
	const first = (list: string[]) => [...new Set(list.filter(Boolean))].slice(0, 3).join('；');
	if (!bad.length && !failures.length)
		return {
			ok: true,
			text: good.length > 1 ? `${good.length} 个任务都已处理` : (good[0]?.message ?? '已处理')
		};
	const why = first([...bad.map((r) => (r.key ? `${r.key}：${r.message}` : r.message)), ...failures]);
	return { ok: false, text: good.length ? `${good.length} 个已处理；没处理成：${why}` : why };
};

/** 「Codex」 for the card: the runner's label from Hermes, else ours. */
export const holdRunner = (hold: QuotaHold) => hold.runner_label || runnerLabel(hold.runner);
