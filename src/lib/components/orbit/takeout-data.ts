/**
 * 星际外卖 (Takeout): links real background runner flights, 星海垂钓 (larder), 星海餐厅 (dishes)
 * and 星际物流 (route bonus) into a lightweight bento-order loop.
 *
 * Purely client-side game logic persisted via existing orbit_state CRDT counters/own keys and
 * browser storage for active in-flight orders. Never modifies or delays any real task or cron job.
 */
import { writable } from 'svelte/store';
import type { OrbitSave } from '$lib/apis/hermes';
import { dishes, dishOf, knows, larderOf } from './diner-data';
import { FLIGHT_PLANETS, planetAt } from './flight-log';
import { crew, pilotOf } from './orbit';
import { mark, marked } from './perk';
import { dayKey, hash, seeded } from './rand';
import { add, addToday, buy, earn, num, own, today } from './save';
import { syncedRows } from './synced';

export type TakeoutRoute = 'safe' | 'risky';
export type TakeoutPrepMode = 'larder' | 'kitchen';

export interface TakeoutSpecialty {
	planetIdx: number;
	planet: string;
	name: string;
	icon: string;
	note: string;
	decoReward?: string;
}

export const TAKEOUT_SPECIALTIES: TakeoutSpecialty[] = [
	{ planetIdx: 0, planet: FLIGHT_PLANETS[0], name: '柑橘星糖罐', icon: 'dish-cocktail', note: '酸甜提神，熬夜写代码必备', decoReward: 'snack' },
	{ planetIdx: 1, planet: FLIGHT_PLANETS[1], name: '薄荷冰晶茶', icon: 'dish-milktea', note: '给发烫的散热风扇降降温' },
	{ planetIdx: 2, planet: FLIGHT_PLANETS[2], name: '云朵棉花卷', icon: 'dish-sundae', note: '轻飘飘的，零重力也不掉渣' },
	{ planetIdx: 3, planet: FLIGHT_PLANETS[3], name: '蓝莓星霜派', icon: 'dish-jelly', note: '一口下去全是星云香', decoReward: 'lamp' },
	{ planetIdx: 4, planet: FLIGHT_PLANETS[4], name: '琥珀炙烤串', icon: 'dish-sunfish', note: '炭火味隔着舱门都能闻到' },
	{ planetIdx: 5, planet: FLIGHT_PLANETS[5], name: '贝壳奶油焗', icon: 'dish-gratin', note: '带回一只会唱歌的空贝壳' },
	{ planetIdx: 6, planet: FLIGHT_PLANETS[6], name: '焦糖海盐饼', icon: 'dish-fries', note: '越嚼越香的远航口粮', decoReward: 'bench' },
	{ planetIdx: 7, planet: FLIGHT_PLANETS[7], name: '星尘雪糕筒', icon: 'dish-sundae', note: '冷链物流船才能完好送到' },
	{ planetIdx: 8, planet: FLIGHT_PLANETS[8], name: '琉璃彩虹卷', icon: 'dish-sushi', note: '切面像一道微型极光' },
	{ planetIdx: 9, planet: FLIGHT_PLANETS[9], name: '宇治抹茶冻', icon: 'dish-jelly', note: '大副 Claude 最常点的一款', decoReward: 'sakura' },
	{ planetIdx: 10, planet: FLIGHT_PLANETS[10], name: '晚霞海鲜饭', icon: 'dish-paella', note: '一整锅端上甲板分享' },
	{ planetIdx: 11, planet: FLIGHT_PLANETS[11], name: '铃兰星辰糕', icon: 'dish-hole', note: '稀有的星港限定点心', decoReward: 'balloon' }
];

/** Each pilot has preferred dishes that grant a taste bonus when included. */
const PILOT_FAVES: [string[], string[], string[]] = [
	['ramen', 'sashimi', 'sushi', 'paella'],
	['tempura', 'fries', 'squid', 'gratin'],
	['cocktail', 'milktea', 'jelly', 'sundae']
];

export interface TakeoutDishNeed {
	dishId: string;
	name: string;
	count: number;
	fish: string;
}

