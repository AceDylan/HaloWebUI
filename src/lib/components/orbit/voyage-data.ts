/** Everything of 远征 that is a table: weapons, chips, foes, chapters, the hangar. */
import { BOSS_NAMES, FOE_NAMES } from './voyage-names';

export type WeaponId = 'petal' | 'bolt' | 'star' | 'orb' | 'rocket' | 'bubble' | 'laser' | 'comet';
export type ChipId = 'clover' | 'glass' | 'magnet' | 'armor' | 'sword' | 'heart' | 'boot' | 'book';

export const WEAPON_MAX = 5;
export const CHIP_MAX = 5;
export const WEAPON_SLOTS = 5;
export const CHIP_SLOTS = 5;

export interface Weapon {
	id: WeaponId;
	name: string;
	note: string;
	/** what the next levels add, by level reached */
	ups: [string, string, string, string];
	/** the chip it needs to evolve, and what it becomes */
	with: ChipId;
	evolved: string;
	evolvedNote: string;
	/** chapters to clear first */
	after: number;
}

export const weapons: Weapon[] = [
	{ id: 'petal', name: '花页飞刃', note: '自动追踪最近的敌人', ups: ['+1 枚', '伤害提高', '+1 枚', '伤害提高'], with: 'clover', evolved: '千页花海', evolvedNote: '一次六枚，穿透三个敌人', after: 0 },
	{ id: 'bolt', name: '龙雷', note: '劈向附近的敌人，溅到周围', ups: ['伤害提高', '+1 道', '范围变大', '+1 道'], with: 'glass', evolved: '天罚龙雷', evolvedNote: '八道齐落，把敌人电得动不了', after: 0 },
	{ id: 'star', name: '猫步星镖', note: '在敌人之间弹来弹去', ups: ['+1 枚', '多弹一次', '+1 枚', '多弹一次'], with: 'magnet', evolved: '棱镜星环', evolvedNote: '个头翻倍，能弹十四次', after: 0 },
	{ id: 'orb', name: '护盾环', note: '绕着飞船转，碰到就伤', ups: ['伤害提高', '+1 颗', '转得更远', '+1 颗'], with: 'armor', evolved: '永恒护环', evolvedNote: '七颗连成一圈，还能挡子弹', after: 0 },
	{ id: 'rocket', name: '小火箭', note: '飞过去炸一片', ups: ['爆炸更大', '+1 枚', '伤害提高', '爆炸更大'], with: 'sword', evolved: '蜂群齐射', evolvedNote: '一次五枚，炸了再炸', after: 0 },
	{ id: 'bubble', name: '毒泡泡', note: '在敌群里留下毒沼', ups: ['毒沼更大', '+1 个', '毒性更强', '毒沼更大'], with: 'heart', evolved: '剧毒星沼', evolvedNote: '五片毒沼，踩进去就走不快', after: 1 },
	{ id: 'laser', name: '冰晶激光', note: '朝前进方向打穿一条线', ups: ['更粗', '伤害提高', '更粗', '伤害提高'], with: 'boot', evolved: '极光审判', evolvedNote: '四个方向一起打穿', after: 2 },
	{ id: 'comet', name: '彗星', note: '从天上砸下来，慢但很痛', ups: ['+1 颗', '伤害提高', '+1 颗', '砸得更大'], with: 'book', evolved: '彗星风暴', evolvedNote: '七颗彗星洗地', after: 3 }
];

export interface Chip {
	id: ChipId;
	name: string;
	note: string;
}

export const chips: Chip[] = [
	{ id: 'clover', name: '四叶草', note: '暴击率 +6%' },
	{ id: 'glass', name: '沙漏', note: '武器冷却 -7%' },
	{ id: 'magnet', name: '磁铁', note: '吸取范围 +30%' },
	{ id: 'armor', name: '护甲', note: '每次少受 1.5 伤害' },
	{ id: 'sword', name: '剑杖', note: '伤害 +12%' },
	{ id: 'heart', name: '爱心', note: '生命 +20，慢慢回血' },
	{ id: 'boot', name: '飞靴', note: '移动速度 +8%' },
	{ id: 'book', name: '星书', note: '经验 +10%' }
];

export const weaponOf = (id: WeaponId) => weapons.find((w) => w.id === id)!;
export const chipOf = (id: ChipId) => chips.find((c) => c.id === id)!;

/** Where an icon sits: static/port/icon-<name>.webp */
export const iconSrc = (name: string) => `/static/port/icon-${name}.webp`;

export type FoeWay = 'chase' | 'weave' | 'circle' | 'dive' | 'shoot' | 'side' | 'flee' | 'fuse';
export interface FoeKind {
	name: string;
	hp: number;
	speed: number;
	hurt: number;
	r: number;
	xp: number;
	way: FoeWay;
	splits?: boolean;
	bursts?: boolean;
	shots?: number;
}

