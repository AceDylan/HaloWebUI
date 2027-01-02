/** 星海潮汐: live work in HaloWebUI sends an additive tide to 星海垂钓 without replacing the base
 * 6-hour clock weather. Pure rules (no DOM), driven by stores already loaded in 星港. */
import type { OrbitCrew, OrbitSave, TodayCounts } from '$lib/apis/hermes';
import { species, zones, type Species, type Weather } from './fishing-data';
import { num } from './save';

export interface FishingTide {
	weather: Exclude<Weather, 'clear'>;
	name: string;
	reason: string;
	bonus: string;
}

export interface TideTarget {
	species: Species;
	caught: boolean;
	zoneName: string;
}

export interface TideRadar {
	/** Species boosted right now in the player's current zone (tide-exclusive first, else rare+). */
	here: TideTarget[];
	/** True when at least one tide-exclusive species swims in the current zone. */
	hasExclusiveHere: boolean;
	/** An unlocked other zone holding a tide-exclusive species (prefers uncaught) for 1-tap chase. */
	moveTo: TideTarget | null;
}

/** Surface actionable fish targets for an active real-work fishing tide. */
export function tideRadarOf(
	tide: FishingTide | null,
	currentZone: number,
	save: OrbitSave,
	openZones: readonly boolean[]
): TideRadar {
	if (!tide) return { here: [], hasExclusiveHere: false, moveTo: null };
	const toTarget = (s: Species): TideTarget => ({
		species: s,
		caught: num(save, `fish.${s.id}`) > 0,
		zoneName: zones[s.zone]?.name ?? ''
	});
	const sortTargets = (a: TideTarget, b: TideTarget) =>
		Number(a.caught) - Number(b.caught) || b.species.rarity - a.species.rarity;

	const exclusiveHere = species
		.filter((s) => s.zone === currentZone && s.weather === tide.weather)
		.map(toTarget)
		.sort(sortTargets);
	const rareHere = species
		.filter((s) => s.zone === currentZone && s.rarity >= 1)
		.map(toTarget)
		.sort(sortTargets)
		.slice(0, 2);

	let moveTo: TideTarget | null = null;
	if (!exclusiveHere.length) {
		const other = species
			.filter((s) => s.zone !== currentZone && s.weather === tide.weather && Boolean(openZones[s.zone]))
			.map(toTarget)
			.sort(sortTargets);
		moveTo = other[0] ?? null;
	}

	return {
		here: exclusiveHere.length ? exclusiveHere : rareHere,
		hasExclusiveHere: exclusiveHere.length > 0,
		moveTo
	};
}

export interface FishingTideInput {
	runningTasks?: number;
	runningWork?: number;
	today?: TodayCounts | null;
	crewBook?: OrbitCrew | null;
}

const GATEWAY_BUSY_TODAY = 30;

/**
 * Return ALL real-work bonus tides currently unlocked by HaloWebUI activity today.
 * Players who use multiple HaloWebUI features (tasks + image/answer/discuss + gateway)
 * unlock multiple tides and can switch between them to hunt different exclusive species.
 */
export function activeTidesOf(input: FishingTideInput): FishingTide[] {
	const runningTasks = Math.max(0, Math.floor(input.runningTasks ?? 0));
	const runningWork = Math.max(0, Math.floor(input.runningWork ?? 0));
	const today = input.today ?? {};
	const calls = input.crewBook?.calls ?? null;
	const out: FishingTide[] = [];

	// 1. Live or completed background runner tasks → 流星潮 (great while waiting on long runs!)
	const tasksToday = Math.max(0, Math.floor(today.task ?? 0));
	if (runningTasks > 0 || tasksToday > 0) {
		out.push({
			weather: 'meteor',
			name: '流星潮',
			reason: runningTasks > 0 ? `${runningTasks} 件后台任务航行中` : `今日已完成 ${tasksToday} 件后台任务`,
			bonus: '稀有以上鱼群 +35%，流星雨限定鱼也会靠岸'
		});
	}

	// 2. Creative / research work today (生图 / 改图 / 精答 / 讨论 / 实时工作进行中) → 极光潮
	const creativePieces: string[] = [];
	if ((today.draw ?? 0) + (today.redraw ?? 0) > 0) creativePieces.push('画过图');
	if ((today.ask ?? 0) > 0) creativePieces.push('用过精答');
	if ((today.discuss ?? 0) > 0) creativePieces.push('开过讨论');
	if (runningWork > 0 || creativePieces.length > 0) {
		out.push({
			weather: 'aurora',
			name: '极光潮',
			reason: runningWork > 0 ? '工作台任务进行中' : `今天${creativePieces.slice(0, 2).join('、')}`,
			bonus: '异色概率 ×1.8，极光限定鱼也会靠岸'
		});
	}

	// 3. Gateway activity or recent faults → 磁暴潮
	const faults = calls?.faults?.length ?? 0;
	const callsToday = Object.values(calls?.today ?? {}).reduce((sum, cell) => sum + (cell?.n ?? 0), 0);
	if (faults > 0 || callsToday >= GATEWAY_BUSY_TODAY) {
		out.push({
			weather: 'storm',
			name: '磁暴潮',
			reason: faults > 0 ? `网关近 7 天有 ${faults} 种故障波` : `今日网关已调用 ${callsToday} 次`,
			bonus: '咬钩速度加快，磁暴限定鱼也会靠岸'
		});
	}

	return out;
}

/**
 * Derive the primary bonus fishing tide from real HaloWebUI activity.
 * Returns null when nothing notable is running or happened today.
 */
export function fishingTideOf(input: FishingTideInput): FishingTide | null {
	return activeTidesOf(input)[0] ?? null;
}
