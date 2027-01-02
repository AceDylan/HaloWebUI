/** 小队演武: who can be hired, what they do together, whom they meet. */
export type Job = 'dev' | 'qa' | 'ops' | 'art' | 'plan';
export interface Member {
	name: string;
	cost: 1 | 2 | 3 | 4;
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
	{ name: '后端工程师', cost: 2, job: 'dev', pal: 2, hp: 860, hurt: 62, every: 1.3, range: 1, armor: 9, skill: '压测', note: '重击一片，伤害看自己的最大生命', mana: 70 },
	{ name: '捉虫少年', cost: 1, job: 'qa', pal: 2, hp: 540, hurt: 42, every: 1, range: 1, armor: 5, skill: '一网打尽', note: '网住身边一片敌人 1.2 秒', mana: 60 },
	{ name: '档案员', cost: 2, job: 'plan', pal: 0, hp: 470, hurt: 44, every: 1.05, range: 3, armor: 3, skill: '翻旧账', note: '找出打人最狠的敌人重重砸一下，再记上弱点', mana: 60 },
	{ name: '黑客', cost: 3, job: 'dev', pal: 1, hp: 500, hurt: 66, every: 0.9, range: 3, armor: 2, skill: '后门程序', note: '直取血最少的敌人，打倒了能量立刻回满', mana: 65 },
	{ name: '厨师机器人', cost: 2, job: 'ops', pal: 2, hp: 840, hurt: 38, every: 1.15, range: 1, armor: 9, skill: '加餐', note: '全队一起回血', mana: 70 },
	{ name: '翻译搭档', cost: 2, job: 'art', pal: 1, hp: 490, hurt: 46, every: 0.95, range: 3, armor: 2, skill: '两种说法', note: '同时说服两个敌人：受伤，并愣住一会儿', mana: 60 },
	{ name: '实习生', cost: 1, job: 'dev', pal: 1, hp: 600, hurt: 52, every: 1, range: 1, armor: 5, skill: '第三杯咖啡', note: '自己出手快四成，还有一层护盾', mana: 50 },
	{ name: '吟游乐手', cost: 4, job: 'art', pal: 2, hp: 640, hurt: 56, every: 1, range: 3, armor: 5, skill: '安可', note: '全队伤害和出手一起提高，队友各得 20 点能量', mana: 85 },
	{ name: '老巫师', cost: 4, job: 'plan', pal: 0, hp: 680, hurt: 70, every: 1.25, range: 4, armor: 5, skill: '从前的代码', note: '砸中所有敌人，人人都带上弱点', mana: 90 }
];
/** A member who won fights with you is the better for it: +3.5% life and damage a level. */
export const BOND_STEPS = [3, 12, 30, 60, 110, 180, 280, 420, 600, 850, 1200, 1700, 2400, 3300, 4500];
export const bondLevel = (won: number) => BOND_STEPS.filter((n) => won >= n).length;
export const bondBonus = (level: number) => level * 0.035;
export const jobs: Record<Job, { name: string; steps: Array<[number, string]> }> = {
	dev: { name: '开发', steps: [[2, '开发伤害 +25%'], [3, '开发伤害 +50%'], [4, '全队伤害 +45%'], [5, '全队伤害 +80%']] },
	qa: { name: '质量', steps: [[2, '全队两成五机会暴击'], [3, '全队四成机会暴击']] },
	ops: { name: '运维', steps: [[2, '全队每秒回 2% 生命'], [3, '全队每秒回 3.5% 生命']] },
	art: { name: '创意', steps: [[2, '技能威力 +40%'], [3, '技能威力 +70%'], [4, '技能威力翻倍']] },
	plan: { name: '规划', steps: [[2, '开场自带 30 点能量'], [3, '开场自带 55 点能量'], [5, '开场能量全满']] }
};
export const pals: Array<{ name: string; steps: Array<[number, string]> }> = [
	{ name: 'Claude 班', steps: [[2, '全队少受 12% 伤害'], [4, '全队少受 28% 伤害'], [6, '全队少受 42% 伤害']] },
	{ name: 'Codex 班', steps: [[2, 'Codex 班出手快 25%'], [4, '全队出手快 40%'], [6, '全队出手快 65%']] },
	{ name: 'AGY 班', steps: [[2, 'AGY 班躲开两成攻击'], [4, '全队躲开三成攻击'], [6, '全队躲开四成五攻击']] }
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
export const LEVEL_MAX = 9;
/** xp from this level to the next */
export const xpFor = (level: number) => [0, 0, 0, 4, 8, 14, 22, 32, 46][level] ?? Infinity;
/** odds of a one-, two-, three- and four-coin member in the shop, by level */
export const odds = (level: number): number[] => [[1, 0, 0, 0], [1, 0, 0, 0], [1, 0, 0, 0], [0.75, 0.25, 0, 0], [0.58, 0.34, 0.08, 0], [0.42, 0.42, 0.16, 0], [0.3, 0.45, 0.23, 0.02], [0.2, 0.42, 0.32, 0.06], [0.14, 0.36, 0.38, 0.12], [0.08, 0.3, 0.4, 0.22]][level];

/** Ranks: beat the fifteen rounds of one and the next opens. */
export const ranks = ['青铜', '白银', '黄金', '铂金', '钻石', '星耀', '宗师', '王者', '传说', '巅峰'].map((name, i) => ({ name, foe: Math.pow(1.11, i), pay: 1 + i * 0.4, more: Math.floor(i / 4) }));
export const rankOf = (rank: number) => ranks[Math.max(0, Math.min(ranks.length - 1, rank - 1))];

export type RuneId = 'might' | 'vigor' | 'haste' | 'armor' | 'spark' | 'spell' | 'crit' | 'leech' | 'shield' | 'fury' | 'rookie' | 'elite' | 'giant' | 'bounty' | 'school' | 'room';
/** One of three after rounds 2, 6 and 11, and every fifth in the endless part. */
export const runes: Array<{ id: RuneId; name: string; note: string; art: string }> = [
	{ id: 'might', name: '锋芒', note: '全队伤害 +18%', art: 'icon-sword' },
	{ id: 'vigor', name: '强健', note: '全队生命 +20%', art: 'icon-heart' },
	{ id: 'haste', name: '疾风', note: '全队出手快 15%', art: 'icon-turn' },
	{ id: 'armor', name: '重甲', note: '全队护甲 +9', art: 'icon-armor' },
	{ id: 'spark', name: '预热', note: '全队开场多 25 点能量', art: 'icon-battery' },
	{ id: 'spell', name: '灵感', note: '技能威力 +30%', art: 'icon-bolt' },
	{ id: 'crit', name: '鹰眼', note: '暴击机会多 15%', art: 'icon-mirror' },
	{ id: 'leech', name: '回味', note: '打出去的伤害有 12% 变成自己的血', art: 'icon-bubble' },
	{ id: 'shield', name: '开场白', note: '开打时每人有一层两成生命的护盾', art: 'icon-shield' },
	{ id: 'fury', name: '以少胜多', note: '人数不比对面多时，伤害 +28%', art: 'icon-comet' },
	{ id: 'rookie', name: '新人王', note: '一星队员的生命和伤害 +35%', art: 'icon-clover' },
	{ id: 'elite', name: '老班底', note: '三星队员的生命和伤害 +35%', art: 'icon-star' },
	{ id: 'giant', name: '屠龙手', note: '打首领伤害 +45%', art: 'icon-hammer' },
	{ id: 'bounty', name: '赞助商', note: '每轮多 2 金币，现在先给 4', art: 'icon-coin' },
	{ id: 'school', name: '夏令营', note: '马上得 10 点经验', art: 'icon-book' },
	{ id: 'room', name: '加一把椅子', note: '能多上场一个人', art: 'icon-table' }
];
export const RUNE_ROUNDS = [2, 6, 11];
export const starUp = (star: number) => Math.pow(1.85, star - 1);

/** 工作台装备: HaloWebUI-inspired tools dropped on milestone wins & gifted from today's real work. */
export type SquadToolId = 'context' | 'search' | 'review' | 'answer' | 'router' | 'retry' | 'wrench' | 'vault';
export interface SquadTool {
	id: SquadToolId;
	name: string;
	art: string;
	note: string;
	source: string;
}
export const TOOL_SLOTS = 2;
export const TOOL_BAG_MAX = 6;
export const TOOL_DROP_ROUNDS = [3, 5, 8, 10, 12];
export const squadTools: readonly SquadTool[] = [
	{ id: 'context', name: '上下文扩容器', art: 'icon-battery', note: '生命 +28%，开场得 18% 最大生命护盾', source: '长对话续航' },
	{ id: 'search', name: '联网搜索雷达', art: 'icon-orb', note: '射程 +1 格，攻速 +18%', source: '联网与出图' },
	{ id: 'review', name: '代码审查镜', art: 'icon-mirror', note: '伤害 +22%，暴击率 +20%', source: '讨论与复核' },
	{ id: 'answer', name: '精答思维链', art: 'icon-book', note: '开场能量 +35，技能威力 +30%', source: '精答研究' },
	{ id: 'router', name: '自动路由芯片', art: 'icon-bolt', note: '攻速 +28%，普攻额外回 5 点能量', source: '自动分流' },
	{ id: 'retry', name: '重试护盾舱', art: 'icon-shield', note: '护甲 +10，每秒回复 2.5% 最大生命', source: '稳定兜底' },
	{ id: 'wrench', name: '并行工单扳手', art: 'icon-hammer', note: '伤害 +18%，击倒敌人回 30 点能量', source: '后台任务' },
	{ id: 'vault', name: '知识库图谱', art: 'icon-chest', note: '生命 +15%，释放技能标记目标弱点', source: '文件与知识库' }
];
export const toolOf = (id: SquadToolId) => squadTools.find((t) => t.id === id)!;

/** Gift 1 starting HaloWebUI tool matching today's real work (null when nothing done today yet). */
export function starterToolOf(input: {
	asks?: number;
	tasks?: number;
	runningTasks?: number;
	discussions?: number;
	papers?: number;
	draws?: number;
}): SquadTool | null {
	if ((input.asks ?? 0) > 0) return toolOf('answer');
	if ((input.runningTasks ?? 0) > 0 || (input.tasks ?? 0) > 0) return toolOf('wrench');
	if ((input.discussions ?? 0) > 0) return toolOf('review');
	if ((input.papers ?? 0) > 0) return toolOf('vault');
	if ((input.draws ?? 0) > 0) return toolOf('search');
	return null;
}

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
