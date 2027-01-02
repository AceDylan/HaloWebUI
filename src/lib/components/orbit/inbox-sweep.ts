/**
 * 任务收件箱 · 舰桥清舱值班 (InboxSweep):
 * Read-only duty gauge inside `TaskInboxModal.svelte` (never on the home page). Tracks how many
 * attention/unread items remain in the loaded inbox and rewards hitting Inbox Zero once per day.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, SWEEP_COINS, takePerk } from './perk';
import { dayKey } from './rand';
import { add, num } from './save';

export interface InboxSweepCounts {
	attention: number;
	running: number;
	unread: number;
	ended: number;
	failed: number;
}

export interface InboxSweepState {
	pendingTotal: number;
	isZero: boolean;
	tone: 'clear' | 'active' | 'busy';
	headline: string;
	subline: string;
	progressPct: number;
}

export function analyzeInboxSweep(
	counts: InboxSweepCounts,
	initialPending: number
): InboxSweepState {
	const pendingTotal = Math.max(0, counts.attention) + Math.max(0, counts.unread);
	const baseline = Math.max(initialPending, pendingTotal);
	const cleared = Math.max(0, baseline - pendingTotal);
	const isZero = pendingTotal === 0;
	const progressPct = baseline === 0 ? 100 : Math.min(100, Math.round((cleared / baseline) * 100));

	if (isZero) {
		return {
			pendingTotal: 0,
			isZero: true,
			tone: 'clear',
			headline: '没有等你的事了',
			subline:
				counts.running > 0
					? `当前还有 ${counts.running} 艘船在航，清闲得正好`
					: `最近已收尾 ${counts.ended} 项任务，一切井井有条`,
			progressPct: 100
		};
	}

	const parts: string[] = [];
	if (counts.attention > 0) parts.push(`${counts.attention} 件等你拍板`);
	if (counts.unread > 0) parts.push(`${counts.unread} 条未读结果`);
	const tone: InboxSweepState['tone'] = counts.attention > 0 ? 'busy' : 'active';

	return {
		pendingTotal,
		isZero: false,
		tone,
		headline: `待清舱：${parts.join(' · ')}`,
		subline:
			cleared > 0
				? `本次打开已清掉 ${cleared} 项，清零即可领今日值班奖`
				: '把待处理项和未读结果清零，即可领今日值班清舱奖',
		progressPct
	};
}

/** the day's counter that says something waited in the inbox today */
export const SWEEP_SEEN = 'sweep.seen';
export const sweepMarkId = (now = Date.now()) => `sweep-${dayKey(0, new Date(now))}`;
export const sweepClaimedToday = (s: OrbitSave, now = Date.now()) =>
	marked(s, 'sweep', sweepMarkId(now));

/** Claim once-daily Inbox Zero duty reward (call inside `change`). */
export function claimSweepReward(
	s: OrbitSave,
	clearedCount: number,
	now = Date.now()
): number {
	const id = sweepMarkId(now);
	const fresh = !marked(s, 'sweep', id);
	const paid = takePerk(s, 'sweep', id, SWEEP_COINS);
	if (fresh) {
		add(s, 'sweep.days');
		if (clearedCount > 0) add(s, 'sweep.cleared', clearedCount);
	}
	return paid;
}

export function sweepStatsOf(s: OrbitSave) {
	return {
		days: num(s, 'sweep.days') || num(s, 'perk.sweep'),
		cleared: num(s, 'sweep.cleared')
	};
}