/** In the order of static/port/foe-<n>.webp */
export const foeKinds: FoeKind[] = [
	{ name: FOE_NAMES[0], hp: 16, speed: 64, hurt: 8, r: 18, xp: 1, way: 'chase' },
	{ name: FOE_NAMES[1], hp: 13, speed: 88, hurt: 7, r: 18, xp: 1, way: 'weave' },
	{ name: FOE_NAMES[2], hp: 26, speed: 84, hurt: 9, r: 18, xp: 2, way: 'circle' },
	{ name: FOE_NAMES[3], hp: 34, speed: 50, hurt: 9, r: 21, xp: 2, way: 'chase', splits: true },
	{ name: FOE_NAMES[4], hp: 9, speed: 150, hurt: 6, r: 16, xp: 1, way: 'dive' },
	{ name: FOE_NAMES[5], hp: 56, speed: 40, hurt: 12, r: 21, xp: 3, way: 'chase', bursts: true },
	{ name: FOE_NAMES[6], hp: 30, speed: 46, hurt: 8, r: 20, xp: 3, way: 'shoot', shots: 1 },
	{ name: FOE_NAMES[7], hp: 84, speed: 52, hurt: 13, r: 23, xp: 4, way: 'side' },
	{ name: FOE_NAMES[8], hp: 130, speed: 34, hurt: 17, r: 25, xp: 5, way: 'chase' },
	{ name: FOE_NAMES[9], hp: 36, speed: 58, hurt: 9, r: 19, xp: 3, way: 'shoot', shots: 3 },
	{ name: FOE_NAMES[10], hp: 22, speed: 100, hurt: 24, r: 19, xp: 3, way: 'fuse' },
	{ name: FOE_NAMES[11], hp: 150, speed: 92, hurt: 0, r: 23, xp: 0, way: 'flee' }
];

export const bosses = [
	{ name: BOSS_NAMES[0], line: '她手里攥着一千行没人敢删的代码。' },
	{ name: BOSS_NAMES[1], line: '八只手，每只都在等一个不会回来的响应。' },
	{ name: BOSS_NAMES[2], line: '左边说保留我的，右边说保留他的。' },
	{ name: BOSS_NAMES[3], line: '吃进去的，一个字节都没吐出来过。' }
];

export interface Chapter {
	name: string;
	/** static/port/space-<n>.webp */
	sky: number;
	boss: number;
	foes: number[];
	/** how tough */
	mul: number;
	/** foes to beat for the third star */
	kills: number;
	/** a world of its own: static/port/bg-<skin>, foe-<skin>-<0…5>, boss-<skin>-<0|1> */
	skin?: string;
	lord?: { name: string; line: string };
}

const chapterRows: Array<[string, number[], number, string?, string?, string?]> = [
	['薄荷星云', [0, 1, 4], 700],
	['蜜桃环带', [0, 3, 4, 6], 760],
	['水晶碎湾', [1, 2, 5, 9], 820],
	['熔心裂谷', [0, 7, 10, 8], 880],
	['回声潮汐', [1, 3, 6, 5, 4], 940],
	['落日集市', [2, 7, 9, 10, 0], 1000],
	['紫晶迷宫', [5, 8, 6, 4, 2], 1040],
	['余烬长廊', [10, 7, 3, 9, 1], 1080],
	['静默深林', [8, 6, 2, 10, 4], 1120],
	['倒悬花园', [7, 9, 5, 3, 1], 1160],
	['极光审判庭', [8, 10, 9, 5, 2], 1200],
	['黑洞边缘', [8, 7, 10, 9, 6, 5], 1250],
	['像素旧街机', [0, 4, 7, 10, 1], 1300, 'pixel', '最后一枚硬币', '投币口卡着三十年前的一枚硬币，他一直没认输。'],
	['魔法学院', [2, 6, 9, 3, 5], 1330, 'academy', '挂科教授', '他的卷子至今没有人及格，包括他自己。'],
	['深海沉城', [3, 8, 5, 1, 6], 1360, 'deep', '沉城守钟人', '钟早就不走了，他还在报时。'],
	['霓虹雨夜', [4, 9, 10, 2, 7], 1390, 'cyber', '断电大厦', '整栋楼的灯一起灭，是它在眨眼。'],
	['百鬼夜市', [1, 10, 6, 8, 3], 1420, 'yokai', '提灯太夫', '她的灯照到谁，谁就忘了要去哪里。'],
	['勇者大陆', [7, 8, 9, 5, 0], 1450, 'quest', '退休魔王', '本来已经退休了，又被任务单叫了回来。'],
	['橡皮卡通镇', [4, 3, 2, 10, 9], 1480, 'toon', '弹簧镇长', '砸扁了会弹回来，还会比原来更高一点。'],
	['群星尽头', [8, 9, 10, 7, 6, 5, 2], 1600]
];

