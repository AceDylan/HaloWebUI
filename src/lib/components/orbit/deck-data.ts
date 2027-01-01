/**
 * 星牌秘境: a climb through three worlds with a deck that grows on the way. Everything of it that is a
 * table: cards, treasures, foes, partners, what lasts from one climb to the next. No DOM here.
 * The rules are in deck-engine.ts. What a card says is made from what it does, so the two agree.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import type { HeroId } from './heroes';
import { num } from './save';
import { styles, type StyleId } from './styles';

// ---- what sticks to somebody ----
export type StatusId =
	| 'str' | 'dex' | 'vul' | 'weak' | 'burn' | 'thorns' | 'regen' | 'scale' | 'dodge' | 'stun'
	| 'focus' | 'echo' | 'life' | 'scribe' | 'margin' | 'ritual' | 'keep' | 'hive' | 'twice' | 'dartup' | 'toxin' | 'more';
export interface StatusKind {
	name: string;
	icon: string;
	bad?: true;
	about: (n: number) => string;
}
export const statuses: Record<StatusId, StatusKind> = {
	str: { name: '力量', icon: 'icon-sword', about: (n) => `每次攻击多 ${n} 点伤害` },
	dex: { name: '敏捷', icon: 'icon-boot', about: (n) => `每次格挡多 ${n} 点` },
	vul: { name: '破绽', icon: 'icon-glass', bad: true, about: (n) => `受到的攻击伤害多一半，还剩 ${n} 回合` },
	weak: { name: '乏力', icon: 'icon-bubble', bad: true, about: (n) => `攻击伤害少四分之一，还剩 ${n} 回合` },
	burn: { name: '星尘', icon: 'icon-comet', bad: true, about: (n) => `回合开始时掉 ${n} 点生命（无视格挡），然后减一层` },
	thorns: { name: '反刺', icon: 'icon-star', about: (n) => `每被打一下，还对方 ${n} 点` },
	regen: { name: '回复', icon: 'icon-heart', about: (n) => `回合结束时回 ${n} 点生命` },
	scale: { name: '鳞甲', icon: 'icon-armor', about: (n) => `回合结束时得 ${n} 点格挡` },
	dodge: { name: '闪避', icon: 'icon-clover', about: (n) => `完全躲开接下来 ${n} 下攻击` },
	stun: { name: '定住', icon: 'icon-orb', bad: true, about: () => '下回合不能行动' },
	focus: { name: '校准', icon: 'icon-laser', about: (n) => `每座炮台的效果多 ${n} 点` },
	echo: { name: '分身', icon: 'icon-mirror', about: (n) => `接下来 ${n} 张攻击牌打两遍` },
	life: { name: '九条命', icon: 'icon-heart', about: (n) => `倒下时站起来 ${n} 次，留 25 点生命` },
	scribe: { name: '连载中', icon: 'icon-book', about: (n) => `每回合开始得 ${n} 页书` },
	margin: { name: '博闻强识', icon: 'icon-paper', about: (n) => `每得一页书，得 ${n} 点格挡` },
	ritual: { name: '越战越勇', icon: 'icon-sword', about: (n) => `每回合开始得 ${n} 点力量` },
	keep: { name: '移动要塞', icon: 'icon-shield', about: () => '格挡不再每回合清空' },
	hive: { name: '蜂巢工厂', icon: 'icon-box', about: (n) => `每回合开始架 ${n} 座激光炮台` },
	twice: { name: '超频', icon: 'icon-bolt', about: (n) => `回合结束时炮台多开火 ${n} 轮` },
	dartup: { name: '暗器大师', icon: 'icon-star', about: (n) => `星镖多 ${n} 点伤害` },
	toxin: { name: '毒理学', icon: 'icon-bubble', about: (n) => `每打一张攻击牌，给目标 ${n} 层星尘` },
	more: { name: '好奇心', icon: 'icon-map', about: (n) => `每回合多抽 ${n} 张牌` }
};
export type St = Partial<Record<StatusId, number>>;

// ---- turrets ----
export type TurretId = 'laser' | 'shield' | 'tesla' | 'repair';
export const turrets: Record<TurretId, { name: string; art: string; n: number; about: (n: number) => string }> = {
	laser: { name: '激光炮台', art: 'part-laser', n: 4, about: (n) => `打一个敌人 ${n} 点` },
	shield: { name: '护盾炮台', art: 'part-shield', n: 3, about: (n) => `给你 ${n} 点格挡` },
	tesla: { name: '电塔', art: 'tower-tesla', n: 3, about: (n) => `打所有敌人 ${n} 点` },
	repair: { name: '维修臂', art: 'part-repair', n: 1, about: (n) => `回 ${n} 点生命` }
};
export const SLOTS = 4;

// ---- cards ----
export type Fx =
	| { hit: number; times?: number; all?: true; random?: true; per?: 'page' | 'played' | 'block'; spend?: true; hurtMore?: 'burn' }
	| { block: number; per?: 'page' }
	| { draw: number }
	| { energy: number }
	| { page: number }
	| { pages: 'double' }
	| { turret: TurretId; n?: number }
	| { fire: number }
	| { tear: number }
	| { me: StatusId; n: number }
	| { foe: StatusId; n: number; all?: true }
	| { heal: number }
	| { lose: number }
	| { gold: number }
	| { add: string; n: number; to: 'hand' | 'pile' }
	| { copy: number }
	| { redraw: number }
	| { cleanse: true }
	| { later: { draw?: number; energy?: number } }
	| { boil: number }
	| { pop: number };
export type CardKind = 'attack' | 'skill' | 'power' | 'curse';
/** 0 Claude, 1 Codex, 2 AGY, 3 everybody, 4 what is never offered */
export type Owner = 0 | 1 | 2 | 3 | 4;
export interface Card {
	id: string;
	name: string;
	by: Owner;
	kind: CardKind;
	/** 0 the one everybody starts with · 1 普通 · 2 稀有 · 3 史诗 */
	rare: 0 | 1 | 2 | 3;
	/** −1: cannot be played */
	cost: number;
	fx: Fx[];
	up: { cost?: number; fx?: Fx[]; gone?: boolean; first?: boolean };
	/** leaves the fight once played */
	gone?: boolean;
	/** always in the first hand */
	first?: boolean;
	/** hero level (for everybody's: all levels together) it takes */
	at?: number;
}
type More = Pick<Card, 'gone' | 'first' | 'at'>;
const row =
	(by: Owner) =>
	(id: string, name: string, kind: CardKind, rare: Card['rare'], cost: number, fx: Fx[], up: Card['up'], more: More = {}): Card => ({ id, name, by, kind, rare, cost, fx, up, ...more });