export interface TakeoutOrder {
	/** runId for a live task, or `daily:<day>:<who>` for a stand-in shift order */
	id: string;
	runId: string | null;
	who: number;
	pilotName: string;
	planetIdx: number;
	planet: string;
	rare: boolean;
	items: TakeoutDishNeed[];
	prepCoins: number;
	baseReward: number;
	specialty: TakeoutSpecialty;
}

export interface PackedTakeout {
	orderId: string;
	runId: string | null;
	who: number;
	planetIdx: number;
	route: TakeoutRoute;
	prepMode: TakeoutPrepMode;
	rare: boolean;
	baseReward: number;
	packedAt: number;
	settled?: boolean;
}

export interface TakeoutSettlement {
	coins: number;
	heart: number;
	shrimp: number;
	candy: number;
	specialty: TakeoutSpecialty;
	newSpecialty: boolean;
	bonusDeco: string | null;
	riskOutcome: 'safe' | 'boost' | 'bumpy';
	streak: number;
}

const STORAGE_KEY = 'halo.orbit.takeout.v1';
const MAX_STORED = 24;

const synced = syncedRows<PackedTakeout>('play.takeout', STORAGE_KEY, MAX_STORED, (row) => row.packedAt);
const readPackedMap = synced.read;

/** One more each time what is packed changes, so that Flight, Port and TakeoutBar stay right. */
export const takeoutRevision = writable(0);

function writePackedMap(map: Record<string, PackedTakeout>, into?: OrbitSave) {
	synced.write(map, into);
	takeoutRevision.update((n) => n + 1);
}

export function getPackedTakeout(orderId: string): PackedTakeout | null {
	return orderId ? (readPackedMap()[orderId] ?? null) : null;
}

export function listPackedTakeouts(): PackedTakeout[] {
	return Object.values(readPackedMap()).sort((a, b) => b.packedAt - a.packedAt);
}

/** Deterministic bento order for a live runner task or daily standby pilot. */
export function buildTakeoutOrder(
	save: OrbitSave,
	opts: { runId?: string | null; agent?: string; who?: number; day?: string }
): TakeoutOrder | null {
	const who = typeof opts.who === 'number' ? opts.who : pilotOf(opts.agent ?? '');
	if (who < 0 || who >= crew.length) return null;
	const day = opts.day ?? dayKey();
	const runId = opts.runId ? String(opts.runId) : null;
	const id = runId || `daily:${day}:${who}`;
	const rand = seeded(hash(`takeout.${id}`));
	const planetIdx = runId ? planetAt(runId, 1) : Math.floor(rand() * FLIGHT_PLANETS.length);
	const knownDishes = dishes.filter((d) => knows(save, d));
	const pool = knownDishes.length ? knownDishes : dishes.slice(0, 3);
	const faves = PILOT_FAVES[who] ?? [];
	const favored = pool.filter((d) => faves.includes(d.id));
	const first = (favored.length ? favored : pool)[Math.floor(rand() * (favored.length ? favored : pool).length)];
	const rest = pool.filter((d) => d.id !== first.id);
	const second = rest.length ? rest[Math.floor(rand() * rest.length)] : null;
	const rare = rand() < 0.25;

	const items: TakeoutDishNeed[] = [
		{ dishId: first.id, name: first.name, count: rare ? 2 : 1, fish: first.fish },
		...(second ? [{ dishId: second.id, name: second.name, count: 1, fish: second.fish }] : [])
	];

	const dishValue = items.reduce((sum, item) => sum + dishOf(item.dishId).price * item.count, 0);
	const prepCoins = Math.max(12, Math.round(dishValue * 0.45));
	const baseReward = Math.round((dishValue * 2.1 + 45) * (rare ? 1.45 : 1));

	return {
		id,
		runId,
		who,
		pilotName: crew[who].name,
		planetIdx,
		planet: FLIGHT_PLANETS[planetIdx],
		rare,
		items,
		prepCoins,
		baseReward,
		specialty: TAKEOUT_SPECIALTIES[planetIdx]
	};
}

/** Whether the player has at least one real fish in the larder usable as free fresh bento ingredients. */
export function larderFishFor(save: OrbitSave, order: TakeoutOrder): string | null {
	const larder = larderOf(save);
	if (!larder.length) return null;
	for (const item of order.items) {
		if (item.fish && larder.some((row) => row.s.id === item.fish && row.left > 0)) {
			return item.fish;
		}
	}
	return larder[0]?.s.id ?? null;
}

