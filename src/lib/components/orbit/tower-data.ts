/** 星际塔防: maps, turrets, foes and waves as tables. */
import { pick, seeded, hash } from './rand';
import { foeKinds } from './voyage-data';

export const COLS = 10;
export const ROWS = 10;
export type TowerId = 'cannon' | 'laser' | 'frost' | 'drone' | 'rocket' | 'tesla';
export interface TowerKind {
	id: TowerId;
	name: string;
	note: string;
	/** energy to put one down */
	cost: number;
	hurt: number;
	/** seconds between shots; 0 for a steady beam */
	every: number;
	range: number;
	color: string;
	/** what it learns at level 3 and at level 5 */
	ups: [string, string];
	/** campaign maps to clear first */
	after: number;
}
/** Pictures: static/port/tower-<id>.webp */
export const towers: TowerKind[] = [
	{ id: 'cannon', name: '双管炮', note: '打得快，便宜，什么都能打', cost: 40, hurt: 11, every: 0.7, range: 2.5, color: '#ff8a3c', ups: ['一次两发', '一成五的机会打出三倍伤害'], after: 0 },
	{ id: 'laser', name: '激光塔', note: '盯住一个越烧越痛，专治大个子', cost: 60, hurt: 17, every: 0, range: 2.7, color: '#22c5e8', ups: ['升温快一倍', '能穿到后面一个'], after: 0 },
	{ id: 'frost', name: '减速塔', note: '一圈寒气，走过去的都变慢', cost: 50, hurt: 4, every: 1.1, range: 2.1, color: '#7ab8ff', ups: ['冻住的多受两成伤害', '有机会冻住不动'], after: 0 },
	{ id: 'drone', name: '无人机', note: '全图追着打，飞行的敌人伤害翻倍', cost: 75, hurt: 15, every: 0.9, range: 20, color: '#58c94e', ups: ['两架一起出动', '优先补刀最靠前的，伤害 +50%'], after: 2 },
	{ id: 'rocket', name: '火箭塔', note: '慢，但炸一大片', cost: 95, hurt: 34, every: 2.1, range: 3.4, color: '#ef4f43', ups: ['爆炸大一圈', '炸过的地方继续烧'], after: 4 },
	{ id: 'tesla', name: '电塔', note: '在敌人之间跳，越挤越强，无视护甲', cost: 105, hurt: 19, every: 1.3, range: 2.6, color: '#a46bff', ups: ['多跳两个', '每次电晕一小会儿'], after: 6 }
];
export const towerOf = (id: TowerId) => towers.find((t) => t.id === id)!;
export const LEVEL_MOST = 5;
export const power = (level: number) => Math.pow(2.18, level - 1);
export const rangeOf = (id: TowerId, level: number) => towerOf(id).range + (level - 1) * 0.15;
export const RESEARCH_MAX = 30;
export const researchCost = (level: number) => Math.round(((180 + 160 * level) * Math.pow(1.11, Math.max(0, level - 9))) / 10) * 10;
/** What research adds to the damage: 8% a level, and 5% from the eleventh on. */
export const researchOf = (level: number) => 0.08 * Math.min(10, level) + 0.05 * Math.max(0, level - 10);

/** The same map again, harder: each has stars of its own. */
export const tiers = [
	{ name: '普通', hp: 1.15, pay: 1, color: '#58c94e' },
	{ name: '困难', hp: 2.3, pay: 1.8, color: '#22a7e8' },
	{ name: '噩梦', hp: 4.6, pay: 3, color: '#a46bff' },
	{ name: '深渊', hp: 9, pay: 5, color: '#ef4f43' }
];
export const starKey = (tier: number, map: number) => (tier ? `td.starx.${tier}.${map}` : `td.star.${map}`);