const [c, x, a, n, z] = [row(0), row(1), row(2), row(3), row(4)];

/** Pictures: static/port/dk-<id>.webp */
export const cards: Card[] = [
	// Claude: pages pile up, then a last chapter spends them
	c('c-slash', '翻页斩', 'attack', 0, 1, [{ hit: 6 }], { fx: [{ hit: 9 }] }),
	c('c-guard', '合上书', 'skill', 0, 1, [{ block: 5 }], { fx: [{ block: 8 }] }),
	c('c-note', '记一笔', 'skill', 0, 0, [{ page: 1 }, { draw: 1 }], { fx: [{ page: 2 }, { draw: 1 }] }),
	c('c-open', '开篇', 'attack', 0, 2, [{ hit: 8 }, { foe: 'vul', n: 2 }], { fx: [{ hit: 10 }, { foe: 'vul', n: 3 }] }),
	c('c-dual', '双页飞刃', 'attack', 1, 1, [{ hit: 5, times: 2 }], { fx: [{ hit: 7, times: 2 }] }),
	c('c-margin', '批注', 'attack', 1, 1, [{ hit: 7 }, { page: 1 }], { fx: [{ hit: 10 }, { page: 1 }] }),
	c('c-corner', '折角', 'attack', 1, 0, [{ hit: 3 }, { page: 1 }], { fx: [{ hit: 6 }, { page: 1 }] }),
	c('c-spine', '书脊重击', 'attack', 1, 2, [{ hit: 15 }, { foe: 'vul', n: 2 }], { fx: [{ hit: 20 }, { foe: 'vul', n: 2 }] }),
	c('c-speed', '速读', 'skill', 1, 1, [{ draw: 2 }, { page: 1 }], { fx: [{ draw: 3 }, { page: 1 }] }),
	c('c-bookmark', '书签', 'skill', 1, 1, [{ block: 7 }, { page: 1 }], { fx: [{ block: 9 }, { page: 2 }] }),
	c('c-tome', '厚书垫背', 'skill', 1, 2, [{ block: 15 }], { fx: [{ block: 20 }] }),
	c('c-serial', '连环小册', 'attack', 1, 1, [{ hit: 3, per: 'played' }], { fx: [{ hit: 4, per: 'played' }] }, { at: 2 }),
	c('c-finale', '终章', 'attack', 2, 1, [{ hit: 6, per: 'page', spend: true }], { fx: [{ hit: 8, per: 'page', spend: true }] }),
	c('c-quote', '引经据典', 'skill', 2, 1, [{ page: 3 }], { fx: [{ page: 4 }, { draw: 1 }] }),
	c('c-storm', '纸风暴', 'attack', 2, 2, [{ hit: 4, times: 3, all: true }], { fx: [{ hit: 5, times: 3, all: true }] }),
	c('c-cross', '交叉引用', 'skill', 2, 0, [{ energy: 1 }, { draw: 2 }], { gone: false }, { gone: true, at: 3 }),
	c('c-ink', '墨水屏障', 'skill', 2, 1, [{ block: 3, per: 'page' }], { fx: [{ block: 4, per: 'page' }] }),
	c('c-fix', '勘误', 'skill', 2, 1, [{ block: 6 }, { foe: 'weak', n: 2 }], { fx: [{ block: 9 }, { foe: 'weak', n: 3 }] }, { at: 4 }),
	c('c-long', '长篇大论', 'power', 2, 1, [{ me: 'scribe', n: 1 }], { fx: [{ me: 'scribe', n: 2 }] }),
	c('c-owl', '博闻强识', 'power', 2, 1, [{ me: 'margin', n: 2 }], { fx: [{ me: 'margin', n: 3 }] }, { at: 6 }),
	c('c-recite', '大声朗读', 'power', 2, 1, [{ me: 'str', n: 2 }], { fx: [{ me: 'str', n: 3 }] }, { at: 5 }),
	c('c-sea', '千页花海', 'attack', 3, 2, [{ hit: 3, random: true, per: 'page' }, { hit: 3, random: true, times: 3 }], { fx: [{ hit: 4, random: true, per: 'page' }, { hit: 4, random: true, times: 3 }] }, { at: 8 }),
	c('c-tbc', '未完待续', 'skill', 3, 1, [{ pages: 'double' }], { cost: 0 }, { gone: true }),
	c('c-spark', '灵感迸发', 'skill', 3, 0, [{ energy: 2 }, { draw: 2 }], { fx: [{ energy: 2 }, { draw: 4 }] }, { gone: true, at: 10 }),
	c('c-crown', '知识就是力量', 'power', 3, 2, [{ me: 'ritual', n: 1 }, { me: 'scribe', n: 1 }], { cost: 1 }, { at: 12 }),
	c('c-seal', '定稿', 'attack', 3, 2, [{ hit: 8, per: 'page', all: true, spend: true }], { fx: [{ hit: 11, per: 'page', all: true, spend: true }] }),

	// Codex: turrets that shoot by themselves, and a thick skin
	x('x-wrench', '扳手敲击', 'attack', 0, 1, [{ hit: 6 }], { fx: [{ hit: 9 }] }),
	x('x-weld', '焊接护板', 'skill', 0, 1, [{ block: 5 }], { fx: [{ block: 8 }] }),
	x('x-laser', '架设激光', 'skill', 0, 1, [{ turret: 'laser' }], { fx: [{ turret: 'laser' }, { block: 5 }] }),
	x('x-overload', '过载', 'skill', 0, 1, [{ fire: 1 }], { cost: 0 }),
	x('x-rivet', '铆钉枪', 'attack', 1, 1, [{ hit: 3, times: 3 }], { fx: [{ hit: 4, times: 3 }] }),
	x('x-plate', '装甲板', 'skill', 1, 1, [{ block: 8 }], { fx: [{ block: 11 }] }),
	x('x-shield', '架设护盾', 'skill', 1, 1, [{ turret: 'shield' }, { block: 3 }], { fx: [{ turret: 'shield' }, { block: 7 }] }),
	x('x-drill', '钻头突进', 'attack', 1, 1, [{ hit: 9 }], { fx: [{ hit: 13 }] }),
	x('x-gear', '拆解', 'attack', 1, 0, [{ hit: 4 }, { draw: 1 }], { fx: [{ hit: 7 }, { draw: 1 }] }, { gone: true }),
	x('x-scrap', '回收零件', 'skill', 1, 1, [{ block: 6 }, { draw: 1 }], { fx: [{ block: 9 }, { draw: 1 }] }),
	x('x-twin', '双联炮座', 'skill', 1, 2, [{ turret: 'laser', n: 2 }], { fx: [{ turret: 'laser', n: 2 }, { fire: 1 }] }, { at: 2 }),
	x('x-arc', '电弧焊', 'attack', 1, 1, [{ hit: 7 }, { foe: 'weak', n: 1 }], { fx: [{ hit: 9 }, { foe: 'weak', n: 2 }] }),
	x('x-tesla', '架设电塔', 'skill', 2, 1, [{ turret: 'tesla' }], { fx: [{ turret: 'tesla' }, { fire: 1 }] }),
	x('x-arm', '架设维修臂', 'skill', 2, 1, [{ turret: 'repair' }, { block: 5 }], { fx: [{ turret: 'repair' }, { block: 9 }] }, { gone: true, at: 4 }),
	x('x-scope', '校准', 'power', 2, 1, [{ me: 'focus', n: 1 }], { fx: [{ me: 'focus', n: 2 }] }),
	x('x-salvo', '全弹发射', 'skill', 2, 2, [{ fire: 2 }], { fx: [{ fire: 3 }] }),
	x('x-spike', '反应装甲', 'skill', 2, 1, [{ block: 7 }, { me: 'thorns', n: 2 }], { fx: [{ block: 9 }, { me: 'thorns', n: 4 }] }, { at: 3 }),
	x('x-ram', '铁头冲撞', 'attack', 2, 1, [{ hit: 1, per: 'block' }], { cost: 0 }),
	x('x-scale', '龙鳞', 'power', 2, 1, [{ me: 'scale', n: 3 }], { fx: [{ me: 'scale', n: 5 }] }, { at: 5 }),
	x('x-power', '应急电源', 'skill', 2, 0, [{ energy: 2 }], { fx: [{ energy: 2 }, { draw: 2 }] }, { gone: true }),
	x('x-blue', '蓝图', 'skill', 2, 1, [{ draw: 2 }, { later: { energy: 1 } }], { fx: [{ draw: 3 }, { later: { energy: 1 } }] }, { at: 6 }),
	x('x-fort', '移动要塞', 'power', 3, 3, [{ me: 'keep', n: 1 }], { cost: 2 }, { at: 8 }),
	x('x-hive', '蜂巢工厂', 'power', 3, 2, [{ me: 'hive', n: 1 }], { cost: 1 }),
	x('x-breath', '龙息炮', 'attack', 3, 3, [{ hit: 24, all: true }], { fx: [{ hit: 34, all: true }] }),
	x('x-gauge', '超频', 'power', 3, 3, [{ me: 'twice', n: 1 }], { cost: 2 }, { at: 12 }),
	x('x-tear', '拆东补西', 'attack', 3, 1, [{ tear: 10 }], { fx: [{ tear: 15 }] }, { at: 10 }),

	// AGY: stardust that eats away, and a handful of free little cards
	a('a-claw', '猫爪', 'attack', 0, 1, [{ hit: 6 }], { fx: [{ hit: 9 }] }),
	a('a-dodge', '侧身', 'skill', 0, 1, [{ block: 5 }], { fx: [{ block: 8 }] }),
	a('a-dust', '撒星尘', 'skill', 0, 1, [{ foe: 'burn', n: 4 }], { fx: [{ foe: 'burn', n: 6 }] }),
	a('a-step', '猫步', 'attack', 0, 0, [{ hit: 3 }, { draw: 1 }], { fx: [{ hit: 5 }, { draw: 1 }] }),
	a('a-dart', '星镖', 'attack', 1, 0, [{ hit: 4 }], { fx: [{ hit: 7 }] }, { gone: true }),
	a('a-tail', '尾巴扫', 'attack', 1, 1, [{ hit: 7, all: true }], { fx: [{ hit: 10, all: true }] }),
	a('a-exhale', '星尘吐息', 'attack', 1, 1, [{ hit: 4 }, { foe: 'burn', n: 4 }], { fx: [{ hit: 5 }, { foe: 'burn', n: 6 }] }),
	a('a-flip', '后空翻', 'skill', 1, 1, [{ block: 6 }, { draw: 1 }], { fx: [{ block: 9 }, { draw: 1 }] }),
	a('a-scope', '望远镜', 'skill', 1, 0, [{ draw: 2 }], { fx: [{ draw: 3 }] }, { gone: true }),
	a('a-scratch', '连环挠', 'attack', 1, 1, [{ hit: 3, times: 3 }], { fx: [{ hit: 4, times: 3 }] }),
	a('a-shadow', '藏进影子', 'skill', 1, 1, [{ block: 7 }, { add: 'a-dart', n: 1, to: 'hand' }], { fx: [{ block: 8 }, { add: 'a-dart', n: 2, to: 'hand' }] }, { at: 2 }),
	a('a-candy', '偷一颗糖', 'attack', 1, 1, [{ hit: 7 }, { gold: 8 }], { fx: [{ hit: 10 }, { gold: 14 }] }, { gone: true }),
	a('a-cloud', '星尘云', 'skill', 2, 1, [{ foe: 'burn', n: 4, all: true }], { fx: [{ foe: 'burn', n: 6, all: true }] }),
	a('a-tube', '催化', 'skill', 2, 1, [{ boil: 2 }], { fx: [{ boil: 3 }] }, { gone: true }),
	a('a-triple', '三连星镖', 'skill', 2, 1, [{ add: 'a-dart', n: 3, to: 'hand' }], { fx: [{ add: 'a-dart', n: 4, to: 'hand' }] }),
	a('a-fan', '暗器大师', 'power', 2, 1, [{ me: 'dartup', n: 3 }], { fx: [{ me: 'dartup', n: 5 }] }, { at: 4 }),
	a('a-sense', '第六感', 'skill', 2, 1, [{ me: 'dodge', n: 1 }, { block: 3 }], { fx: [{ me: 'dodge', n: 1 }, { block: 7 }] }, { gone: true, at: 3 }),
	a('a-toxin', '毒理学', 'power', 2, 1, [{ me: 'toxin', n: 1 }], { fx: [{ me: 'toxin', n: 2 }] }, { at: 6 }),
	a('a-curious', '好奇心', 'power', 2, 1, [{ me: 'more', n: 1 }], { cost: 0 }),
	a('a-leap', '致命一跃', 'attack', 2, 2, [{ hit: 12, hurtMore: 'burn' }], { fx: [{ hit: 16, hurtMore: 'burn' }] }),
	a('a-orbit', '星轨', 'attack', 2, 1, [{ hit: 4, per: 'played' }], { fx: [{ hit: 5, per: 'played' }] }, { at: 5 }),
	a('a-meteor', '流星雨', 'attack', 3, 3, [{ hit: 4, times: 8, random: true }], { fx: [{ hit: 5, times: 9, random: true }] }),
	a('a-nine', '九条命', 'power', 3, 2, [{ me: 'life', n: 1 }], { cost: 1 }, { at: 10 }),
	a('a-clock', '时空猫步', 'skill', 3, 3, [{ foe: 'stun', n: 1, all: true }], { cost: 2 }, { gone: true, at: 12 }),
	a('a-hole', '黑洞', 'skill', 3, 2, [{ pop: 1 }], { fx: [{ pop: 2 }] }, { at: 8 }),
	a('a-twin', '幻影', 'skill', 3, 1, [{ me: 'echo', n: 2 }], { fx: [{ me: 'echo', n: 3 }] }),

	// everybody's
	n('n-breath', '深呼吸', 'skill', 1, 0, [{ energy: 1 }, { draw: 1 }], { gone: false }, { gone: true }),
	n('n-bubble', '应急护盾', 'skill', 1, 0, [{ block: 4 }], { fx: [{ block: 7 }] }),
	n('n-coffee', '咖啡', 'skill', 2, 1, [{ heal: 5 }, { later: { energy: 1 } }], { fx: [{ heal: 8 }, { later: { energy: 1 } }] }, { gone: true }),
	n('n-patch', '补丁', 'skill', 1, 1, [{ block: 7 }, { cleanse: true }], { fx: [{ block: 11 }, { cleanse: true }] }),
	n('n-reboot', '重启', 'skill', 2, 1, [{ redraw: 5 }], { cost: 0 }, { at: 6 }),
	n('n-group', '群聊', 'skill', 2, 1, [{ foe: 'weak', n: 1, all: true }, { foe: 'vul', n: 1, all: true }], { fx: [{ foe: 'weak', n: 2, all: true }, { foe: 'vul', n: 2, all: true }] }),
	n('n-fist', '全力以赴', 'attack', 2, 3, [{ hit: 28 }], { fx: [{ hit: 38 }] }),
	n('n-shoes', '长跑', 'power', 3, 2, [{ me: 'str', n: 2 }, { me: 'dex', n: 2 }], { cost: 1 }, { at: 12 }),
	n('n-rainbow', '彩虹糖', 'skill', 1, 0, [{ heal: 3 }, { draw: 1 }], { fx: [{ heal: 5 }, { draw: 1 }] }, { gone: true }),
	n('n-light', '灯塔', 'power', 3, 2, [{ me: 'regen', n: 2 }], { fx: [{ me: 'regen', n: 3 }] }, { at: 18 }),
	n('n-copy', '复制粘贴', 'skill', 3, 1, [{ copy: 1 }], { cost: 0 }, { at: 24 }),
	n('n-firework', '烟花', 'attack', 2, 2, [{ hit: 13, all: true }], { fx: [{ hit: 18, all: true }] }, { at: 9 }),
	n('n-wall', '防火墙', 'skill', 2, 2, [{ block: 13 }, { me: 'thorns', n: 2 }], { fx: [{ block: 17 }, { me: 'thorns', n: 3 }] }, { at: 15 }),
	n('n-sand', '沙漏', 'skill', 2, 0, [{ later: { draw: 2, energy: 1 } }], { fx: [{ later: { draw: 2, energy: 2 } }] }, { gone: true, at: 21 }),
	n('n-radio', '呼叫支援', 'attack', 1, 2, [{ hit: 6, times: 2 }, { block: 6 }], { fx: [{ hit: 8, times: 2 }, { block: 8 }] }, { at: 3 }),

	z('z-bug', '漏洞', 'curse', 0, -1, [], {}),
	z('z-ember', '灼伤', 'curse', 0, -1, [], {}),
	z('z-fog', '困惑', 'curse', 0, 1, [], {}, { gone: true })
];
const byId = new Map(cards.map((one) => [one.id, one]));
export const cardOf = (id: string): Card => byId.get(id) ?? cards[0];
export const rareNames = ['基础', '普通', '稀有', '史诗'];
export const rareColors = ['#d9cfe6', '#8ec9ef', '#b48cf7', '#ffb938'];
export const kindNames: Record<CardKind, string> = { attack: '攻击', skill: '技能', power: '能力', curse: '麻烦' };
export const curseNote: Record<string, string> = { 'z-bug': '打不出去，占一格手牌', 'z-ember': '回合结束还在手里，掉 2 点生命', 'z-fog': '花 1 点能量丢掉它' };