/** Number of unlocked specialties out of 12 planets. */
export function collectedSpecialties(save: OrbitSave): TakeoutSpecialty[] {
	return TAKEOUT_SPECIALTIES.filter((sp) => save.own.includes(`tk.sp.${sp.planetIdx}`));
}

/** Whether this order is already settled in the cross-device save. */
export const isTakeoutSettled = (save: OrbitSave, orderId: string): boolean => marked(save, 'tk', orderId);

/** Pack a bento order: either consumes 1 fish from larder (free) or pays a small kitchen prep cost. */
export function packTakeoutOrder(
	save: OrbitSave,
	order: TakeoutOrder,
	route: TakeoutRoute,
	prepMode: TakeoutPrepMode,
	mutate: (fn: (s: OrbitSave) => void) => void
): { ok: boolean; reason?: string; packed?: PackedTakeout } {
	if (isTakeoutSettled(save, order.id)) return { ok: false, reason: '这单已经结算过了' };
	const existing = getPackedTakeout(order.id);
	if (existing && !existing.settled) return { ok: true, packed: existing };

	if (prepMode === 'larder') {
		const fishId = larderFishFor(save, order);
		if (!fishId) return { ok: false, reason: '鱼篓里没有富余鲜鱼，可改用厨房现做或去钓鱼' };
		mutate((s) => {
			add(s, `eat.${fishId}`);
			add(s, 'tk.packed');
		});
	} else {
		const paid = buy(order.prepCoins, (s) => {
			add(s, 'tk.packed');
		});
		if (!paid) return { ok: false, reason: `星币不足（需要 ${order.prepCoins} 星币备菜）` };
	}

	const packed: PackedTakeout = {
		orderId: order.id,
		runId: order.runId,
		who: order.who,
		planetIdx: order.planetIdx,
		route,
		prepMode,
		rare: order.rare,
		baseReward: order.baseReward,
		packedAt: Date.now()
	};
	const map = readPackedMap();
	map[order.id] = packed;
	writePackedMap(map);
	return { ok: true, packed };
}

/**
 * Settle a packed takeout order inside `change((s) => ...)`.
 * Safe against double claims via `marked(s, 'tk', orderId)`.
 */
export function settleTakeoutInSave(
	s: OrbitSave,
	packed: PackedTakeout,
	opts: { hasCargoLines?: boolean } = {}
): TakeoutSettlement | null {
	if (marked(s, 'tk', packed.orderId)) return null;
	const rand = seeded(hash(`tk.settle.${packed.orderId}.${packed.route}`));
	const cargoBoost = opts.hasCargoLines ?? num(s, 'cargo.sent') > 0;
	const streakBefore = today(s, 'takeout');
	const streakMul = 1 + Math.min(3, streakBefore) * 0.1;

	let riskOutcome: TakeoutSettlement['riskOutcome'] = 'safe';
	let routeMul = 1;
	if (packed.route === 'risky') {
		const winChance = cargoBoost ? 0.78 : 0.62;
		if (rand() < winChance) {
			riskOutcome = 'boost';
			routeMul = 1.45;
		} else {
			riskOutcome = 'bumpy';
			routeMul = 0.75;
		}
	}

	const prepBonus = packed.prepMode === 'larder' ? 1.15 : 1;
	const coins = Math.max(25, Math.round(packed.baseReward * routeMul * prepBonus * streakMul));
	const heart = riskOutcome === 'boost' || packed.rare ? 2 : 1;
	const shrimp = riskOutcome === 'boost' || rand() < 0.45 ? 1 : 0;
	const candy = packed.rare && riskOutcome !== 'bumpy' ? 1 : 0;

	const specialty = TAKEOUT_SPECIALTIES[packed.planetIdx % TAKEOUT_SPECIALTIES.length];
	const spKey = `tk.sp.${specialty.planetIdx}`;
	const newSpecialty = !s.own.includes(spKey);
	let bonusDeco: string | null = null;

	mark(s, 'tk', packed.orderId);
	earn(s, coins);
	add(s, 'tk.done');
	addToday(s, 'takeout');
	add(s, `heart.${packed.who}`, heart);
	if (shrimp) add(s, 'shrimp.in', shrimp);
	if (candy) add(s, 'candy.in', candy);
	if (newSpecialty) {
		own(s, spKey);
		if (specialty.decoReward) {
			add(s, `deco.${specialty.decoReward}`);
			bonusDeco = specialty.decoReward;
		}
	}

	const map = readPackedMap();
	if (map[packed.orderId]) {
		map[packed.orderId] = { ...map[packed.orderId], settled: true };
		writePackedMap(map, s);
	}

	return {
		coins,
		heart,
		shrimp,
		candy,
		specialty,
		newSpecialty,
		bonusDeco,
		riskOutcome,
		streak: streakBefore + 1
	};
}