export type ChipId = 'might' | 'quick' | 'reach' | 'thrift' | 'bounty' | 'core' | 'pierce' | 'boss' | 'charge' | 'interest' | 'crit' | 'last' | 'shells' | 'heat' | 'chill' | 'swarm' | 'nova' | 'storm';
/** Every third wave held: one of three, for the rest of the round. The same one may come again. */
export const chips: Array<{ id: ChipId; name: string; note: string; art: string; needs?: TowerId }> = [
	{ id: 'might', name: '过载弹药', note: '所有炮塔伤害 +15%', art: 'icon-bolt' },
	{ id: 'quick', name: '高速供弹', note: '所有炮塔出手快 12%', art: 'icon-turn' },
	{ id: 'reach', name: '广角雷达', note: '所有炮塔射程多三分之一格', art: 'icon-orb' },
	{ id: 'thrift', name: '流水线', note: '新炮塔便宜 15%', art: 'icon-hammer' },
	{ id: 'bounty', name: '回收协议', note: '打掉敌人得到的能量 +25%', art: 'icon-battery' },
	{ id: 'core', name: '备用核心', note: '核心上限 +4，并修好 6 点', art: 'icon-heart' },
	{ id: 'pierce', name: '钨芯穿甲', note: '敌人的护甲少算四成', art: 'icon-shield' },
	{ id: 'boss', name: '猎首指令', note: '打首领伤害 +35%', art: 'icon-sword' },
	{ id: 'charge', name: '超频线圈', note: '指挥官技能充得快 40%', art: 'icon-star' },
	{ id: 'interest', name: '能量银行', note: '每波开始，手上的能量生 12% 利息，最多 60', art: 'icon-coin' },
	{ id: 'crit', name: '弱点分析', note: '多 8% 的机会打出三倍伤害', art: 'icon-mirror' },
	{ id: 'last', name: '背水一战', note: '核心不到一半时，伤害 +40%', art: 'icon-comet' },
	{ id: 'shells', name: '第三根炮管', note: '双管炮每次多打一发', art: 'tower-cannon', needs: 'cannon' },
	{ id: 'heat', name: '聚焦棱镜', note: '激光升温快一倍，伤害 +20%', art: 'tower-laser', needs: 'laser' },
	{ id: 'chill', name: '绝对零度', note: '寒气减速更狠，伤害翻倍', art: 'tower-frost', needs: 'frost' },
	{ id: 'swarm', name: '蜂群编队', note: '无人机每次多出一架', art: 'tower-drone', needs: 'drone' },
	{ id: 'nova', name: '新星弹头', note: '火箭炸开的范围大三成', art: 'tower-rocket', needs: 'rocket' },
	{ id: 'storm', name: '风暴核心', note: '电弧多跳两个', art: 'tower-tesla', needs: 'tesla' }
];
export const CHIP_EVERY = 3;
export const CHIP_MOST = 3;

export type Trait = 'fly' | 'split' | 'armor' | 'heal' | 'rush' | 'gold' | 'burst';
export interface FoeRow {
	/** static/port/foe-<k>.webp */
	k: number;
	hp: number;
	speed: number;
	armor: number;
	pay: number;
	trait?: Trait;
	/** first wave it may come in */
	from: number;
}
export const foeRows: FoeRow[] = [
	{ k: 0, hp: 1, speed: 0.85, armor: 0, pay: 4, from: 1 },
	{ k: 4, hp: 0.55, speed: 1.55, armor: 0, pay: 3, trait: 'rush', from: 2 },
	{ k: 3, hp: 1.5, speed: 0.65, armor: 0, pay: 5, trait: 'split', from: 3 },
	{ k: 1, hp: 0.9, speed: 1, armor: 0, pay: 5, trait: 'fly', from: 4 },
	{ k: 5, hp: 1.7, speed: 0.6, armor: 5, pay: 7, trait: 'armor', from: 5 },
	{ k: 6, hp: 1.3, speed: 0.7, armor: 0, pay: 7, trait: 'heal', from: 6 },
	{ k: 2, hp: 1.1, speed: 1.2, armor: 1, pay: 6, from: 7 },
	{ k: 10, hp: 1.2, speed: 1.15, armor: 0, pay: 7, trait: 'burst', from: 8 },
	{ k: 7, hp: 2.6, speed: 0.7, armor: 3, pay: 9, from: 9 },
	{ k: 8, hp: 4.2, speed: 0.45, armor: 9, pay: 13, trait: 'armor', from: 11 }
];
export const GOLD_FOE: FoeRow = { k: 11, hp: 2.4, speed: 1.15, armor: 0, pay: 45, trait: 'gold', from: 0 };
export const traitNames: Record<Trait, string> = {
	fly: '会飞，不怕冷',
	split: '打死会分成两个',
	armor: '护甲厚，怕激光、火箭和电',
	heal: '给旁边的回血',
	rush: '跑得快',
	gold: '跑掉之前打死，给一大笔能量',
	burst: '死的时候让旁边的炮塔停一会儿'
};
export const foeName = (k: number) => foeKinds[k].name;

