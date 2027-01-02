/**
 * 观星台：20 星座归入 5 大星群（集齐领星群赏金）、守护星设定与对应星港房间直达。
 * 纯函数与数据表（无 DOM），完整覆盖 `base-data.ts` 全部 20 个星座。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { STARS_NEED } from './base-data';
import { add, earn, num, own } from './save';
import type { Place } from './ui';

export type StarGroupId = 'eng' | 'cozy' | 'art' | 'sail' | 'cmd';

export interface StarGroup {
	id: StarGroupId;
	key: string;
	name: string;
	stars: [string, string, string, string];
	place: Place;
	placeLabel: string;
	blessing: string;
	coins: number;
	candy: number;
	shards: number;
}

export const STAR_GROUPS: readonly StarGroup[] = [
	{
		id: 'eng',
		key: 'skygrp.eng',
		name: '工程星群',
		stars: ['needle', 'bug', 'dragonfly', 'bridge'],
		place: 'tower',
		placeLabel: '星际塔防',
		blessing: '适合清障设防、打一场塔防或修完手头单测',
		coins: 300,
		candy: 1,
		shards: 10
	},
	{
		id: 'cozy',
		key: 'skygrp.cozy',
		name: '烟火星群',
		stars: ['cup', 'heart', 'lamp', 'cat'],
		place: 'diner',
		placeLabel: '星海餐厅',
		blessing: '适合歇一口气，开一晚餐厅或回宿舍送点心',
		coins: 300,
		candy: 1,
		shards: 10
	},
	{
		id: 'art',
		key: 'skygrp.art',
		name: '灵感星群',
		stars: ['violin', 'letter', 'anchor', 'hourglass'],
		place: 'alchemy',
		placeLabel: '灵感炼金',
		blessing: '灵感在线，去炼金锅混搭或寻宝连连看正顺手',
		coins: 300,
		candy: 1,
		shards: 10
	},
	{
		id: 'sail',
		key: 'skygrp.sail',
		name: '远航星群',
		stars: ['whale', 'compass', 'boat', 'fork'],
		place: 'fishing',
		placeLabel: '星海垂钓',
		blessing: '潮水正好，甩两竿稀有鱼或去远征跑一趟',
		coins: 300,
		candy: 1,
		shards: 10
	},
	{
		id: 'cmd',
		key: 'skygrp.cmd',
		name: '调度星群',
		stars: ['crown', 'key', 'stairs', 'fox'],
		place: 'gate',
		placeLabel: '星门讨伐',
		blessing: '全员战意拉满，适合带队讨伐或冲一轮演武',
		coins: 300,
		candy: 1,
		shards: 10
	}
];

export const groupOfConstellation = (starId: string): StarGroup | null =>
	STAR_GROUPS.find((g) => g.stars.includes(starId)) ?? null;

export interface StarGroupProgress {
	group: StarGroup;
	done: number;
	total: number;
	complete: boolean;
	claimed: boolean;
}

export function starGroupsOf(s: OrbitSave): StarGroupProgress[] {
	return STAR_GROUPS.map((group) => {
		const done = group.stars.filter((id) => num(s, `sky.${id}`) >= STARS_NEED).length;
		const total = group.stars.length;
		return {
			group,
			done,
			total,
			complete: done >= total,
			claimed: s.own.includes(group.key)
		};
	});
}

/** To be called inside `change`. Awards star-group completion bonus once. */
export function claimStarGroup(s: OrbitSave, group: StarGroup): boolean {
	const done = group.stars.filter((id) => num(s, `sky.${id}`) >= STARS_NEED).length;
	if (done < group.stars.length || s.own.includes(group.key)) return false;
	own(s, group.key);
	earn(s, group.coins);
	if (group.candy) add(s, 'candy.in', group.candy);
	if (group.shards) add(s, 'shard.in', group.shards);
	return true;
}
