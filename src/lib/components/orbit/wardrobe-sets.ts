/**
 * 装扮间主题穿搭套装、一键换装、随机穿搭与套装收藏赏金。
 * 纯函数与数据表（无 DOM），完全复用 `wear.ts` 既有装扮与美术资源。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { add, earn, own, prefer } from './save';
import { ownsWear, wearKey, wearOf, wears, type Wear } from './wear';

export interface WardrobeSet {
	id: string;
	key: string;
	name: string;
	note: string;
	items: [string, string, string, string];
	coins: number;
	candy: number;
}

export const WARDROBE_SETS: readonly WardrobeSet[] = [
	{
		id: 'cat',
		key: 'wset.cat',
		name: '猫猫特派组',
		note: '夜猫号 + 橘猫耳 + 铃铛橘猫 + 喵一声',
		items: ['ship-2', 'frame-1', 'pet-cat', 'sound-meow'],
		coins: 250,
		candy: 1
	},
	{
		id: 'dragon',
		key: 'wset.dragon',
		name: '星龙旗舰组',
		note: '银河列车 + 流星金环 + 抱星小黑龙 + 凯旋号角',
		items: ['ship-8', 'frame-0', 'pet-dragon', 'sound-win'],
		coins: 350,
		candy: 1
	},
	{
		id: 'sword',
		key: 'wset.sword',
		name: '水墨剑仙组',
		note: '青锋飞剑 + 剑与云 + 太空企鹅 + 风铃',
		items: ['ship-3', 'frame-4', 'pet-penguin', 'sound-bell'],
		coins: 280,
		candy: 1
	},
	{
		id: 'feast',
		key: 'wset.feast',
		name: '吃货巡航组',
		note: '火锅飞碟 + 好吃环 + 团子仓鼠 + 开箱',
		items: ['ship-10', 'frame-10', 'pet-hamster', 'sound-chest'],
		coins: 260,
		candy: 1
	},
	{
		id: 'sakura',
		key: 'wset.sakura',
		name: '樱夜画舫组',
		note: '樱灯画舫 + 莲心 + 胡萝卜白兔 + 八音盒',
		items: ['ship-11', 'frame-2', 'pet-rabbit', 'sound-box'],
		coins: 280,
		candy: 1
	}
];

export interface WardrobeSetProgress {
	set: WardrobeSet;
	owned: Wear[];
	missing: Wear[];
	complete: boolean;
	claimed: boolean;
}

export function wardrobeSetProgress(s: OrbitSave, set: WardrobeSet): WardrobeSetProgress {
	const resolved = set.items.map((id) => wearOf(id)).filter((w): w is Wear => Boolean(w));
	const owned = resolved.filter((w) => ownsWear(s, w));
	const missing = resolved.filter((w) => !ownsWear(s, w));
	return {
		set,
		owned,
		missing,
		complete: missing.length === 0 && resolved.length === set.items.length,
		claimed: s.own.includes(set.key)
	};
}

/** Equip every owned piece of a theme set for pilot `who`. Returns number of pieces applied. */
export function applyWardrobeSet(s: OrbitSave, set: WardrobeSet, who: number): number {
	let applied = 0;
	for (const id of set.items) {
		const w = wearOf(id);
		if (!w || !ownsWear(s, w)) continue;
		prefer(s, wearKey(w.kind, who), w.id);
		applied++;
	}
	return applied;
}

/** Claim collector bonus for a completed theme set once. */
export function claimWardrobeSet(s: OrbitSave, set: WardrobeSet): boolean {
	const prog = wardrobeSetProgress(s, set);
	if (!prog.complete || prog.claimed) return false;
	own(s, set.key);
	earn(s, set.coins);
	if (set.candy) add(s, 'candy.in', set.candy);
	return true;
}

/** Randomly dress pilot `who` from owned wears across ship, frame, pet and sound. */
export function randomOutfitFor(s: OrbitSave, who: number, rand: () => number = Math.random): number {
	let changed = 0;
	for (const kind of ['ship', 'frame', 'pet', 'sound'] as const) {
		const pool = wears.filter((w) => w.kind === kind && ownsWear(s, w));
		if (!pool.length) continue;
		const picked = pool[Math.floor(rand() * pool.length)];
		prefer(s, wearKey(kind, who), picked.id);
		changed++;
	}
	return changed;
}