export interface GameMap {
	name: string;
	/** static/port/space-<n>.webp */
	sky: number;
	/** corners of each road, in cells; it starts and ends off the board */
	paths: Array<Array<[number, number]>>;
	waves: number;
	mul: number;
	boss: number;
	/** cells nothing can stand on */
	rocks: Array<[number, number]>;
}
export const maps: GameMap[] = [
	{ name: '外环停机坪', sky: 0, waves: 8, mul: 1, boss: 0, rocks: [[7, 1], [1, 8]], paths: [[[-1, 2], [7, 2], [7, 5], [2, 5], [2, 8], [10, 8]]] },
	{ name: '货柜走廊', sky: 1, waves: 9, mul: 1.15, boss: 1, rocks: [[3, 4], [5, 4]], paths: [[[1, -1], [1, 7], [4, 7], [4, 2], [8, 2], [8, 10]]] },
	{ name: '折返长廊', sky: 2, waves: 10, mul: 1.3, boss: 2, rocks: [[0, 5], [9, 3]], paths: [[[-1, 1], [8, 1], [8, 4], [1, 4], [1, 7], [8, 7], [8, 10]]] },
	{ name: '双生航道', sky: 3, waves: 10, mul: 1.25, boss: 3, rocks: [[5, 5], [3, 5]], paths: [[[-1, 2], [4, 2], [4, 8], [10, 8]], [[10, 2], [6, 2], [6, 6], [1, 6], [1, 10]]] },
	{ name: '螺旋港', sky: 0, waves: 12, mul: 1.55, boss: 0, rocks: [[3, 3]], paths: [[[-1, 1], [8, 1], [8, 8], [1, 8], [1, 4], [6, 4], [6, 6], [4, 6]]] },
	{ name: '水晶矿道', sky: 2, waves: 12, mul: 1.75, boss: 1, rocks: [[2, 3], [7, 6], [4, 0]], paths: [[[2, -1], [2, 2], [7, 2], [7, 5], [2, 5], [2, 8], [7, 8], [7, 10]]] },
	{ name: '十字关口', sky: 1, waves: 13, mul: 1.7, boss: 2, rocks: [[2, 2], [7, 7], [7, 2], [2, 7]], paths: [[[-1, 5], [10, 5]], [[4, -1], [4, 10]]] },
	{ name: '熔心隘口', sky: 3, waves: 14, mul: 2.1, boss: 3, rocks: [[5, 3], [2, 6]], paths: [[[-1, 8], [3, 8], [3, 2], [6, 2], [6, 8], [8, 8], [8, -1]]] },
	{ name: '三岔星门', sky: 0, waves: 15, mul: 2.15, boss: 2, rocks: [[5, 2]], paths: [[[-1, 1], [3, 1], [3, 5], [8, 5], [8, 10]], [[-1, 8], [5, 8], [5, 5], [8, 5], [8, 10]], [[7, -1], [7, 3], [3, 3], [3, 5], [8, 5], [8, 10]]] },
	{ name: '黑洞门前', sky: 3, waves: 16, mul: 2.5, boss: 3, rocks: [[4, 4], [5, 5]], paths: [[[-1, 1], [8, 1], [8, 3], [1, 3], [1, 6], [8, 6], [8, 8], [-1, 8]]] },
	{ name: '离子暴风带', sky: 1, waves: 16, mul: 2.7, boss: 0, rocks: [[4, 5], [5, 4], [0, 0]], paths: [[[-1, 3], [3, 3], [3, 7], [10, 7]], [[10, 2], [6, 2], [6, 7], [10, 7]]] },
	{ name: '沉船坟场', sky: 2, waves: 17, mul: 2.9, boss: 1, rocks: [[2, 3], [6, 6], [0, 9], [9, 3]], paths: [[[1, -1], [1, 8], [3, 8], [3, 1], [5, 1], [5, 8], [7, 8], [7, 1], [10, 1]]] },
	{ name: '四门要塞', sky: 0, waves: 18, mul: 3, boss: 2, rocks: [[3, 3], [6, 6], [3, 6], [6, 3]], paths: [[[-1, 4], [5, 4], [5, 10]], [[10, 5], [4, 5], [4, -1]], [[-1, 8], [2, 8], [2, 1], [10, 1]]] },
	{ name: '终焉回廊', sky: 3, waves: 20, mul: 3.3, boss: 3, rocks: [[4, 5]], paths: [[[-1, 0], [9, 0], [9, 9], [0, 9], [0, 2], [7, 2], [7, 7], [2, 7], [2, 4], [5, 4]]] }
];