export const costOf = (card: Card, up: boolean) => (up ? (card.up.cost ?? card.cost) : card.cost);
export const fxOf = (card: Card, up: boolean) => (up ? (card.up.fx ?? card.fx) : card.fx);
export const goneOf = (card: Card, up: boolean) => (up ? (card.up.gone ?? card.gone ?? false) : (card.gone ?? false));
export const canUp = (card: Card) => Object.keys(card.up).length > 0;
/** Whether one has to say on whom. */
export const aimed = (card: Card) => card.fx.some((f) => ('hit' in f && !f.all && !f.random) || ('foe' in f && !f.all) || 'boil' in f);

/** What a card does, in words; `hit` and `block` turn a printed number into the one it comes to now. */
export function textOf(card: Card, up: boolean, hit: (n: number, id: string) => number = (v) => v, block: (n: number) => number = (v) => v): string {
	if (curseNote[card.id]) return curseNote[card.id];
	const lines = fxOf(card, up).map((f): string => {
		if ('hit' in f) {
			const dealt = `${hit(f.hit, card.id)} 点伤害`;
			if (f.per === 'block') return '按你现在的格挡造成伤害';
			const whom = f.all ? '所有敌人' : f.random ? '随机敌人' : '';
			if (f.per === 'page') return `${f.spend ? '用掉所有书页，' : ''}每页对${whom || '目标'}造成 ${dealt}`;
			if (f.per === 'played') return `本回合每打过一张牌，造成 ${dealt}（算上这张）`;
			const times = f.times ? `，打 ${f.times} 次` : '';
			return `${whom ? `对${whom}` : ''}造成 ${dealt}${times}${f.hurtMore ? '；目标身上有星尘就翻倍' : ''}`;
		}
		if ('block' in f) return f.per ? `每有一页书，得 ${block(f.block)} 点格挡` : `得 ${block(f.block)} 点格挡`;
		if ('draw' in f) return `抽 ${f.draw} 张牌`;
		if ('energy' in f) return `得 ${f.energy} 点能量`;
		if ('page' in f) return `得 ${f.page} 页书`;
		if ('pages' in f) return '书页翻倍';
		if ('turret' in f) return `架 ${f.n ?? 1} 座${turrets[f.turret].name}`;
		if ('fire' in f) return f.fire > 1 ? `所有炮台立刻开火 ${f.fire} 轮` : '所有炮台立刻开火一轮';
		if ('tear' in f) return `拆掉所有炮台，每座造成 ${hit(f.tear, card.id)} 点伤害并抽 1 张牌`;
		if ('me' in f) return f.me === 'keep' ? '格挡不再每回合清空' : f.me === 'life' ? '倒下时站起来一次，留 25 点生命' : `${statuses[f.me].name} ${f.n}`;
		if ('foe' in f) return f.foe === 'stun' ? '所有敌人下回合不能行动' : `${f.all ? '所有敌人' : '目标'}${statuses[f.foe].name} ${f.n}`;
		if ('heal' in f) return `回 ${f.heal} 点生命`;
		if ('lose' in f) return `掉 ${f.lose} 点生命`;
		if ('gold' in f) return `顺走 ${f.gold} 枚金币`;
		if ('add' in f) return `得 ${f.n} 张「${cardOf(f.add).name}」`;
		if ('copy' in f) return '复制手里随机一张牌，这回合免费';
		if ('redraw' in f) return `丢掉手牌，重抽 ${f.redraw} 张`;
		if ('cleanse' in f) return '清掉自己身上的坏状态';
		if ('later' in f) return `下回合多${[f.later.draw && `抽 ${f.later.draw} 张`, f.later.energy && ` ${f.later.energy} 点能量`].filter(Boolean).join('、')}`;
		if ('boil' in f) return `目标身上的星尘变成 ${f.boil} 倍`;
		return f.pop > 1 ? `所有敌人立刻受 ${f.pop} 次星尘伤害` : '所有敌人立刻受一次星尘伤害';
	});
	if (card.kind === 'power') return lines.map((t) => t.replace(/^(\S+) (\d+)$/, (_, name, v) => `${name} ${v}：${Object.values(statuses).find((s) => s.name === name)?.about(Number(v)) ?? ''}`)).join('；');
	if (up && card.first !== card.up.first && card.up.first) lines.push('开场必定在手');
	if (goneOf(card, up)) lines.push('用完消耗');
	return lines.join('，');
}

