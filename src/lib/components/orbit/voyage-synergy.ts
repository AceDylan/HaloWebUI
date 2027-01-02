/**
 * 星际远征双武器星轨共鸣与 HaloWebUI 今日真活航程契约。
 * 纯函数与数据表（无 DOM）；每日异变（daily）中自动忽略真活契约以保持榜单公平与确定性。
 */
import type { TodayCounts } from '$lib/apis/hermes';
import type { WeaponId } from './voyage-data';

export type VoyageSynergyId =
	| 'petal_star'
	| 'bolt_laser'
	| 'orb_bubble'
	| 'rocket_comet'
	| 'petal_bubble'
	| 'bolt_star';

export interface VoyageSynergy {
	id: VoyageSynergyId;
	name: string;
	pair: [WeaponId, WeaponId];
	note: string;
	color: string;
	crit?: number;
	coolMul?: number;
	pullMul?: number;
	chargeMul?: number;
	regen?: number;
	weaponBoost?: Partial<Record<WeaponId, number>>;
}

export const VOYAGE_SYNERGIES: readonly VoyageSynergy[] = [
	{
		id: 'petal_star',
		name: '花影星链',
		pair: ['petal', 'star'],
		note: '暴击率 +6%，花页与星镖伤害 +12%',
		color: '#ff9cc6',
		crit: 0.06,
		weaponBoost: { petal: 0.12, star: 0.12 }
	},
	{
		id: 'bolt_laser',
		name: '雷光贯日',
		pair: ['bolt', 'laser'],
		note: '冰晶激光伤害 +18%，武器冷却 -5%',
		color: '#55bdff',
		coolMul: 0.95,
		weaponBoost: { laser: 0.18 }
	},
	{
		id: 'orb_bubble',
		name: '护毒星环',
		pair: ['orb', 'bubble'],
		note: '护盾环与毒泡泡伤害 +18%，吸取范围 +15%',
		color: '#46d39a',
		pullMul: 1.15,
		weaponBoost: { orb: 0.18, bubble: 0.18 }
	},
	{
		id: 'rocket_comet',
		name: '陨火齐鸣',
		pair: ['rocket', 'comet'],
		note: '小火箭与彗星伤害 +15%，冷却 -8%',
		color: '#ff8a3c',
		coolMul: 0.92,
		weaponBoost: { rocket: 0.15, comet: 0.15 }
	},
	{
		id: 'petal_bubble',
		name: '荆棘花沼',
		pair: ['petal', 'bubble'],
		note: '花页飞刃伤害 +16%，每秒回血 +0.4',
		color: '#a46bff',
		regen: 0.4,
		weaponBoost: { petal: 0.16 }
	},
	{
		id: 'bolt_star',
		name: '磁暴星网',
		pair: ['bolt', 'star'],
		note: '大招充能 +20%，吸取范围 +18%',
		color: '#ffc83d',
		chargeMul: 1.2,
		pullMul: 1.18
	}
];

export function activeVoyageSynergies(gear: Partial<Record<WeaponId, number>>): VoyageSynergy[] {
	return VOYAGE_SYNERGIES.filter((s) => (gear[s.pair[0]] ?? 0) > 0 && (gear[s.pair[1]] ?? 0) > 0);
}

/** Find a synergy that picking `candidate` would immediately activate with an already-held weapon. */
export function completesVoyageSynergy(
	gear: Partial<Record<WeaponId, number>>,
	candidate: WeaponId
): VoyageSynergy | null {
	if ((gear[candidate] ?? 0) > 0) return null;
	return (
		VOYAGE_SYNERGIES.find(
			(s) =>
				(s.pair[0] === candidate && (gear[s.pair[1]] ?? 0) > 0) ||
				(s.pair[1] === candidate && (gear[s.pair[0]] ?? 0) > 0)
		) ?? null
	);
}

export function synergyWeaponBonus(synergies: readonly VoyageSynergy[], w: WeaponId | ''): number {
	if (!w || !synergies.length) return 0;
	let bonus = 0;
	for (const s of synergies) bonus += s.weaponBoost?.[w] ?? 0;
	return Math.min(0.4, bonus);
}

// ---- HaloWebUI 今日真活航程契约 ----
export type VoyageContractId = 'task' | 'discuss' | 'ask' | 'draw' | 'paper';

export interface VoyageContract {
	id: VoyageContractId;
	name: string;
	source: string;
	note: string;
	art: string;
	hurt?: number;
	crit?: number;
	coolMul?: number;
	speedMul?: number;
	pullMul?: number;
	xpMul?: number;
	regen?: number;
	rerolls?: number;
	startCharge?: number;
}

export const VOYAGE_CONTRACTS: readonly VoyageContract[] = [
	{
		id: 'task',
		name: '算力护航',
		source: '今日运行或完成过后台任务',
		note: '重抽次数 +1，起飞自带 35% 大招充能',
		art: 'icon-crate',
		rerolls: 1,
		startCharge: 0.35
	},
	{
		id: 'discuss',
		name: '圆桌火控',
		source: '今日开过讨论台',
		note: '暴击率 +6%，武器冷却 -5%',
		art: 'icon-table',
		crit: 0.06,
		coolMul: 0.95
	},
	{
		id: 'ask',
		name: '精答制导',
		source: '今日使用过精答',
		note: '伤害 +8%，经验获取 +10%',
		art: 'icon-trophy',
		hurt: 0.08,
		xpMul: 1.1
	},
	{
		id: 'draw',
		name: '暗房测绘',
		source: '今日生图或改图',
		note: '航速 +8%，每秒回血 +0.5',
		art: 'icon-album',
		speedMul: 1.08,
		regen: 0.5
	},
	{
		id: 'paper',
		name: '资料雷达',
		source: '今日读文件/续旧话或网关调用 ≥5 次',
		note: '吸取范围 +25%，重抽次数 +1',
		art: 'icon-paper',
		pullMul: 1.25,
		rerolls: 1
	}
];

export const voyageContractOf = (id?: VoyageContractId | null) =>
	id ? VOYAGE_CONTRACTS.find((c) => c.id === id) ?? null : null;

export function unlockedVoyageContracts(
	todayCounts: Partial<TodayCounts> | null | undefined,
	runningTasks = 0,
	gatewayCallsToday = 0
): VoyageContract[] {
	const t = todayCounts ?? {};
	const out: VoyageContract[] = [];
	if ((t.task ?? 0) > 0 || runningTasks > 0) out.push(VOYAGE_CONTRACTS[0]);
	if ((t.discuss ?? 0) > 0) out.push(VOYAGE_CONTRACTS[1]);
	if ((t.ask ?? 0) > 0) out.push(VOYAGE_CONTRACTS[2]);
	if ((t.draw ?? 0) > 0 || (t.redraw ?? 0) > 0) out.push(VOYAGE_CONTRACTS[3]);
	if ((t.paper ?? 0) > 0 || (t.old ?? 0) > 0 || gatewayCallsToday >= 5) out.push(VOYAGE_CONTRACTS[4]);
	return out;
}
