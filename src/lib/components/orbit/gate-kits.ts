/** What each partner can do in 星门讨伐: a blow, a skill that takes a point, an ultimate that takes
 * the gathered energy, and a habit. Told to the player in `about`, so the two must say the same. */
import { advance, type Blow, atkOf, badOf, beside, charge, choose, cleanse, defOf, type Fight, foesOf, give, guard, heal, hit, hurt, lowest, roll, teamOf, type Unit, unitOf, weakOf } from './gate-engine';
import { elements, elList } from './gate-data';
import type { HeroId } from './heroes';

export interface Move {
	name: string;
	about: string;
	/** whom one points at */
	at: 'foe' | 'mate' | 'all' | 'team';
	run: (f: Fight, u: Unit, at: Unit) => void;
}
export interface Kit {
	basic: Move;
	skill: Move;
	ult: Move;
	habit: { name: string; about: string };
	start?: (f: Fight, u: Unit) => void;
	/** extra damage, in shares */
	up?: (f: Fight, u: Unit, to: Unit) => number;
	kill?: (f: Fight, u: Unit, who: Unit) => void;
	broke?: (f: Fight, u: Unit, who: Unit) => void;
	/** after any partner's move, one's own as well */
	after?: (f: Fight, me: Unit, who: Unit, kind: 'basic' | 'skill' | 'ult') => void;
	/** for when it plays by itself */
	want?: (f: Fight, u: Unit) => boolean;
	wait?: (f: Fight, u: Unit) => boolean;
	mate?: (f: Fight, u: Unit) => Unit;
}
const jab = (name: string, k = 1): Move => ({ name, about: `对一个敌人造成 ${Math.round(k * 100)}% 攻击的伤害`, at: 'foe', run: (f, u, at) => void hit(f, u, at, { k, kind: 'basic', tough: 10 }) });
const each = (f: Fight, u: Unit, blow: Blow) => foesOf(f).forEach((foe) => hit(f, u, foe, blow));
function wide(f: Fight, u: Unit, at: Unit, main: Blow, side: Blow) {
	const near = beside(f, at);
	hit(f, u, at, main);
	for (const one of near) hit(f, u, one, side);
}
function bounce(f: Fight, u: Unit, at: Unit, times: number, blow: Blow) {
	hit(f, u, at, blow);
	for (let i = 1; i < times && foesOf(f).length; i++) hit(f, u, choose(f, foesOf(f)), blow);
}
const hurtMates = (f: Fight, below: number) => teamOf(f).filter((m) => m.hp / m.max < below);
const others = (f: Fight, u: Unit) => teamOf(f).filter((m) => m !== u);
const strongest = (f: Fight, u: Unit) => [...others(f, u)].sort((a, b) => atkOf(b) * b.spd - atkOf(a) * a.spd)[0] ?? u;