/**
 * Settle any packed takeout orders linked to a batch of crates (pier open, "全部收下", etc.).
 * Safe to call alongside takeCrates inside `change((s) => ...)`; double claims are prevented by
 * `marked(s, 'tk', orderId)`.
 */
export function settleTakeoutsForCrates(
	s: OrbitSave,
	crates: ReadonlyArray<{ id: string; run?: string; later?: string[] }>,
	opts: { hasCargoLines?: boolean } = {}
): TakeoutSettlement[] {
	const out: TakeoutSettlement[] = [];
	const seen = new Set<string>();
	for (const crate of crates) {
		const ids = [crate.id, crate.run, ...(crate.later ?? [])].filter((id): id is string => Boolean(id));
		for (const id of ids) {
			if (seen.has(id)) continue;
			seen.add(id);
			const packed = getPackedTakeout(id);
			if (!packed || packed.settled) continue;
			const settled = settleTakeoutInSave(s, packed, opts);
			if (settled) out.push(settled);
		}
	}
	return out;
}

/** Count active running background tasks whose bento order is not yet packed or settled. */
export function pendingTakeoutCount(
	save: OrbitSave,
	runs: readonly { run_id: string; agent: string }[]
): number {
	const map = readPackedMap();
	let count = 0;
	for (const run of runs) {
		if (pilotOf(run.agent) < 0) continue;
		if (isTakeoutSettled(save, run.run_id)) continue;
		if (!map[run.run_id]) count++;
	}
	return count;
}

export interface TakeoutMilestone {
	id: string;
	key: string;
	name: string;
	need: number;
	coins: number;
	candy: number;
	shards: number;
}

export const TAKEOUT_MILESTONES: readonly TakeoutMilestone[] = [
	{ id: 'm4', key: 'tk.m4', name: '星系尝鲜', need: 4, coins: 160, candy: 1, shards: 4 },
	{ id: 'm8', key: 'tk.m8', name: '银河食客', need: 8, coins: 340, candy: 2, shards: 10 },
	{ id: 'm12', key: 'tk.m12', name: '十二星美食家', need: 12, coins: 640, candy: 3, shards: 18 }
];

export function takeoutMilestonesOf(s: OrbitSave) {
	const count = collectedSpecialties(s).length;
	return TAKEOUT_MILESTONES.map((milestone) => ({
		milestone,
		count,
		done: count >= milestone.need,
		claimed: Array.isArray(s.own) && s.own.includes(milestone.key)
	}));
}

/** To be called inside `change`. Pays a takeout specialty collection milestone once. */
export function claimTakeoutMilestone(s: OrbitSave, milestone: TakeoutMilestone): boolean {
	if (collectedSpecialties(s).length < milestone.need) return false;
	if (Array.isArray(s.own) && s.own.includes(milestone.key)) return false;
	own(s, milestone.key);
	earn(s, milestone.coins);
	if (milestone.candy) add(s, 'candy.in', milestone.candy);
	if (milestone.shards) add(s, 'shard.in', milestone.shards);
	return true;
}

/** Transparent readout of today's consecutive takeout delivery multiplier (+0%..+30%). */
export function takeoutStreakBoostOf(s: OrbitSave): { deliveries: number; pct: number } {
	const deliveries = today(s, 'takeout');
	return { deliveries, pct: Math.min(3, deliveries) * 10 };
}