export const chapters: Chapter[] = chapterRows.map(([name, foes, kills, skin, lord, line], i) => ({
	name,
	sky: i % 4,
	boss: i % 4,
	foes,
	kills,
	mul: Number((Math.pow(1.2, Math.min(i, 11)) * Math.pow(1.12, Math.max(0, i - 11))).toFixed(2)),
	...(skin && lord && line ? { skin, lord: { name: lord, line } } : {})
}));
export const bossArt = (c: Chapter) => (c.skin ? `boss-${c.skin}-${c.boss % 2}` : `boss-${c.boss}`);
export const lordOf = (c: Chapter) => c.lord ?? bosses[c.boss];
export const skyArt = (c: Chapter) => (c.skin ? `bg-${c.skin}` : `space-${c.sky}`);

/** The same chapter again, harder: each has stars of its own. */
export const grades = [
	{ name: '普通', mul: 1, pay: 1, color: '#58c94e' },
	{ name: '困难', mul: 1.8, pay: 1.7, color: '#22a7e8' },
	{ name: '噩梦', mul: 3.2, pay: 2.8, color: '#a46bff' },
	{ name: '深渊', mul: 5.6, pay: 4.5, color: '#ef4f43' }
];
export const starKey = (grade: number, chapter: number) => (grade ? `starx.${grade}.${chapter}` : `star.${chapter}`);

/** Cleared before 无尽深空 opens. */
export const ENDLESS_AFTER = 4;

export type MutatorId = 'swarm' | 'glass' | 'rush' | 'giant' | 'hail' | 'surge' | 'elite' | 'feast';
export const mutators: Array<{ id: MutatorId; name: string; note: string }> = [
	{ id: 'swarm', name: '虫潮', note: '敌人多一半，经验也多一半' },
	{ id: 'glass', name: '玻璃大炮', note: '伤害翻倍，生命减半' },
	{ id: 'rush', name: '疾速', note: '所有人都快三成' },
	{ id: 'giant', name: '巨人国', note: '敌人又大又硬，掉落翻倍' },
	{ id: 'hail', name: '弹雨', note: '敌人开火快一倍' },
	{ id: 'surge', name: '满溢', note: '大招充能快一倍' },
	{ id: 'elite', name: '精英日', note: '精英来得勤，宝箱也多' },
	{ id: 'feast', name: '宝箱怪出没', note: '宝箱怪三倍出现' }
];

export interface Module {
	id: 'atk' | 'hull' | 'engine' | 'pull' | 'aim' | 'ult' | 'reroll' | 'core';
	name: string;
	icon: string;
	max: number;
	/** alloy of the first level; each next costs that much more */
	cost: number;
	effect: (level: number) => string;
}

/** The hangar: bought with alloy, which only real finished tasks bring in. */
export const modules: Module[] = [
	{ id: 'atk', name: '火力', icon: 'sword', max: 25, cost: 30, effect: (n) => `伤害 +${n * 6}%` },
	{ id: 'hull', name: '舰体', icon: 'heart', max: 25, cost: 24, effect: (n) => `生命 +${n * 10}` },
	{ id: 'engine', name: '引擎', icon: 'boot', max: 8, cost: 45, effect: (n) => `速度 +${n * 3}%` },
	{ id: 'pull', name: '牵引光束', icon: 'magnet', max: 8, cost: 40, effect: (n) => `吸取范围 +${n * 14}%` },
	{ id: 'aim', name: '瞄准镜', icon: 'clover', max: 12, cost: 50, effect: (n) => `暴击率 +${n * 2}%` },
	{ id: 'ult', name: '能量槽', icon: 'glass', max: 12, cost: 50, effect: (n) => `大招充能 +${n * 10}%` },
	{ id: 'reroll', name: '备选航图', icon: 'book', max: 6, cost: 80, effect: (n) => `每局可重抽 ${n} 次` },
	{ id: 'core', name: '备用核心', icon: 'armor', max: 3, cost: 400, effect: (n) => (n ? `倒下后复活 ${n} 次` : '每局复活一次') }
];

export const moduleCost = (m: Module, level: number) => m.cost * (level + 1);

/** Weapon training, bought with coins: +8% damage a level, +5% from the sixth on. */
export const TRAIN_MAX = 30;
export const trainCost = (level: number) => Math.round((300 * (level + 1) * Math.pow(1.09, Math.max(0, level - 4))) / 10) * 10;
export const trainOf = (level: number) => 0.08 * Math.min(5, level) + 0.05 * Math.max(0, level - 5);

export interface Pilot {
	weapon: WeaponId;
	ult: string;
	ultNote: string;
	trait: string;
}

/** By crew index: Claude, Codex, AGY. */
export const pilots: Pilot[] = [
	{ weapon: 'petal', ult: '满天花页', ultNote: '四十枚花页齐飞，并回一口血', trait: '升级时有机会多出一个选项' },
	{ weapon: 'bolt', ult: '龙息护盾', ultNote: '四秒无敌，不断震开周围的敌人', trait: '舰体更结实，生命 +25' },
	{ weapon: 'star', ult: '时空猫步', ultNote: '全场定住四秒，经验全吸过来', trait: '跑得更快，速度 +10%' }
];
