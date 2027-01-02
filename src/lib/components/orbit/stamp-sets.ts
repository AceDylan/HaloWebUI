/**
 * 集邮册：跨驾驶员专题邮集（深夜值班、远洋长航、早班全勤、银边藏家）与一次性收藏赏金。
 * 纯函数与数据表（无 DOM），复用 `stamps.ts` 既有邮票 ID（`${who}${time}${size}`）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { add, earn, own } from './save';
import { EDGES } from './stamps';

export interface StampSet {
	id: string;
	key: string;
	name: string;
	note: string;
	need: number;
	coins: number;
	candy: number;
	shards: number;
	count: (book: ReadonlyMap<string, number>) => number;
}

const pilotsHaving = (book: ReadonlyMap<string, number>, match: (time: number, size: number) => boolean) =>
	[0, 1, 2].filter((who) => {
		for (const [id, n] of book.entries()) {
			if (n <= 0 || !/^[0-2][0-3][0-2]$/.test(id)) continue;
			if (Number(id[0]) === who && match(Number(id[1]), Number(id[2]))) return true;
		}
		return false;
	}).length;

export const STAMP_SETS: readonly StampSet[] = [
	{
		id: 'night',
		key: 'stset.night',
		name: '深夜值班集',
		note: '三位伙伴各自收齐至少 1 枚深夜邮票',
		need: 3,
		coins: 200,
		candy: 0,
		shards: 5,
		count: (book) => pilotsHaving(book, (time) => time === 3)
	},
	{
		id: 'deep',
		key: 'stset.deep',
		name: '远洋长航集',
		note: '三位伙伴各自收齐至少 1 枚 15 分钟以上远洋邮票',
		need: 3,
		coins: 250,
		candy: 1,
		shards: 0,
		count: (book) => pilotsHaving(book, (_time, size) => size === 2)
	},
	{
		id: 'dawn',
		key: 'stset.dawn',
		name: '早班全勤集',
		note: '三位伙伴各自收齐至少 1 枚清晨邮票',
		need: 3,
		coins: 200,
		candy: 0,
		shards: 5,
		count: (book) => pilotsHaving(book, (time) => time === 0)
	},
	{
		id: 'silver',
		key: 'stset.silver',
		name: '银边藏家集',
		note: `任意 3 款邮票攒到银边（≥${EDGES[1]} 枚）`,
		need: 3,
		coins: 400,
		candy: 2,
		shards: 0,
		count: (book) => [...book.values()].filter((n) => n >= EDGES[1]).length
	}
];

export interface StampSetState {
	set: StampSet;
	done: number;
	complete: boolean;
	claimed: boolean;
}

export function stampSetsOf(s: OrbitSave, book: ReadonlyMap<string, number>): StampSetState[] {
	return STAMP_SETS.map((set) => {
		const done = Math.min(set.need, set.count(book));
		return {
			set,
			done,
			complete: done >= set.need,
			claimed: s.own.includes(set.key)
		};
	});
}

/** To be called inside `change`. Awards thematic stamp set bonus once. */
export function claimStampSet(s: OrbitSave, set: StampSet, book: ReadonlyMap<string, number>): boolean {
	if (set.count(book) < set.need || s.own.includes(set.key)) return false;
	own(s, set.key);
	earn(s, set.coins);
	if (set.candy) add(s, 'candy.in', set.candy);
	if (set.shards) add(s, 'shard.in', set.shards);
	return true;
}