export const kits: Record<HeroId, Kit> = {
	claude: {
		basic: jab('划重点'),
		skill: { name: '翻页重写', about: '主目标 200%，两侧 80%', at: 'foe', run: (f, u, at) => wide(f, u, at, { k: 2, kind: 'skill', tough: 20 }, { k: 0.8, kind: 'skill', tough: 10 }) },
		ult: { name: '长篇结案', about: '主目标 380%，其余 150%，并灼烧 2 回合', at: 'foe', run: (f, u, at) => { const rest = foesOf(f).filter((one) => one !== at); hit(f, u, at, { k: 3.8, kind: 'ult', tough: 30 }); for (const one of rest) hit(f, u, one, { k: 1.5, kind: 'ult', tough: 20 }); for (const one of foesOf(f)) give(f, one, { id: 'page', name: '灼烧', good: false, turns: 2, dot: atkOf(u) * 0.3, el: 'fire' }); } },
		habit: { name: '越写越顺', about: '每放一次战技，伤害 +8%，最多五层' },
		up: (_, u) => u.stack * 0.08,
		after: (_, me, who, kind) => { if (me === who && kind === 'skill') me.stack = Math.min(5, me.stack + 1); }
	},
	codex: {
		basic: jab('拧一扳手'),
		skill: { name: '架设炮台', about: '120% 并架起炮台 3 次行动：队友每次出手，炮台补一发 55%', at: 'foe', run: (f, u, at) => { hit(f, u, at, { k: 1.2, kind: 'skill', tough: 20 }); u.stack = 3; f.beats.push({ t: 'fx', to: u.uid, name: '炮台就位', good: true }); } },
		ult: { name: '全弹发射', about: '全体 210%，重置炮台', at: 'all', run: (f, u) => { each(f, u, { k: 2.1, kind: 'ult', tough: 20 }); u.stack = Math.max(u.stack, 3); } },
		habit: { name: '自动火力', about: '炮台打失衡的敌人时伤害 +60%' },
		after: (f, me, who, kind) => {
			if (me.stack > 0 && who !== me && kind !== 'ult' && foesOf(f).length) {
				const at = foesOf(f).find((one) => one.broken) ?? foesOf(f).find((one) => weakOf(one).includes(me.el)) ?? choose(f, foesOf(f));
				f.beats.push({ t: 'move', who: me.uid, name: '炮台', kind: 'extra', at: [at.uid] });
				hit(f, me, at, { k: at.broken ? 0.88 : 0.55, kind: 'extra', tough: 5 });
				charge(f, me, 5);
			}
			if (who === me && kind === 'basic') me.stack = Math.max(0, me.stack - 1);
		},
		want: (f, u) => u.stack === 0
	},
	agy: {
		basic: jab('猫爪'),
		skill: { name: '星尘扑击', about: '单体 250%，暴击率 +20%；打倒敌人立刻再动', at: 'foe', run: (f, u, at) => void hit(f, u, at, { k: 2.5, kind: 'skill', tough: 20, crit: 20 }) },
		ult: { name: '流星连抓', about: '随机抓 6 下，每下 95%', at: 'foe', run: (f, u, at) => bounce(f, u, at, 6, { k: 0.95, kind: 'ult', tough: 10 }) },
		habit: { name: '好奇心', about: '打倒敌人后行动大幅提前' },
		kill: (_, u) => advance(u, 0.7)
	},
	hermes: {
		basic: jab('投递'),
		skill: { name: '加急口信', about: '让一位队友几乎立刻行动，伤害 +25%', at: 'mate', run: (f, u, at) => { give(f, at, { id: 'urgent', name: '加急', good: true, turns: 2, dmg: 25 }); if (at !== u) advance(at, 0.9); } },
		ult: { name: '全员通报', about: '全队能量 +28，速度 +15%，2 回合', at: 'team', run: (f, u) => teamOf(f).forEach((m) => { if (m !== u) charge(f, m, 28); give(f, m, { id: 'notice', name: '通报', good: true, turns: 2, spd: 15 }); }) },
		habit: { name: '先到一步', about: '开场多 1 个战技点' },
		start: (f) => void f.points++,
		mate: strongest,
		want: (f) => f.points > 1
	},
	gpt: {
		basic: jab('一问一答'),
		skill: { name: '条理清楚', about: '给一位队友回 28% 生命，其余回 9%，并解除一个负面状态', at: 'mate', run: (f, u, at) => { for (const m of teamOf(f)) heal(f, u, m, u.max * (m === at ? 0.28 : 0.09) * (m.hp / m.max < 0.4 ? 1.3 : 1)); cleanse(f, at); } },
		ult: { name: '一语道破', about: '全队回 24% 生命，攻击 +25%，2 回合', at: 'team', run: (f, u) => teamOf(f).forEach((m) => { heal(f, u, m, u.max * 0.24); give(f, m, { id: 'clear', name: '想通了', good: true, turns: 2, atk: 25 }); }) },
		habit: { name: '记得住', about: '队友生命低于四成时，治疗 +30%' },
		want: (f) => hurtMates(f, 0.62).length > 0,
		wait: (f) => hurtMates(f, 0.8).length < 2
	},
	gemini: {
		basic: jab('右眼看图'),
		skill: { name: '双星和声', about: '全队暴击率 +12%，暴击伤害 +22%，3 回合', at: 'team', run: (f) => teamOf(f).forEach((m) => give(f, m, { id: 'duet', name: '和声', good: true, turns: 3, crit: 12, cdmg: 22 })) },
		ult: { name: '安可', about: '全体 130%，全队伤害 +22%，2 回合', at: 'all', run: (f, u) => { each(f, u, { k: 1.3, kind: 'ult', tough: 20 }); teamOf(f).forEach((m) => give(f, m, { id: 'encore', name: '安可', good: true, turns: 2, dmg: 22 })); } },
		habit: { name: '打拍子', about: '队友放终结技时，自己回 12 点能量' },
		after: (f, me, who, kind) => { if (kind === 'ult' && who !== me) charge(f, me, 12); },
		want: (f, u) => !u.fx.some((fx) => fx.id === 'duet' && fx.turns > 1)
	},
	deepseek: {
		basic: jab('水泡'),
		skill: { name: '深水护罩', about: '全队获得护盾，自己吸引攻击 2 回合', at: 'team', run: (f, u) => { for (const m of teamOf(f)) guard(f, u, m, u.max * 0.1 + defOf(u) * 1.5); give(f, u, { id: 'loud', name: '看这边', good: true, turns: 2, taunt: true, def: 25 }); } },
		ult: { name: '万米下潜', about: '全体 130%，六成机会冻住一回合（首领改为减速），全队再加护盾', at: 'all', run: (f, u) => { each(f, u, { k: 1.3, kind: 'ult', tough: 20 }); for (const one of foesOf(f)) if (roll(f, 0.6)) give(f, one, one.kind === 'boss' ? { id: 'deepcold', name: '减速', good: false, turns: 2, spd: -20 } : { id: 'deepcold', name: '冻结', good: false, turns: 1, stun: true }); for (const m of teamOf(f)) guard(f, u, m, u.max * 0.08 + defOf(u)); } },
		habit: { name: '沉得住气', about: '自己身上有护盾时，伤害 +25%' },
		up: (_, u) => (u.shield ? 0.25 : 0),
		want: (f, u) => u.shield < u.max * 0.1 || teamOf(f).filter((m) => m.shield > 0).length < 2
	},
	glm: {
		basic: jab('贴符'),
		skill: { name: '连珠符', about: '主目标和两侧 90%，中咒 3 回合，每回合 65%', at: 'foe', run: (f, u, at) => { const all = [at, ...beside(f, at)]; for (const one of all) { hit(f, u, one, { k: 0.9, kind: 'skill', tough: 10 }); give(f, one, { id: 'charm', name: '中咒', good: false, turns: 3, dot: atkOf(u) * 0.65 * (1 + u.elUp / 100), el: 'dark' }); } } },
		ult: { name: '一笔引爆', about: '全体 130%，立刻结算身上所有持续伤害两次', at: 'all', run: (f, u) => { each(f, u, { k: 1.3, kind: 'ult', tough: 20 }); for (const one of foesOf(f)) for (const fx of [...one.fx]) if (fx.dot) hurt(f, u, one, fx.dot * 2, fx.el ?? 'dark'); } },
		habit: { name: '符不离手', about: '中咒的敌人受到的伤害 +12%' },
		up: (_, __, to) => (to.fx.some((fx) => fx.id === 'charm') ? 0.12 : 0),
		want: (f) => f.points > 0 && foesOf(f).some((one) => !one.fx.some((fx) => fx.id === 'charm'))
	},
	kimi: {
		basic: jab('月牙'),
		skill: { name: '通读一遍', about: '主目标 170%，两侧 75%，攒一轮月相', at: 'foe', run: (f, u, at) => { wide(f, u, at, { k: 1.7, kind: 'skill', tough: 20 }, { k: 0.75, kind: 'skill', tough: 10 }); u.stack = Math.min(8, u.stack + 1); } },
		ult: { name: '满月', about: '全体 190%，每轮月相再 +12%', at: 'all', run: (f, u) => each(f, u, { k: 1.9 * (1 + u.stack * 0.12), kind: 'ult', tough: 20 }) },
		habit: { name: '越读越深', about: '每次行动攒一轮月相，每轮伤害 +6%，最多八轮' },
		up: (_, u) => u.stack * 0.06,
		after: (_, me, who, kind) => { if (me === who && kind !== 'ult') me.stack = Math.min(8, me.stack + 1); }
	},
	grok: {
		basic: jab('小斧头'),
		skill: { name: '抡圆了', about: '付出 10% 生命，单体 290%', at: 'foe', run: (f, u, at) => { u.hp = Math.max(1, Math.round(u.hp - u.max * 0.1)); f.beats.push({ t: 'heal', to: u.uid, n: 0, hp: u.hp }); hit(f, u, at, { k: 2.9, kind: 'skill', tough: 20 }); } },
		ult: { name: '大闹一场', about: '全体 250%，回复造成伤害的 15%', at: 'all', run: (f, u) => { let all = 0; for (const one of foesOf(f)) all += hit(f, u, one, { k: 2.5, kind: 'ult', tough: 20 }); heal(f, u, u, Math.min(u.max * 0.5, all * 0.15)); } },
		habit: { name: '不服气', about: '掉的血越多伤害越高，最多 +50%' },
		up: (_, u) => (1 - u.hp / u.max) * 0.5,
		want: (f, u) => f.points > 1 && u.hp / u.max > 0.35
	},
	mistral: {
		basic: jab('一阵风'),
		skill: { name: '顺风', about: '全队速度 +14%，3 回合；主目标 110%', at: 'foe', run: (f, u, at) => { hit(f, u, at, { k: 1.1, kind: 'skill', tough: 20 }); teamOf(f).forEach((m) => give(f, m, { id: 'tail', name: '顺风', good: true, turns: 3, spd: 14 })); } },
		ult: { name: '南风过境', about: '全体 190%，推迟敌人行动 25%', at: 'all', run: (f, u) => { each(f, u, { k: 1.9, kind: 'ult', tough: 20 }); foesOf(f).forEach((one) => advance(one, -0.25)); } },
		habit: { name: '轻装', about: '比敌人快的时候，伤害 +15%' },
		up: (_, u, to) => (u.spd > to.spd ? 0.15 : 0),
		want: (f, u) => !u.fx.some((fx) => fx.id === 'tail' && fx.turns > 1)
	},
	qwen: {
		basic: jab('扇风'),
		skill: { name: '徐徐道来', about: '全队每回合回 10% 生命，3 回合', at: 'team', run: (f, u) => teamOf(f).forEach((m) => give(f, m, { id: 'breeze', name: '回春', good: true, turns: 3, regen: u.max * 0.1 * (1 + u.heal / 100) })) },
		ult: { name: '开扇', about: '全队回 20% 生命，解除负面状态，防御 +35%，2 回合', at: 'team', run: (f, u) => teamOf(f).forEach((m) => { heal(f, u, m, u.max * 0.2); cleanse(f, m, 3); give(f, m, { id: 'fan', name: '开扇', good: true, turns: 2, def: 35 }); }) },
		habit: { name: '不急', about: '全队都带着「回春」时，自己伤害 +30%' },
		up: (f) => (teamOf(f).every((m) => m.fx.some((fx) => fx.id === 'breeze')) ? 0.3 : 0),
		want: (f) => teamOf(f).some((m) => !m.fx.some((fx) => fx.id === 'breeze')) && hurtMates(f, 0.85).length > 0,
		wait: (f) => hurtMates(f, 0.75).length < 2
	},
	minimax: {
		basic: jab('打板'),
		skill: { name: '再来一条', about: '随机打 4 下，每下 75%', at: 'foe', run: (f, u, at) => bounce(f, u, at, 4, { k: 0.75, kind: 'skill', tough: 8 }) },
		ult: { name: '一镜到底', about: '随机打 8 下，每下 72%，并灼烧', at: 'foe', run: (f, u, at) => { bounce(f, u, at, 8, { k: 0.72, kind: 'ult', tough: 8 }); for (const one of foesOf(f)) give(f, one, { id: 'film', name: '灼烧', good: false, turns: 2, dot: atkOf(u) * 0.3, el: 'fire' }); } },
		habit: { name: '抢镜', about: '敌人越少伤害越高：剩一个 +30%，剩两个 +15%' },
		up: (f) => [0.3, 0.15][foesOf(f).length - 1] ?? 0
	},
	jev: {
		basic: jab('敲桌子'),
		skill: { name: '当庭宣判', about: '单体 180%，目标受到的伤害 +22%，3 回合', at: 'foe', run: (f, u, at) => { hit(f, u, at, { k: 1.8, kind: 'skill', tough: 20 }); give(f, at, { id: 'verdict', name: '有罪', good: false, turns: 3, vuln: 22 }); } },
		ult: { name: '落槌', about: '单体 400%，目标每带一个负面状态再 +45%', at: 'foe', run: (f, u, at) => void hit(f, u, at, { k: 4 + Math.min(6, badOf(at)) * 0.45, kind: 'ult', tough: 30 }) },
		habit: { name: '罪证确凿', about: '对失衡的敌人伤害 +30%' },
		up: (_, __, to) => (to.broken ? 0.3 : 0),
		want: (f) => f.points > 1 || !foesOf(f).some((one) => one.fx.some((fx) => fx.id === 'verdict'))
	},
	image: {
		basic: jab('甩一笔'),
		skill: { name: '泼墨', about: '全体 95%，不管属性都能削韧', at: 'all', run: (f, u) => each(f, u, { k: 0.95, kind: 'skill', tough: 14, any: true }) },
		ult: { name: '彩虹落笔', about: '全体 200%，给每个敌人添两种弱点，3 回合', at: 'all', run: (f, u) => { each(f, u, { k: 2, kind: 'ult', tough: 20, any: true }); for (const one of foesOf(f)) for (const el of elList.filter((e) => !weakOf(one).includes(e)).slice(0, 2)) give(f, one, { id: `paint.${el}`, name: `染上${elements[el].name}`, good: false, turns: 3, weak: el }); } },
		habit: { name: '留白', about: '击破敌人时，全队各回 8 点能量' },
		broke: (f) => teamOf(f).forEach((m) => charge(f, m, 8)),
		want: (f) => f.points > 1 && foesOf(f).length > 1 || f.points > 3
	},
	halo: {
		basic: jab('递饭团'),
		skill: { name: '我来试试', about: '给一位队友护盾，攻击 +25%，2 回合', at: 'mate', run: (f, u, at) => { guard(f, u, at, u.max * 0.26 + defOf(u)); give(f, at, { id: 'try', name: '打气', good: true, turns: 2, atk: 25 }); } },
		ult: { name: '光环亮了', about: '全体 120%，全队回 14% 生命并获得护盾', at: 'all', run: (f, u) => { each(f, u, { k: 1.2, kind: 'ult', tough: 20 }); for (const m of teamOf(f)) { heal(f, u, m, u.max * 0.14); guard(f, u, m, u.max * 0.12); } } },
		habit: { name: '什么都学', about: '队友放战技时，自己回 6 点能量' },
		after: (f, me, who, kind) => { if (kind === 'skill' && who !== me) charge(f, me, 6); },
		mate: (f, u) => lowest(hurtMates(f, 0.5)) ?? strongest(f, u),
		want: (f) => f.points > 1
	},
	index: {
		basic: jab('抽卡片'),
		skill: { name: '翻到这一条', about: '单体 140%，防御 -28%，并添上一个队友属性的弱点，3 回合', at: 'foe', run: (f, u, at) => { hit(f, u, at, { k: 1.4, kind: 'skill', tough: 20 }); give(f, at, { id: 'noted', name: '记录在案', good: false, turns: 3, def: -28 }); const el = teamOf(f).map((m) => m.el).find((one) => !weakOf(at).includes(one)); if (el) give(f, at, { id: 'found', name: `查到怕${elements[el].name}`, good: false, turns: 3, weak: el }); } },
		ult: { name: '想起来了', about: '全体 120%，再把上一个队友的战技原样放一遍，不花战技点', at: 'foe', run: (f, u, at) => {
			each(f, u, { k: 1.2, kind: 'ult', tough: 20 });
			const who = f.memory && unitOf(f, f.memory.who);
			if (!who || who === u || who.hp <= 0 || !foesOf(f).length) return;
			const move = kits[who.id as HeroId].skill;
			const to = move.at === 'mate' ? (teamOf(f).find((m) => m.uid === f.memory?.at) ?? who) : at.hp > 0 ? at : foesOf(f)[0];
			f.beats.push({ t: 'move', who: who.uid, name: `${move.name}（重现）`, kind: 'extra', at: [to.uid] });
			move.run(f, who, to);
		} },
		habit: { name: '过目不忘', about: '目标每带一个负面状态，伤害 +6%，最多 30%' },
		up: (_, __, to) => Math.min(0.3, badOf(to) * 0.06),
		want: (f) => f.points > 1 || !foesOf(f).some((one) => one.fx.some((fx) => fx.id === 'noted')),
		wait: (f, u) => !f.memory || f.memory.who === u.uid
	}
};
