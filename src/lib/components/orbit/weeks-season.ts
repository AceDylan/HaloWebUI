/**
 * 每周颁奖：跨周赛季荣誉总榜、一键全领待领周奖与跨周里程碑奖励。
 * 纯函数模块（无 DOM）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { add, earn, own } from './save';
import { takeWeek, weekCoins, WEEKS_FROM, weeksWaiting, type Week } from './weeks';

export interface SeasonSummary {
	activeWeeks: number;
	totalTasks: number;
	totalHours: number;
	totalRecords: number;
	activeStreak: number;
	crowns: [number, number, number];
	byPilot: [number, number, number];
}

export function seasonSummaryOf(weeks: readonly Week[]): SeasonSummary {
	const active = weeks.filter((w) => w.total > 0);
	const crowns: [number, number, number] = [0, 0, 0];
	const byPilot: [number, number, number] = [0, 0, 0];
	let totalTasks = 0;
	let totalHoursTenths = 0;
	let totalRecords = 0;

	for (const w of active) {
		totalTasks += w.total;
		totalHoursTenths += Math.round(w.hours * 10);
		totalRecords += w.records.length;
		for (let i = 0; i < 3; i++) byPilot[i] += w.by[i] ?? 0;
		const champ = w.order[0];
		if (champ >= 0 && champ < 3 && (w.by[champ] ?? 0) > 0) crowns[champ] += 1;
	}

	let activeStreak = 0;
	for (let i = weeks.length - 1; i >= 0; i--) {
		if (weeks[i].total > 0) activeStreak++;
		else break;
	}

	return {
		activeWeeks: active.length,
		totalTasks,
		totalHours: Math.round(totalHoursTenths) / 10,
		totalRecords,
		activeStreak,
		crowns,
		byPilot
	};
}

/** What the milestones count: from the first week with a prize on, not the whole log of before. */
export const seasonOfPrizes = (weeks: readonly Week[]) => seasonSummaryOf(weeks.filter((w) => w.key >= WEEKS_FROM));

export interface SeasonMilestone {
	id: string;
	key: string;
	name: string;
	desc: string;
	kind: 'weeks' | 'records';
	need: number;
	coins: number;
	candy: number;
	shards: number;
}

export const SEASON_MILESTONES: readonly SeasonMilestone[] = [
	{ id: 'w4', key: 'wks.w4', name: '满月航季', desc: '累计 4 周有任务结算', kind: 'weeks', need: 4, coins: 240, candy: 1, shards: 6 },
	{ id: 'w8', key: 'wks.w8', name: '双月常青', desc: '累计 8 周有任务结算', kind: 'weeks', need: 8, coins: 420, candy: 2, shards: 10 },
	{ id: 'w12', key: 'wks.w12', name: '季度殿堂', desc: '累计 12 周有任务结算', kind: 'weeks', need: 12, coins: 680, candy: 3, shards: 15 },
	{ id: 'r3', key: 'wks.r3', name: '破壁先锋', desc: '累计打破 3 次周纪录', kind: 'records', need: 3, coins: 280, candy: 1, shards: 8 },
	{ id: 'r8', key: 'wks.r8', name: '纪录粉碎机', desc: '累计打破 8 次周纪录', kind: 'records', need: 8, coins: 520, candy: 2, shards: 12 }
];

export interface SeasonMilestoneProgress {
	milestone: SeasonMilestone;
	have: number;
	done: boolean;
	claimed: boolean;
}

export function seasonMilestonesOf(s: OrbitSave, summary: SeasonSummary): SeasonMilestoneProgress[] {
	return SEASON_MILESTONES.map((milestone) => {
		const have = milestone.kind === 'weeks' ? summary.activeWeeks : summary.totalRecords;
		return {
			milestone,
			have: Math.min(have, milestone.need),
			done: have >= milestone.need,
			claimed: s.own.includes(milestone.key)
		};
	});
}

/** To be called inside `change`. Pays a completed season milestone once. */
export function claimSeasonMilestone(s: OrbitSave, milestone: SeasonMilestone, summary: SeasonSummary): boolean {
	if (s.own.includes(milestone.key)) return false;
	const have = milestone.kind === 'weeks' ? summary.activeWeeks : summary.totalRecords;
	if (have < milestone.need) return false;
	own(s, milestone.key);
	earn(s, milestone.coins);
	if (milestone.candy) add(s, 'candy.in', milestone.candy);
	if (milestone.shards) add(s, 'shard.in', milestone.shards);
	return true;
}

/** To be called inside `change`. Claims all waiting weekly prizes at once. */
export function takeAllWaitingWeeks(s: OrbitSave, weeks: readonly Week[]): { count: number; coins: number; candy: number } {
	const todo = weeksWaiting(s, weeks);
	let coins = 0;
	let candy = 0;
	for (const w of todo) {
		coins += weekCoins(w);
		if (w.records.length) candy += 1;
		takeWeek(s, w);
	}
	return { count: todo.length, coins, candy };
}
