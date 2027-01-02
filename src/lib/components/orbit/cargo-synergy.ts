/**
 * 星际物流：星区联运加成、全网绿灯健康度奖励、一键最优配电与每日星际贸易单。
 * 纯函数模块（无 DOM），兼容真实定时任务航线与星港自带航线。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import {
	energyOf,
	POWER_EACH,
	sectorOf,
	SECTORS,
	worthOf,
	type Route,
	type Sector
} from './cargo-data';
import { add, addToday, earn, today } from './save';

export const SECTOR_LINK_BONUS = 0.12;
export const ALL_GREEN_BONUS = 0.15;

export interface CargoNetwork {
	/** Sector indices (0..3) that have >=2 healthy active routes (+12% freight in that sector). */
	linkedSectors: number[];
	/** Active routes currently reporting a failure. */
	brokenCount: number;
	/** Distinct sectors with at least 1 healthy active route. */
	healthySectors: number;
	/** True when >=3 sectors are healthy and zero active routes are broken (+15% port-wide). */
	allGreen: boolean;
	bonusFor: (sectorIdx: number) => number;
}

export function cargoNetworkOf(routes: readonly Route[]): CargoNetwork {
	const healthyBySector = [0, 0, 0, 0];
	let brokenCount = 0;
	for (const r of routes) {
		if (!r.on) continue;
		if (r.late) {
			brokenCount++;
			continue;
		}
		const sec = sectorOf(r.slot);
		if (sec >= 0 && sec < SECTORS.length) healthyBySector[sec]++;
	}
	const linkedSectors = healthyBySector.flatMap((n, i) => (n >= 2 ? [i] : []));
	const healthySectors = healthyBySector.filter((n) => n > 0).length;
	const allGreen = brokenCount === 0 && healthySectors >= 3;
	return {
		linkedSectors,
		brokenCount,
		healthySectors,
		allGreen,
		bonusFor: (sectorIdx: number) =>
			(linkedSectors.includes(sectorIdx) ? SECTOR_LINK_BONUS : 0) + (allGreen ? ALL_GREEN_BONUS : 0)
	};
}

/**
 * Greedily assign port energy cells (up to POWER_EACH per active route) to maximize expected daily coins.
 * Each cell adds +20% of a route's zero-power daily worth, so marginal gain is constant per route.
 */
export function optimizePower(
	s: OrbitSave,
	routes: readonly Route[],
	sectors: Sector[],
	network?: CargoNetwork
): Record<string, number> {
	let left = energyOf(s);
	const out: Record<string, number> = {};
	if (left <= 0) return out;
	const ranked = routes
		.filter((r) => r.on)
		.map((r) => {
			const extra = network ? network.bonusFor(sectorOf(r.slot)) : 0;
			const basePerDay = (24 / r.hours) * worthOf(s, r, {}, sectors, extra);
			return { id: r.id, gain: basePerDay * 0.2 };
		})
		.sort((a, b) => b.gain - a.gain || a.id.localeCompare(b.id));
	for (const row of ranked) {
		if (left <= 0) break;
		const give = Math.min(POWER_EACH, left);
		if (give > 0) {
			out[row.id] = give;
			left -= give;
		}
	}
	return out;
}

// ---- 每日星际贸易单 ----
export interface CargoOrder {
	index: 0 | 1 | 2;
	key: string;
	title: string;
	note: string;
	done: boolean;
	claimed: boolean;
	coins: number;
	shards: number;
	shrimp: number;
}

export const cargoOrderMark = (idx: 0 | 1 | 2) => `cg.ord.${idx}`;

export function cargoOrdersOf(s: OrbitSave, network: CargoNetwork): CargoOrder[] {
	const shippedToday = today(s, 'cargo');
	const pipedToday = today(s, 'pipe');
	const netReady = network.allGreen || network.linkedSectors.length > 0;
	return [
		{
			index: 0,
			key: cargoOrderMark(0),
			title: '常规调度：今日收满 6 船货',
			note: `今日已收 ${shippedToday} / 6 船`,
			done: shippedToday >= 6,
			claimed: today(s, cargoOrderMark(0)) > 0,
			coins: 120,
			shards: 3,
			shrimp: 0
		},
		{
			index: 1,
			key: cargoOrderMark(1),
			title: '航道疏通：今天接通一次航线',
			note: pipedToday > 0 ? '今日航道已疏通' : '在「接通航线」过任意一关即可',
			done: pipedToday > 0,
			claimed: today(s, cargoOrderMark(1)) > 0,
			coins: 100,
			shards: 0,
			shrimp: 1
		},
		{
			index: 2,
			key: cargoOrderMark(2),
			title: '联运保供：保持星区联运或全网绿灯并收 1 船',
			note: netReady
				? shippedToday >= 1
					? '联运达标，随时交单'
					: '联运已亮灯，再去收 1 船货即可'
				: network.brokenCount > 0
					? `还有 ${network.brokenCount} 条故障航线待排查`
					: '需要同星区 ≥2 条正常航线或 ≥3 个星区绿灯',
			done: netReady && shippedToday >= 1,
			claimed: today(s, cargoOrderMark(2)) > 0,
			coins: 140,
			shards: 4,
			shrimp: 0
		}
	];
}

/** To be called inside `change`. Returns true when newly claimed. */
export function claimCargoOrder(s: OrbitSave, order: CargoOrder): boolean {
	if (!order.done || today(s, order.key) > 0) return false;
	addToday(s, order.key);
	earn(s, order.coins);
	if (order.shards) add(s, 'shard.in', order.shards);
	if (order.shrimp) add(s, 'shrimp.in', order.shrimp);
	return true;
}