// ---- treasures ----
export type RelicId =
	| 'tea' | 'cushion' | 'clip' | 'sticky' | 'coin' | 'boots' | 'lens' | 'fan' | 'cactus' | 'dumb' | 'scarf' | 'apple'
	| 'metro' | 'duck' | 'umbrella' | 'battery' | 'jar' | 'ink' | 'toolbox' | 'bell' | 'mirror' | 'pillow' | 'cart' | 'key'
	| 'compass' | 'phoenix' | 'domino' | 'prism' | 'clock' | 'whale' | 'dice' | 'book' | 'sun' | 'moon' | 'anchor' | 'star';
export interface Relic {
	id: RelicId;
	name: string;
	about: string;
	/** 1 普通 · 2 稀有 · 3 史诗 · 4 from a boss */
	rare: 1 | 2 | 3 | 4;
	/** only this hero finds it */
	by?: 0 | 1 | 2;
	/** levels of all heroes together it takes */
	at?: number;
}
/** Pictures: static/port/rl-<id>.webp */
export const relics: Relic[] = [
	{ id: 'tea', name: '热茶', about: '每场打完回 5 点生命', rare: 1 },
	{ id: 'cushion', name: '坐垫', about: '开场得 8 点格挡', rare: 1 },
	{ id: 'clip', name: '大号回形针', about: '每场第一张攻击牌多 8 点伤害', rare: 1 },
	{ id: 'sticky', name: '便利贴', about: '第一回合多抽 2 张', rare: 1 },
	{ id: 'coin', name: '旧硬币', about: '打完得的金币多四成', rare: 1 },
	{ id: 'boots', name: '雨靴', about: '第一回合多 1 点能量', rare: 1 },
	{ id: 'lens', name: '放大镜', about: '开场所有敌人破绽 1', rare: 1 },
	{ id: 'fan', name: '小风扇', about: '开场所有敌人乏力 1', rare: 1 },
	{ id: 'cactus', name: '仙人掌', about: '开场得反刺 3', rare: 1, at: 4 },
	{ id: 'dumb', name: '哑铃', about: '开场得力量 1', rare: 1 },
	{ id: 'scarf', name: '围巾', about: '开场得敏捷 1', rare: 1 },
	{ id: 'apple', name: '红苹果', about: '生命上限 +10，当场回满这 10 点', rare: 1 },
	{ id: 'metro', name: '节拍器', about: '一场里每打 8 张牌，得 1 点能量', rare: 2 },
	{ id: 'duck', name: '小黄鸭', about: '一回合里每打 3 张攻击牌，得力量 1', rare: 2 },
	{ id: 'umbrella', name: '雨伞', about: '结束回合时没有格挡，就得 7 点', rare: 2 },
	{ id: 'battery', name: '充电宝', about: '没用完的能量留到下回合', rare: 2, at: 6 },
	{ id: 'jar', name: '萤火虫罐', about: '每次撒星尘多 1 层', rare: 2, by: 2 },
	{ id: 'ink', name: '墨水瓶', about: '开场就有 3 页书', rare: 2, by: 0 },
	{ id: 'toolbox', name: '工具箱', about: '开场架好 1 座激光炮台', rare: 2, by: 1 },
	{ id: 'bell', name: '猫铃铛', about: '开场手里多 2 张星镖', rare: 2, by: 2 },
	{ id: 'mirror', name: '小镜子', about: '每回合第一次挨打，少受 4 点', rare: 2 },
	{ id: 'pillow', name: '月亮枕头', about: '休息时多回 15 点', rare: 2 },
	{ id: 'cart', name: '购物车', about: '商店便宜三成', rare: 2, at: 8 },
	{ id: 'key', name: '万能钥匙', about: '宝箱里的两件都归你', rare: 2, at: 10 },
	{ id: 'compass', name: '罗盘', about: '精英和首领开场少两成生命', rare: 3, at: 14 },
	{ id: 'phoenix', name: '凤凰羽', about: '倒下时站起来，留四成生命。只有一次', rare: 3 },
	{ id: 'domino', name: '多米诺', about: '每打倒一个，其余的受 10 点伤害', rare: 3 },
	{ id: 'prism', name: '棱镜', about: '每场第一张攻击牌打两遍', rare: 3, at: 12 },
	{ id: 'clock', name: '停摆的钟', about: '第 4 回合起，每回合得力量 2', rare: 3 },
	{ id: 'whale', name: '鲸鱼玩偶', about: '生命上限 +20，当场回满这 20 点', rare: 3 },
	{ id: 'dice', name: '两颗骰子', about: '每场开始随机得一种好处，力量、敏捷、鳞甲或回复', rare: 3, at: 18 },
	{ id: 'book', name: '无字书', about: '每回合多抽 1 张', rare: 3, at: 16 },
	{ id: 'sun', name: '小太阳', about: '每回合多 1 点能量，但休息时不能回血', rare: 4 },
	{ id: 'moon', name: '小月亮', about: '每回合多 1 点能量，但少抽 1 张', rare: 4 },
	{ id: 'anchor', name: '铁锚', about: '每回合多 1 点能量，但敌人开场都有力量 1', rare: 4 },
	{ id: 'star', name: '北极星', about: '每回合多 1 点能量，但打完不再得金币', rare: 4 }
];
const relicById = new Map(relics.map((r) => [r.id, r]));
export const relicOf = (id: RelicId) => relicById.get(id)!;

