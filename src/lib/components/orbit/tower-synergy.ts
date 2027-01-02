/**
 * 星际塔防阵型协同、集火策略与 HaloWebUI 今日真活支援。
 * 纯函数与数据表（无 DOM、无随机副作用），所有字段皆为可 JSON 序列化的基础类型。
 */
import type { TodayCounts } from '$lib/apis/hermes';
import type { TowerId, Trait } from './tower-data';

export type TargetMode = 'first' | 'strong' | 'weak' | 'special';

export const TARGET_MODES: ReadonlyArray<{ id: TargetMode; name: string; short: string }> = [
	{ id: 'first', name: '最靠前', short: '前排' },
	{ id: 'strong', name: '血最厚', short: '重甲' },
	{ id: 'weak', name: '残血优先', short: '补刀' },
	{ id: 'special', name: '飞怪与金怪', short: '特攻' }
];

/** What a tower aims at while nobody has told it: a beam takes the thickest. */
export const targetModeOf = (kind: TowerId, mode?: TargetMode): TargetMode => mode ?? (kind === 'laser' ? 'strong' : 'first');

export function nextTargetMode(kind: TowerId, current?: TargetMode): TargetMode {
	const idx = TARGET_MODES.findIndex((m) => m.id === targetModeOf(kind, current));
	return TARGET_MODES[(idx + 1) % TARGET_MODES.length].id;
}

/** A rocket left to itself goes for the thickest crowd near the front. */
export function targetModeName(kind: TowerId, mode?: TargetMode): string {
	const now = targetModeOf(kind, mode);
	return kind === 'rocket' && now === 'first' ? '前排最密处' : (TARGET_MODES.find((m) => m.id === now)?.name ?? '');
}

export interface TargetableFoe {
	d: number;
	hp: number;
	max: number;
	boss: number;
	k: number;
}

/** Deterministic target ordering for a turret given its TargetMode. */
export function sortTargets<T extends TargetableFoe>(
	foes: readonly T[],
	mode: TargetMode | undefined,
	traitOf: (f: T) => Trait | undefined
): T[] {
	const list = [...foes];
	const kind = mode ?? 'first';
	if (kind === 'strong') {
		return list.sort((a, b) => (b.boss >= 0 ? 1 : 0) - (a.boss >= 0 ? 1 : 0) || b.hp - a.hp || b.d - a.d);
	}
	if (kind === 'weak') {
		return list.sort((a, b) => a.hp - b.hp || b.d - a.d);
	}
	if (kind === 'special') {
		const rank = (f: T) => {
			const t = traitOf(f);
			if (t === 'gold') return 4;
			if (t === 'fly') return 3;
			if (t === 'heal') return 2;
			if (f.boss >= 0) return 1;
			return 0;
		};
		return list.sort((a, b) => rank(b) - rank(a) || b.d - a.d);
	}
	return list.sort((a, b) => b.d - a.d);
}

// ---- 炮塔阵型协同 ----
export type TowerSynergyId = 'shatter' | 'superconduct' | 'spotter' | 'crossfire' | 'overcharge' | 'firewall';

export interface TowerSynergy {
	id: TowerSynergyId;
	name: string;
	need: string;
	note: string;
	color: string;
}

export const TOWER_SYNERGIES: readonly TowerSynergy[] = [
	{
		id: 'shatter',
		name: '碎冰重击',
		need: '减速塔 + 火箭/激光',
		note: '攻击减速或冻结目标伤害 +20%',
		color: '#7ab8ff'
	},
	{
		id: 'superconduct',
		name: '超导链弧',
		need: '减速塔 + 电塔',
		note: '电塔击中寒气目标伤害 +18%，跳距更远',
		color: '#a46bff'
	},
	{
		id: 'spotter',
		name: '无人机标靶',
		need: '无人机 + 双管炮/火箭',
		note: '无人机命中标记 2.5 秒，受击伤害 +18%',
		color: '#58c94e'
	},
	{
		id: 'crossfire',
		name: '交叉火力',
		need: '相邻两座不同炮塔',
		note: '相邻协同炮塔出手快 10%',
		color: '#ff8a3c'
	},
	{
		id: 'overcharge',
		name: '聚能阵',
		need: '激光塔紧邻电塔',
		note: '紧邻电塔的激光塔升温快 35%',
		color: '#22c5e8'
	},
	{
		id: 'firewall',
		name: '清线火网',
		need: '双管炮 + 火箭塔',
		note: '5 级火箭塔留下燃烧区，双管炮打里面的敌人会溅射火星',
		color: '#ef4f43'
	}
];

export interface GridTower {
	id: number;
	k: TowerId;
	x: number;
	y: number;
}