export type Mode = 'quick' | 'campaign' | 'endless';
export const QUICK_WAVES = 8;
export const quickMap = (seed: number, open: number) => Math.floor(seeded(seed)() * Math.max(2, Math.min(maps.length, open + 1)));

export interface Spawn {
	/** seconds after the wave begins */
	at: number;
	k: number;
	boss: number;
	path: number;
}
/** The same wave of the same seed is always the same. */
export function waveOf(seed: number, wave: number, map: GameMap, bossEvery: number): Spawn[] {
	const rand = seeded(hash(`${seed}.${wave}`));
	const open = foeRows.filter((f) => f.from <= wave);
	const late = open.slice(-4);
	const main = pick(late, rand);
	const side = pick(open, rand);
	const boss = wave % bossEvery === 0;
	const count = Math.round((boss ? 5 : 7) + Math.min(26, wave * 1.25));
	const gap = Math.max(0.26, 0.85 - wave * 0.03) * (0.6 + main.hp * 0.25);
	const out: Spawn[] = [];
	let at = 0;
	for (let i = 0; i < count; i++) {
		const row = i % 4 === 3 ? side : main;
		out.push({ at, k: row.k, boss: -1, path: map.paths.length > 1 ? (wave < 3 ? wave % map.paths.length : i % map.paths.length) : 0 });
		at += gap;
	}
	if (wave > 2 && rand() < 0.22) out.push({ at: at * 0.5, k: GOLD_FOE.k, boss: -1, path: 0 });
	if (boss) out.push({ at: at * 0.6 + 1, k: 0, boss: (map.boss + Math.floor(wave / bossEvery) - 1) % 4, path: Math.floor(rand() * map.paths.length) });
	return out.sort((a, b) => a.at - b.at);
}
export const waveHp = (wave: number, mul: number) => 26 * mul * Math.pow(1.2, wave - 1) * (1 + Math.max(0, wave - 14) * 0.05);

export const skills = [
	{ name: '时间减速', note: '六秒内所有敌人慢到三成' },
	{ name: '维修机器人', note: '修好 4 点核心，炮塔六秒内快七成' },
	{ name: '轨道轰炸', note: '对着最前面的一群砸下六发' }
];