// ---- what one carries to eat: the dishes of 星海餐厅 ----
export interface Snack {
	/** the picture: static/port/dish-<id>.webp */
	id: string;
	name: string;
	about: string;
	fx: Fx[];
}
export const snacks: Snack[] = [
	{ id: 'ramen', name: '星港拉面', about: '回 12 点生命', fx: [{ heal: 12 }] },
	{ id: 'cocktail', name: '日落特调', about: '得 2 点能量', fx: [{ energy: 2 }] },
	{ id: 'milktea', name: '珍珠奶茶', about: '抽 3 张牌', fx: [{ draw: 3 }] },
	{ id: 'sashimi', name: '深空刺身', about: '得力量 2', fx: [{ me: 'str', n: 2 }] },
	{ id: 'tempura', name: '流星炸虾', about: '对所有敌人造成 12 点伤害', fx: [{ hit: 12, all: true }] },
	{ id: 'sunfish', name: '日光烤鲷', about: '得 15 点格挡', fx: [{ block: 15 }] },
	{ id: 'jelly', name: '幽光果冻', about: '所有敌人星尘 5', fx: [{ foe: 'burn', n: 5, all: true }] },
	{ id: 'sundae', name: '月光圣代', about: '所有敌人破绽 2、乏力 2', fx: [{ foe: 'vul', n: 2, all: true }, { foe: 'weak', n: 2, all: true }] },
	{ id: 'hole', name: '黑洞巧克力', about: '所有敌人下回合不能行动', fx: [{ foe: 'stun', n: 1, all: true }] },
	{ id: 'sushi', name: '彩虹寿司卷', about: '接下来 2 张攻击牌打两遍', fx: [{ me: 'echo', n: 2 }] }
];
export const snackOf = (id: string) => snacks.find((s) => s.id === id)!;
export const SNACKS_MOST = 3;

