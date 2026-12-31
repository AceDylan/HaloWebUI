/** 小队演武: who can be hired, what they do together, whom they meet. */
export type Job = 'dev' | 'qa' | 'ops' | 'art' | 'plan';
export interface Member {
	name: string;
	cost: 1 | 2 | 3;
	job: Job;
	/** whose crew it runs with: 0 Claude, 1 Codex, 2 AGY */
	pal: 0 | 1 | 2;
	hp: number;
	hurt: number;
	/** seconds between blows */
	every: number;
	/** cells; 1 for a brawler */
	range: number;
	armor: number;
	skill: string;
	note: string;
	/** mana to cast */
	mana: number;
}
/** Pictures: static/port/squad-<n>.webp, in this order. */
export const members: Member[] = [
	{ name: '架构师', cost: 3, job: 'plan', pal: 0, hp: 620, hurt: 48, every: 1.2, range: 3, armor: 4, skill: '蓝图展开', note: '全队伤害 +25%，持续 6 秒', mana: 70 },
	{ name: '开发工程师', cost: 1, job: 'dev', pal: 0, hp: 560, hurt: 58, every: 0.95, range: 1, armor: 5, skill: '通宵冲刺', note: '对面前的敌人连砍三下', mana: 60 },
	{ name: '测试工程师', cost: 1, job: 'qa', pal: 1, hp: 430, hurt: 46, every: 0.9, range: 3, armor: 2, skill: '找到弱点', note: '标记一个敌人，它多受 35% 伤害', mana: 50 },
	{ name: '审查员', cost: 2, job: 'qa', pal: 0, hp: 820, hurt: 40, every: 1.1, range: 1, armor: 11, skill: '打回重写', note: '4 秒内把一半伤害弹回去', mana: 60 },
	{ name: '运维工程师', cost: 1, job: 'ops', pal: 1, hp: 520, hurt: 36, every: 1.05, range: 2, armor: 4, skill: '热修复', note: '给伤得最重的队友回一大口血', mana: 55 },
	{ name: '设计师', cost: 2, job: 'art', pal: 2, hp: 480, hurt: 45, every: 1, range: 3, armor: 2, skill: '改个颜色', note: '泼一片颜料，定住周围敌人 1.6 秒', mana: 75 },
	{ name: '安全专家', cost: 2, job: 'ops', pal: 1, hp: 900, hurt: 34, every: 1.15, range: 1, armor: 13, skill: '防火墙', note: '给自己和身边的队友加护盾', mana: 65 },
	{ name: '数据分析师', cost: 2, job: 'plan', pal: 1, hp: 450, hurt: 52, every: 1.05, range: 3, armor: 2, skill: '连锁图表', note: '数据在四个敌人之间弹跳', mana: 60 },
	{ name: '产品经理', cost: 3, job: 'plan', pal: 2, hp: 660, hurt: 42, every: 1.1, range: 2, armor: 5, skill: '今天就上线', note: '全队出手快四成，持续 5 秒', mana: 75 },
	{ name: '资深研究员', cost: 3, job: 'art', pal: 0, hp: 520, hurt: 60, every: 1.3, range: 4, armor: 2, skill: '理论成立', note: '在敌人最多的地方砸下一颗星', mana: 85 },
	{ name: '前端工程师', cost: 1, job: 'dev', pal: 2, hp: 440, hurt: 50, every: 0.75, range: 3, armor: 2, skill: '像素雨', note: '朝三个敌人各射一发', mana: 55 },
	{ name: '后端工程师', cost: 2, job: 'dev', pal: 2, hp: 860, hurt: 62, every: 1.3, range: 1, armor: 9, skill: '压测', note: '重击一片，伤害看自己的最大生命', mana: 70 }
];
export const jobs: Record<Job, { name: string; steps: Array<[number, string]> }> = {
	dev: { name: '开发', steps: [[2, '开发伤害 +25%'], [3, '开发伤害 +50%'], [4, '全队伤害 +45%']] },
	qa: { name: '质量', steps: [[2, '全队两成五机会暴击']] },
	ops: { name: '运维', steps: [[2, '全队每秒回 2% 生命']] },
	art: { name: '创意', steps: [[2, '技能威力 +40%']] },
	plan: { name: '规划', steps: [[2, '开场自带 30 点能量'], [3, '开场自带 55 点能量']] }
};
export const pals: Array<{ name: string; steps: Array<[number, string]> }> = [
	{ name: 'Claude 班', steps: [[2, '全队少受 12% 伤害'], [4, '全队少受 28% 伤害']] },
	{ name: 'Codex 班', steps: [[2, 'Codex 班出手快 25%'], [4, '全队出手快 40%']] },
	{ name: 'AGY 班', steps: [[2, 'AGY 班躲开两成攻击'], [4, '全队躲开三成攻击']] }
];

export const SHOP_SIZE = 5;
export const BENCH = 8;
export const COLS = 5;
/** my rows; the other side has as many */
export const ROWS = 3;
export const STAR_MOST = 3;
export const REROLL = 1;
export const XP_COST = 4;
export const ROUNDS = 15;
export const LIVES = 3;
export const LEVEL_MAX = 8;
/** xp from this level to the next */
export const xpFor = (level: number) => [0, 0, 0, 4, 8, 14, 22, 32][level] ?? Infinity;
/** odds of a one-, two- and three-coin member in the shop, by level */
export const odds = (level: number): [number, number, number] => ([[1, 0, 0], [1, 0, 0], [1, 0, 0], [0.75, 0.25, 0], [0.58, 0.34, 0.08], [0.42, 0.42, 0.16], [0.3, 0.45, 0.25], [0.2, 0.45, 0.35], [0.12, 0.43, 0.45]] as Array<[number, number, number]>)[level];
export const starUp = (star: number) => Math.pow(1.85, star - 1);

export interface Enemy {
	/** foe-<k>.webp, or boss-<k> */
	k: number;
	boss: boolean;
	hp: number;
	hurt: number;
	every: number;
	range: number;
	x: number;
	y: number;
}
