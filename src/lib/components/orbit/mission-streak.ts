/**
 * 今日三件事：连续完成全勤天数里程碑奖励。
 * 纯函数模块（无 DOM）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { add, earn, own } from './save';

export interface MissionStreakMilestone {
	id: string;
	key: string;
	name: string;
	need: number;
	coins: number;
	candy: number;
	shards: number;
}

export const MISSION_STREAK_MILESTONES: readonly MissionStreakMilestone[] = [
	{ id: 'd3', key: 'ms.d3', name: '三日连航', need: 3, coins: 120, candy: 1, shards: 4 },
	{ id: 'd7', key: 'ms.d7', name: '七日全勤', need: 7, coins: 300, candy: 2, shards: 8 },
	{ id: 'd14', key: 'ms.d14', name: '双周常青', need: 14, coins: 600, candy: 3, shards: 15 }
];

export function missionStreakMilestonesOf(s: OrbitSave, streak: number) {
	return MISSION_STREAK_MILESTONES.map((milestone) => ({
		milestone,
		done: streak >= milestone.need,
		claimed: Array.isArray(s.own) && s.own.includes(milestone.key)
	}));
}

/** To be called inside `change`. Pays a mission streak milestone once. */
export function claimMissionStreakMilestone(
	s: OrbitSave,
	milestone: MissionStreakMilestone,
	streak: number
): boolean {
	if (streak < milestone.need) return false;
	if (Array.isArray(s.own) && s.own.includes(milestone.key)) return false;
	own(s, milestone.key);
	earn(s, milestone.coins);
	if (milestone.candy) add(s, 'candy.in', milestone.candy);
	if (milestone.shards) add(s, 'shard.in', milestone.shards);
	return true;
}