// ---- foes ----
export interface Act {
	/** what it says it will do */
	name: string;
	hit?: number;
	times?: number;
	block?: number;
	/** strength for itself, or for all of them */
	str?: number;
	all?: true;
	you?: St;
	junk?: string;
	heal?: number;
	call?: number;
	/** gathers itself: the next one is a big one */
	wait?: true;
	/** blows up and is gone */
	boom?: true;
}
export type Way = 'grunt' | 'swarm' | 'brute' | 'shell' | 'witch' | 'spore' | 'medic' | 'thief' | 'bomb' | 'split';
export interface WayRow {
	hp: [number, number];
	/** how many come, when they come alone */
	n: [number, number];
	acts: Act[];
	/** the order it does them in; more than one in a place: any of those */
	order: number[][];
	st?: St;
}
export const ways: Record<Way, WayRow> = {
	grunt: { hp: [26, 32], n: [1, 2], acts: [{ name: '猛扑', hit: 8 }, { name: '摆架势', hit: 5, block: 5 }, { name: '连击', hit: 4, times: 2 }], order: [[0, 1], [2], [0, 1]] },
	swarm: { hp: [12, 16], n: [3, 3], acts: [{ name: '啄一下', hit: 4 }, { name: '乱窜', hit: 2, times: 2 }, { name: '壮胆', str: 1 }], order: [[0, 1], [0, 1], [2]] },
	brute: { hp: [44, 52], n: [1, 1], acts: [{ name: '拍一掌', hit: 8 }, { name: '蓄力', wait: true, block: 6 }, { name: '重砸', hit: 19 }], order: [[0], [1], [2]] },
	shell: { hp: [30, 36], n: [1, 2], st: { thorns: 2 }, acts: [{ name: '缩起来', block: 9 }, { name: '顶撞', hit: 8 }, { name: '滚过来', hit: 6, block: 4 }], order: [[0], [1, 2], [1]] },
	witch: { hp: [26, 30], n: [1, 2], acts: [{ name: '念叨', you: { weak: 2 } }, { name: '诅咒', hit: 5, you: { vul: 1 } }, { name: '弹一下', hit: 7 }], order: [[0, 1], [2], [1, 2]] },
	spore: { hp: [26, 32], n: [1, 2], acts: [{ name: '喷一口', you: { burn: 3 } }, { name: '撞过来', hit: 6 }, { name: '塞垃圾', hit: 3, junk: 'z-fog' }], order: [[0], [1], [2, 1]] },
	medic: { hp: [28, 34], n: [2, 2], acts: [{ name: '互相打气', str: 1, all: true }, { name: '包扎', heal: 7, all: true }, { name: '敲一下', hit: 6 }], order: [[2], [0, 1], [2]] },
	thief: { hp: [38, 44], n: [1, 1], acts: [{ name: '咬住', hit: 10 }, { name: '磨牙', str: 2, block: 5 }, { name: '吞掉', hit: 6, times: 2 }], order: [[0], [1], [2, 0]] },
	bomb: { hp: [20, 24], n: [2, 2], acts: [{ name: '滴答', wait: true, hit: 3 }, { name: '滴答滴答', wait: true }, { name: '爆炸', hit: 20, boom: true }], order: [[0], [1], [2]] },
	split: { hp: [42, 50], n: [1, 1], acts: [{ name: '黏上来', hit: 7, you: { weak: 1 } }, { name: '压扁', hit: 11 }, { name: '塞垃圾', hit: 4, junk: 'z-bug' }], order: [[0], [1, 2], [1]] }
};
/** By picture: how each world's six go about it. */
const wayOf: Record<StyleId, Way[]> = {
	space: ['grunt', 'witch', 'shell', 'split', 'swarm', 'shell', 'medic', 'grunt', 'brute', 'spore', 'bomb', 'thief'],
	quest: ['grunt', 'spore', 'shell', 'thief', 'swarm', 'brute'],
	pixel: ['split', 'bomb', 'swarm', 'shell', 'brute', 'grunt'],
	deep: ['bomb', 'witch', 'medic', 'grunt', 'swarm', 'shell'],
	academy: ['thief', 'witch', 'swarm', 'spore', 'medic', 'brute'],
	cyber: ['grunt', 'spore', 'brute', 'witch', 'swarm', 'bomb'],
	yokai: ['grunt', 'witch', 'medic', 'swarm', 'thief', 'brute'],
	toon: ['split', 'swarm', 'grunt', 'brute', 'witch', 'spore']
};
export const wayAt = (style: StyleId, i: number): Way => wayOf[style][i] ?? 'grunt';

