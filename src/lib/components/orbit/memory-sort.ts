/** 记忆盘点: what the assistant keeps about one, gone through a hand at a time, the longest untouched
 * first. Nobody but oneself can tell what is still true, so nothing here judges: it only asks. */
import type { OrbitSave } from '$lib/apis/hermes';
import { syncedRows } from './synced';
import { add, addToday, earn, num, today } from './save';

export interface MemoryLike {
	id: string;
	content: string;
	pinned?: boolean;
	updated_at?: number;
	created_at?: number;
}
export type MemoryVerdict = 'keep' | 'old' | 'pin';

export const HAND = 5;
/** Kept in step with MAX_PINNED_MEMORIES in backend/open_webui/models/memories.py. */
export const MAX_PINNED = 10;
const DAY = 86400_000;
/** not asked about again for so long after one said it is still true, or after it was written */
const STILL_DAYS = 90;
const YOUNG_DAYS = 14;

/** When one last said of it that it is still true. Kept with the save, so that a memory is not asked
 * about on every device. */
const { read, write } = syncedRows<{ at: number }>('play.memory', 'halo.orbit.memory.v1', 300, (row) => row.at);

const atOf = (one: MemoryLike) => (one.updated_at ?? one.created_at ?? 0) * 1000;

/** Those worth asking about, the longest untouched first. */
export function agedMemories<T extends MemoryLike>(list: readonly T[], seen: Record<string, { at: number }> = read(), now = Date.now()): T[] {
	const at = (one: T) => Math.max(atOf(one), seen[one.id]?.at ?? 0);
	return list
		.filter((one) => !one.pinned && one.content.trim() && now - atOf(one) > YOUNG_DAYS * DAY && now - (seen[one.id]?.at ?? 0) > STILL_DAYS * DAY)
		.sort((a, b) => at(a) - at(b) || (a.id < b.id ? -1 : 1));
}
/** in ms; 0: never */
export const stillAt = (id: string) => read()[id]?.at ?? 0;
/** It is still true (of a memory), still of use (of a bookmark). */
export function noteStill(ids: readonly string[], now = Date.now()) {
	if (!ids.length) return;
	write({ ...read(), ...Object.fromEntries(ids.map((id) => [id, { at: now }])) });
}

export const agoText = (one: MemoryLike, now = Date.now()) => {
	const days = Math.round((now - atOf(one)) / DAY);
	return !atOf(one) ? '' : days < 60 ? `${Math.max(1, days)} 天前记的` : days < 700 ? `${Math.round(days / 30)} 个月前记的` : `${Math.round(days / 365)} 年前记的`;
};

/** To be used inside `change`. */
export function countSorted(s: OrbitSave, kept: number, dropped: number, pinned: number) {
	add(s, 'mem.kept', kept + pinned);
	add(s, 'mem.old', dropped);
	addToday(s, 'mem.day', kept + dropped + pinned);
}

export const MEMORY_CLEAR_KEY = 'mem.clear';
export const MEMORY_CLEAR_COINS = 50;

export interface MemoryHealth {
	total: number;
	pinned: number;
	maxPinned: number;
	aged: number;
	freshPct: number;
	keptTotal: number;
	droppedTotal: number;
	status: 'clean' | 'dusty' | 'backlog';
	label: string;
}

export function memoryHealthOf(memories: readonly MemoryLike[], agedCount: number, s: OrbitSave): MemoryHealth {
	const total = memories.length;
	const pinned = memories.filter((m) => m.pinned).length;
	const aged = Math.max(0, Math.min(total, agedCount));
	const freshPct = total ? Math.round(((total - aged) / total) * 100) : 100;
	const status: MemoryHealth['status'] = aged === 0 ? 'clean' : aged <= HAND ? 'dusty' : 'backlog';
	const label = status === 'clean' ? '记忆清爽' : status === 'dusty' ? '轻微积灰' : '待大扫除';
	return {
		total,
		pinned,
		maxPinned: MAX_PINNED,
		aged,
		freshPct,
		keptTotal: num(s, 'mem.kept'),
		droppedTotal: num(s, 'mem.old'),
		status,
		label
	};
}

/** To be called inside `change`. Daily once bonus when all aged memories are cleared in a session. */
export function claimMemoryClearBonus(s: OrbitSave): number {
	if (today(s, MEMORY_CLEAR_KEY) > 0) return 0;
	addToday(s, MEMORY_CLEAR_KEY);
	earn(s, MEMORY_CLEAR_COINS);
	return MEMORY_CLEAR_COINS;
}