export const isAdjacentTower = (a: GridTower, b: GridTower) =>
	a.id !== b.id && Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;

export const hasAdjacentKind = (towers: readonly GridTower[], tower: GridTower, kind: TowerId) =>
	towers.some((other) => other.k === kind && isAdjacentTower(tower, other));

export const hasCrossfire = (towers: readonly GridTower[], tower: GridTower) =>
	towers.some((other) => other.k !== tower.k && isAdjacentTower(tower, other));

export function activeTowerSynergies(towers: readonly GridTower[]): TowerSynergy[] {
	if (towers.length < 2) return [];
	const kinds = new Set(towers.map((t) => t.k));
	const active = new Set<TowerSynergyId>();

	if (kinds.has('frost') && (kinds.has('rocket') || kinds.has('laser'))) active.add('shatter');
	if (kinds.has('frost') && kinds.has('tesla')) active.add('superconduct');
	if (kinds.has('drone') && (kinds.has('cannon') || kinds.has('rocket'))) active.add('spotter');
	if (kinds.has('cannon') && kinds.has('rocket')) active.add('firewall');
	if (towers.some((t) => hasCrossfire(towers, t))) active.add('crossfire');
	if (towers.some((t) => t.k === 'laser' && hasAdjacentKind(towers, t, 'tesla'))) active.add('overcharge');

	return TOWER_SYNERGIES.filter((s) => active.has(s.id));
}

// ---- HaloWebUI 今日真活塔防支援 ----
export type TowerSupportId = 'task' | 'ask' | 'discuss' | 'draw' | 'paper';

export interface TowerSupport {
	id: TowerSupportId;
	name: string;
	source: string;
	note: string;
	art: string;
	energy: number;
	core: number;
	range: number;
	charge: number;
	rerolls: number;
	bossDmg: number;
}

export const TOWER_SUPPORTS: readonly TowerSupport[] = [
	{
		id: 'task',
		name: '后台算力补给',
		source: '今日完成或运行过后台任务',
		note: '开局能量 +20，芯片可重抽 1 次',
		art: 'icon-crate',
		energy: 20,
		core: 0,
		range: 0,
		charge: 0,
		rerolls: 1,
		bossDmg: 0
	},
	{
		id: 'ask',
		name: '精答雷达校准',
		source: '今日使用过精答',
		note: '所有炮塔射程 +0.25 格',
		art: 'icon-trophy',
		energy: 0,
		core: 0,
		range: 0.25,
		charge: 0,
		rerolls: 0,
		bossDmg: 0
	},
	{
		id: 'discuss',
		name: '圆桌联防指令',
		source: '今日开过讨论台',
		note: '开局指挥官技能自带 40% 充能',
		art: 'icon-table',
		energy: 0,
		core: 0,
		range: 0,
		charge: 0.4,
		rerolls: 0,
		bossDmg: 0
	},
	{
		id: 'draw',
		name: '暗房蓝图加固',
		source: '今日生图或改图',
		note: '核心上限 +2，开局能量 +15',
		art: 'icon-album',
		energy: 15,
		core: 2,
		range: 0,
		charge: 0,
		rerolls: 0,
		bossDmg: 0
	},
	{
		id: 'paper',
		name: '文档弱点标注',
		source: '今日读文件/续旧话或网关调用 ≥5 次',
		note: '打首领与金怪伤害 +15%，芯片重抽 +1',
		art: 'icon-paper',
		energy: 0,
		core: 0,
		range: 0,
		charge: 0,
		rerolls: 1,
		bossDmg: 0.15
	}
];

export const towerSupportOf = (id?: TowerSupportId | null) =>
	id ? TOWER_SUPPORTS.find((s) => s.id === id) ?? null : null;

export function unlockedTowerSupports(
	todayCounts: Partial<TodayCounts> | null | undefined,
	runningTasks = 0,
	gatewayCallsToday = 0
): TowerSupport[] {
	const t = todayCounts ?? {};
	const out: TowerSupport[] = [];
	if ((t.task ?? 0) > 0 || runningTasks > 0) out.push(TOWER_SUPPORTS[0]);
	if ((t.ask ?? 0) > 0) out.push(TOWER_SUPPORTS[1]);
	if ((t.discuss ?? 0) > 0) out.push(TOWER_SUPPORTS[2]);
	if ((t.draw ?? 0) > 0 || (t.redraw ?? 0) > 0) out.push(TOWER_SUPPORTS[3]);
	if ((t.paper ?? 0) > 0 || (t.old ?? 0) > 0 || gatewayCallsToday >= 5) out.push(TOWER_SUPPORTS[4]);
	return out;
}