export interface BossRow {
	hp: number;
	acts: Act[];
	order: number[][];
	st?: St;
	/** below half its life, once: it gets this */
	rage?: St;
	tip: string;
}
export const bossRows: BossRow[] = [
	{ tip: '会一直叫帮手来，先清小的', hp: 150, acts: [{ name: '叫帮手', call: 2 }, { name: '挥爪', hit: 13 }, { name: '鼓劲', str: 2, all: true, block: 8 }, { name: '连抓', hit: 5, times: 3 }], order: [[0], [1], [3], [2], [1]] },
	{ tip: '打得碎、打得多，格挡要厚', hp: 160, acts: [{ name: '八连拍', hit: 3, times: 6 }, { name: '喷墨', you: { weak: 2, vul: 2 }, block: 10 }, { name: '抽一下', hit: 15 }], order: [[0], [1], [2], [0]] },
	{ tip: '剩一半生命时会发怒', hp: 165, rage: { str: 4 }, acts: [{ name: '左头咬', hit: 11 }, { name: '右头咬', hit: 7, times: 2 }, { name: '吵架', block: 14, str: 1 }, { name: '一起咬', hit: 20 }], order: [[0], [1], [2], [3]] },
	{ tip: '会往你牌里塞垃圾，别拖太久', hp: 155, acts: [{ name: '吸一口', hit: 9, junk: 'z-bug' }, { name: '张开嘴', wait: true, block: 14 }, { name: '吞下去', hit: 27 }, { name: '吐出来', you: { burn: 5 } }], order: [[0], [3], [1], [2]] },
	{ tip: '壳上带刺，少用多段攻击', hp: 145, st: { thorns: 3, scale: 6 }, acts: [{ name: '砸拳', hit: 14 }, { name: '竖起墙', block: 18, str: 1 }, { name: '横扫', hit: 9, times: 2 }], order: [[0], [1], [2]] },
	{ tip: '每回合都更强，要打得快', hp: 150, st: { ritual: 1 }, acts: [{ name: '一刀', hit: 10 }, { name: '妖火', hit: 5, you: { burn: 4 } }, { name: '九连尾', hit: 3, times: 4 }], order: [[0], [1], [2]] }
];
const bossOf: Record<StyleId, number[]> = { space: [0, 1, 2, 3], quest: [2, 5], pixel: [4, 1], deep: [3, 4], academy: [4, 0], cyber: [4, 1], yokai: [2, 5], toon: [3, 0] };
export const bossAt = (style: StyleId, i: number) => bossRows[bossOf[style][i] ?? 0];
export const bossCount = (style: StyleId) => bossOf[style].length;
export const worldIds = styles.map((s) => s.id);

/** What an elite has on top: one of these, from 危险 14 on two. */
export const affixes: Array<{ name: string; st: St }> = [
	{ name: '狂怒', st: { ritual: 1 } },
	{ name: '硬壳', st: { scale: 6 } },
	{ name: '带刺', st: { thorns: 3 } },
	{ name: '不死', st: { regen: 5 } }
];

// ---- 危险等级 ----
export const HEAT_MAX = 20;
/** Each adds to those before it. */
export const heats = [
	'精英更多', '敌人伤害 +8%', '精英生命 +15%', '首领生命 +15%', '休息少回三成', '开局带一个「漏洞」', '敌人生命 +8%', '金币少两成', '敌人伤害再 +8%', '首领伤害 +12%',
	'便当只能带两份', '开局生命少一成', '商店贵两成', '精英多一种本事', '敌人生命再 +10%', '敌人开场力量 1', '升好级的牌不再出现在奖励里', '首领自带鳞甲 4', '敌人伤害再 +10%', '最后的首领来两个'
];

// ---- 每日秘境: two of these, the same for the day ----
export type TwistId = 'rich' | 'glass' | 'horde' | 'library' | 'hungry' | 'elite' | 'gifted' | 'thin';
export const twists: Array<{ id: TwistId; name: string; about: string }> = [
	{ id: 'rich', name: '满袋金币', about: '开局 300 金币' },
	{ id: 'glass', name: '玻璃大炮', about: '开场力量 3，生命上限少三成' },
	{ id: 'horde', name: '敌人更硬', about: '敌人生命 +25%，每回合多 1 点能量' },
	{ id: 'library', name: '大图书馆', about: '每回合多抽 2 张，奖励只有 2 选 1' },
	{ id: 'hungry', name: '便当满满', about: '开局带满便当，每场都掉' },
	{ id: 'elite', name: '强敌云集', about: '精英翻倍' },
	{ id: 'gifted', name: '天降宝物', about: '开局三件宝物' },
	{ id: 'thin', name: '轻装上阵', about: '开局只有 6 张牌' }
];

// ---- what lasts ----
export const START_DECK: string[][] = [
	[...Array(4).fill('c-slash'), ...Array(4).fill('c-guard'), 'c-note', 'c-open'],
	[...Array(4).fill('x-wrench'), ...Array(4).fill('x-weld'), 'x-laser', 'x-overload'],
	[...Array(4).fill('a-claw'), ...Array(4).fill('a-dodge'), 'a-dust', 'a-step']
];
export const LIVES = [80, 80, 70];
export const heroNotes = ['攒书页，再用「终章」一口气打出去', '架炮台自动开火，皮也厚', '撒星尘慢慢耗，零费的小牌一串一串打'];

