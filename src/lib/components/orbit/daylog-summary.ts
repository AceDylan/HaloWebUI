/**
 * 今日航线：已选任务汇总统计、一键筛亮规则与连续写日志统计。
 * 纯函数模块（无 DOM）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import type { DoneThing } from '$lib/utils/day-done';
import { dayKey } from './rand';

export type DayLogPickMode = 'all' | 'focus' | 'clear';

export interface DayLogSummary {
	count: number;
	minutes: number;
	byKind: Array<{ by: string; count: number }>;
}

export function summarizeDayLog(chosen: readonly DoneThing[]): DayLogSummary {
	let minutes = 0;
	const map = new Map<string, number>();
	for (const item of chosen) {
		minutes += Math.max(0, item.minutes || 0);
		const key = item.by || '其他';
		map.set(key, (map.get(key) ?? 0) + 1);
	}
	const byKind = [...map.entries()]
		.map(([by, count]) => ({ by, count }))
		.sort((a, b) => b.count - a.count || a.by.localeCompare(b.by));
	return { count: chosen.length, minutes, byKind };
}

/** Quick selection helper: all items, focus items (>=10m or top 3 longest), or clear. */
export function selectDayLogIds(things: readonly DoneThing[], mode: DayLogPickMode): Set<string> {
	if (mode === 'clear' || !things.length) return new Set();
	if (mode === 'all') return new Set(things.map((t) => t.id));
	const longOnes = things.filter((t) => (t.minutes ?? 0) >= 10);
	if (longOnes.length) return new Set(longOnes.map((t) => t.id));
	return new Set(
		[...things]
			.sort((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0) || b.at - a.at)
			.slice(0, Math.min(3, things.length))
			.map((t) => t.id)
	);
}

/** Consecutive days with a daylog draft sent (counting today or up to yesterday) and how many of the days the save still knows (14) had one. */
export function dayLogStreakOf(s: OrbitSave, now = new Date()): { streak: number; days: number } {
	const days = Object.values(s.day).filter((row) => (row?.daylog ?? 0) > 0).length;
	const todayDone = (s.day[dayKey(0, now)]?.daylog ?? 0) > 0;
	let streak = 0;
	for (let back = todayDone ? 0 : 1; back < 60; back++) {
		if ((s.day[dayKey(-back, now)]?.daylog ?? 0) > 0) streak++;
		else break;
	}
	return { streak, days };
}