export const HERO_MAX = 50;
/** xp to go from this level to the next */
export const xpNeed = (level: number) => 120 + 60 * level;
export function heroLevel(save: OrbitSave, who: number): { level: number; into: number; need: number } {
	let left = num(save, `dk.xp.${who}`);
	let level = 1;
	while (level < HERO_MAX && left >= xpNeed(level)) left -= xpNeed(level++);
	return { level, into: level >= HERO_MAX ? 0 : left, need: xpNeed(level) };
}
export const allLevels = (save: OrbitSave) => [0, 1, 2].reduce((sum, who) => sum + heroLevel(save, who).level, 0);
/** From level 15 on, three more life every five levels. */
export const heroLife = (level: number) => (level >= 15 ? 3 * (1 + Math.floor((level - 15) / 5)) : 0);
export const cardOpen = (save: OrbitSave, card: Card) => !card.at || (card.by < 3 ? heroLevel(save, card.by).level : allLevels(save)) >= card.at;
export const relicOpen = (save: OrbitSave, r: Relic) => allLevels(save) >= (r.at ?? 0);

export interface Talent {
	id: string;
	name: string;
	icon: string;
	max: number;
	cost: number;
	grow: number;
	about: (n: number) => string;
}
/** 星图: bought with 碎片, for every climb from then on. */
export const talents: Talent[] = [
	{ id: 'life', name: '体魄', icon: 'icon-heart', max: 15, cost: 20, grow: 1.22, about: (v) => `生命上限 +${v * 2}` },
	{ id: 'gold', name: '盘缠', icon: 'icon-coin', max: 10, cost: 15, grow: 1.25, about: (v) => `开局多带 ${v * 15} 金币` },
	{ id: 'mend', name: '急救包', icon: 'part-repair', max: 6, cost: 40, grow: 1.5, about: (v) => `每场打完回 ${v} 点生命` },
	{ id: 'drill', name: '备课', icon: 'icon-book', max: 5, cost: 45, grow: 1.6, about: (v) => `开局随机升级 ${v} 张基础牌` },
	{ id: 'luck', name: '手气', icon: 'icon-clover', max: 10, cost: 25, grow: 1.3, about: (v) => `稀有和史诗牌多出现 ${v * 4}%` },
	{ id: 'again', name: '再看看', icon: 'icon-redraw', max: 4, cost: 50, grow: 1.7, about: (v) => `每趟能重抽 ${v} 次奖励牌` },
	{ id: 'bento', name: '打包带走', icon: 'dish-ramen', max: 2, cost: 60, grow: 2.2, about: (v) => `开局带 ${v} 份便当` },
	{ id: 'bond', name: '见面礼', icon: 'icon-chest', max: 3, cost: 90, grow: 2.2, about: (v) => `开局从 ${v + 1} 件宝物里挑一件` },
	{ id: 'sell', name: '老主顾', icon: 'icon-ticket', max: 5, cost: 40, grow: 1.5, about: (v) => `商店便宜 ${v * 4}%` },
	{ id: 'study', name: '阅历', icon: 'icon-star', max: 10, cost: 30, grow: 1.35, about: (v) => `每趟经验 +${v * 5}%` }
];
export const talentCost = (t: Talent, level: number) => Math.round(t.cost * Math.pow(t.grow, level));
export const talentOf = (save: OrbitSave, id: string) => num(save, `dk.t.${id}`);

export interface Mate {
	id: HeroId;
	cost: number;
	about: (n: number) => string;
}
export const MATE_MAX = 5;
/** 同行的伙伴: one comes along; the three who climb are not among them. */
export const mates: Mate[] = [
	{ id: 'halo', cost: 0, about: (v) => `生命上限 +${v * 4}` },
	{ id: 'deepseek', cost: 60, about: (v) => `开场得 ${3 + v * 2} 点格挡` },
	{ id: 'qwen', cost: 70, about: (v) => `每场打完回 ${v + 1} 点生命` },
	{ id: 'hermes', cost: 80, about: (v) => `打完得的金币 +${v * 12}%` },
	{ id: 'minimax', cost: 90, about: (v) => `每场第一张攻击牌多 ${v * 4} 点伤害` },
	{ id: 'glm', cost: 100, about: (v) => `开场得反刺 ${1 + Math.ceil(v / 2)}` },
	{ id: 'image', cost: 110, about: (v) => `掉便当的机会 +${v * 8}%` },
	{ id: 'jev', cost: 120, about: (v) => `商店删牌便宜 ${v * 15}%` },
	{ id: 'kimi', cost: 130, about: (v) => `休息多回 ${v * 6}% 生命` },
	{ id: 'mistral', cost: 150, about: (v) => `第一回合多抽 ${v >= 4 ? 2 : 1} 张，开场得 ${v} 点格挡` },
	{ id: 'gpt', cost: 170, about: (v) => `奖励牌多 1 张可挑，升好级的机会 +${v * 6}%` },
	{ id: 'gemini', cost: 200, about: (v) => `开场得敏捷 1${v > 1 ? `，再得 ${v * 2} 点格挡` : ''}` },
	{ id: 'grok', cost: 220, about: (v) => `开场得力量 1，打首领伤害 +${v * 4}%` }
];
export const mateOf = (id: string) => mates.find((m) => m.id === id);
export const mateLevel = (save: OrbitSave, m: Mate) => (m.cost ? num(save, `dk.m.${m.id}`) : Math.max(1, num(save, `dk.m.${m.id}`)));
export const mateCost = (m: Mate, level: number) => (level ? Math.round((m.cost || 50) * (0.6 + level * 0.7)) : m.cost);

/** 牌册: how often a card was played, and what that makes of it. */
export const MASTERY = [1, 20, 80, 250, 800];
export const masteryNames = ['没用过', '见过', '铜', '银', '金', '彩'];
export const masteryAt = (played: number) => MASTERY.filter((need) => played >= need).length;
export const masteryCoins = [0, 30, 60, 150, 400, 1200];

// ---- the yard that stood here before: what was put into it comes back, once ----
const PARTS = ['engine', 'core', 'cell', 'laser', 'missile', 'shield', 'drone', 'plate', 'wing', 'gatling', 'repair'];
const HULL_ALLOY = [0, 60, 220, 540];
export interface Refund {
	shards: number;
	alloy: number;
	parts: number;
}
export function refundOf(save: OrbitSave): Refund | null {
	if (save.own.includes('dk.refund')) return null;
	const parts = PARTS.reduce((sum, id) => sum + num(save, `part.${id}`), 0);
	const tech = [...PARTS, 'cockpit'].reduce((sum, id) => sum + (14 * num(save, `pt.${id}`) * (num(save, `pt.${id}`) + 1)) / 2, 0);
	const alloy = Math.round(tech + HULL_ALLOY[Math.min(3, num(save, 'hull'))]);
	const shards = parts * 5 + num(save, 'duel.stage') * 6;
	return shards || alloy ? { shards, alloy, parts } : null;
}
