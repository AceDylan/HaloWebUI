/** 星门讨伐: numbers and names. Four partners (heroes.ts) against what stands behind the star gates,
 * turn by turn. What a partner is worth here is what it does in the fight (gate-kits.ts), how far it
 * was trained, what it wears, and on top of it how it really does in the model gateway (crew-live.ts). */
import type { FaultKind, OrbitSave } from '$lib/apis/hermes';
import type { HeroId } from './heroes';
import { hash, pick, seeded, shuffle } from './rand';
import { add, coinsOf, docOf, num, write } from './save';
import { styles, type StyleId } from './styles';

// ---- elements ----
export type El = 'fire' | 'bolt' | 'wind' | 'ice' | 'light' | 'dark';
export const elements: Record<El, { name: string; color: string; broken: string }> = {
	fire: { name: '火', color: '#ff7a3d', broken: '灼烧' },
	bolt: { name: '雷', color: '#f2b705', broken: '触电' },
	wind: { name: '风', color: '#4fbf4a', broken: '撕裂' },
	ice: { name: '冰', color: '#3ba7ea', broken: '冻结' },
	light: { name: '光', color: '#e0a100', broken: '致盲' },
	dark: { name: '影', color: '#8c55dd', broken: '侵蚀' }
};
export const elList = Object.keys(elements) as El[];

// ---- the partners ----
export type Job = '强攻' | '群攻' | '追击' | '辅助' | '治疗' | '护盾' | '削弱' | '持续';
export interface Fighter {
	id: HeroId;
	el: El;
	job: Job;
	hp: number;
	atk: number;
	def: number;
	spd: number;
	/** energy its ultimate takes */
	full: number;
}
export const fighters: Fighter[] = [
	{ id: 'claude', el: 'fire', job: '强攻', hp: 128, atk: 24, def: 15, spd: 98, full: 120 },
	{ id: 'codex', el: 'bolt', job: '追击', hp: 124, atk: 22, def: 16, spd: 100, full: 120 },
	{ id: 'agy', el: 'wind', job: '强攻', hp: 108, atk: 23, def: 13, spd: 112, full: 110 },
	{ id: 'hermes', el: 'wind', job: '辅助', hp: 118, atk: 17, def: 15, spd: 110, full: 110 },
	{ id: 'gpt', el: 'light', job: '治疗', hp: 142, atk: 16, def: 17, spd: 97, full: 100 },
	{ id: 'gemini', el: 'light', job: '辅助', hp: 120, atk: 18, def: 15, spd: 104, full: 110 },
	{ id: 'deepseek', el: 'ice', job: '护盾', hp: 158, atk: 15, def: 22, spd: 94, full: 110 },
	{ id: 'glm', el: 'dark', job: '持续', hp: 118, atk: 21, def: 15, spd: 103, full: 110 },
	{ id: 'kimi', el: 'ice', job: '群攻', hp: 122, atk: 22, def: 15, spd: 95, full: 130 },
	{ id: 'grok', el: 'bolt', job: '强攻', hp: 148, atk: 23, def: 13, spd: 99, full: 120 },
	{ id: 'mistral', el: 'wind', job: '辅助', hp: 114, atk: 19, def: 14, spd: 108, full: 110 },
	{ id: 'qwen', el: 'dark', job: '治疗', hp: 136, atk: 17, def: 17, spd: 98, full: 100 },
	{ id: 'minimax', el: 'fire', job: '群攻', hp: 116, atk: 21, def: 14, spd: 105, full: 110 },
	{ id: 'jev', el: 'dark', job: '削弱', hp: 122, atk: 23, def: 15, spd: 102, full: 120 },
	{ id: 'image', el: 'dark', job: '群攻', hp: 116, atk: 22, def: 14, spd: 101, full: 120 },
	{ id: 'halo', el: 'light', job: '护盾', hp: 138, atk: 18, def: 19, spd: 100, full: 100 },
	{ id: 'index', el: 'ice', job: '削弱', hp: 116, atk: 20, def: 14, spd: 106, full: 110 }
];
export const fighterOf = (id: HeroId) => fighters.find((f) => f.id === id)!;
/** who is there from the start, whatever the gateway says: the games must have somebody to play with */
export const STARTERS: HeroId[] = ['claude', 'codex', 'agy', 'gpt'];

// ---- training ----
export const LEVEL_MOST = 80;
export const RISE_MOST = 6;
/** experience from `level` to the next */
export const xpNeed = (level: number) => Math.round(70 + 20 * level + 1.9 * level * level);
const XP_SUM = [0];
for (let l = 1; l <= LEVEL_MOST; l++) XP_SUM[l] = XP_SUM[l - 1] + xpNeed(l);
export const riseOf = (s: OrbitSave, id: HeroId) => Math.min(RISE_MOST, num(s, `gt.r.${id}`));
export const capAt = (rise: number) => 20 + rise * 10;
export interface Grown {
	level: number;
	into: number;
	need: number;
	cap: number;
	rise: number;
}
export function grownOf(s: OrbitSave, id: HeroId): Grown {
	const xp = num(s, `gt.x.${id}`);
	const rise = riseOf(s, id);
	const cap = capAt(rise);
	let level = 1;
	while (level < cap && xp >= XP_SUM[level]) level++;
	return { level, cap, rise, into: level < cap ? xp - XP_SUM[level - 1] : xpNeed(level), need: xpNeed(level) };
}
/** what the next 突破 takes */
export const riseCost = (rise: number) => ({ souls: [8, 18, 32, 50, 75, 110][rise], coins: [600, 2000, 5000, 11000, 22000, 42000][rise] });
export const soulsOf = (s: OrbitSave, id: HeroId) => Math.max(0, num(s, `gt.s.${id}.in`) - num(s, `gt.s.${id}.out`));
/** To be used inside `change`. */
export function rise(s: OrbitSave, id: HeroId): boolean {
	if (!riseReady(s, id)) return false;
	const cost = riseCost(riseOf(s, id));
	add(s, `gt.s.${id}.out`, cost.souls);
	add(s, 'coin.out', cost.coins);
	add(s, `gt.r.${id}`);
	return true;
}
export function riseReady(s: OrbitSave, id: HeroId): boolean {
	const g = grownOf(s, id);
	if (g.rise >= RISE_MOST || g.level < g.cap) return false;
	const cost = riseCost(g.rise);
	return soulsOf(s, id) >= cost.souls && coinsOf(s) >= cost.coins;
}
/** what each 突破 adds, told beside the button */
export const riseGifts = ['技能伤害和治疗 +8%', '开场能量 +30', '终结技 +15%', '技能伤害和治疗 +8%', '速度 +6', '终结技少要 20 点能量'];

// ---- what they wear ----
export type Stat = 'hp' | 'atk' | 'def' | 'spd' | 'crit' | 'cdmg' | 'brk' | 'el' | 'heal' | 'hpf' | 'atkf' | 'eff';
export const statNames: Record<Stat, string> = { hp: '生命', atk: '攻击', def: '防御', spd: '速度', crit: '暴击率', cdmg: '暴击伤害', brk: '破韧', el: '属性伤害', heal: '治疗和护盾', hpf: '生命', atkf: '攻击', eff: '回能' };
const FLAT: Stat[] = ['spd', 'hpf', 'atkf'];
export const statText = (stat: Stat, value: number) => `${statNames[stat]} +${FLAT.includes(stat) ? Math.round(value * 10) / 10 : `${Math.round(value * 10) / 10}%`}`;
export const slots = [
	{ name: '护目镜', art: 'gear-0', mains: ['hpf'] },
	{ name: '手套', art: 'gear-1', mains: ['atkf'] },
	{ name: '飞靴', art: 'gear-2', mains: ['spd', 'atk', 'hp', 'def'] },
	{ name: '星核', art: 'gear-3', mains: ['el', 'crit', 'cdmg', 'brk', 'heal', 'eff', 'atk'] }
] satisfies Array<{ name: string; art: string; mains: Stat[] }>;
/** at +0 and what each of the fifteen steps adds, for a golden one */
const MAIN: Record<Stat, [number, number]> = { hpf: [30, 9], atkf: [6, 1.9], hp: [6, 2], atk: [6, 2], def: [7, 2.5], spd: [4, 1], crit: [4, 1.3], cdmg: [8, 2.6], brk: [8, 2.6], el: [5, 1.7], heal: [5, 1.6], eff: [4, 0.9] };
const SUB: Partial<Record<Stat, [number, number]>> = { hp: [3, 5], atk: [3, 5], def: [3.5, 6], spd: [1.4, 2.6], crit: [2, 3.4], cdmg: [4, 6.8], brk: [4, 6.5], hpf: [10, 18], atkf: [2, 3.6] };
const subStats = Object.keys(SUB) as Stat[];
export const GEAR_MOST = 15;
export const rarities = [
	{ name: '蓝', color: '#55bdff', k: 0.62, subs: 2, dust: 8 },
	{ name: '紫', color: '#a574ff', k: 0.8, subs: 3, dust: 20 },
	{ name: '金', color: '#ffb42b', k: 1, subs: 4, dust: 50 }
];
export interface Gear {
	id: string;
	set: number;
	slot: number;
	rare: number;
	level: number;
	main: Stat;
	subs: Array<{ stat: Stat; value: number; ups: number }>;
	lock: boolean;
}
export interface GearSet {
	id: StyleId;
	name: string;
	two: string;
	four: string;
	stats: Partial<Record<Stat, number>>;
}
/** One for each world behind the gates: two worn together give numbers, four give a habit (gate-engine.ts). */
export const sets: GearSet[] = [
	{ id: 'space', name: '星海领航', two: '速度 +6', four: '开场多 1 个战技点，第一回合行动提前', stats: { spd: 6 } },
	{ id: 'quest', name: '勇者远征', two: '攻击 +12%', four: '普攻伤害 +35%，打倒敌人后伤害 +25%，持续两回合', stats: { atk: 12 } },
	{ id: 'pixel', name: '街机连击', two: '暴击率 +8%', four: '打出暴击后暴击伤害 +8%，最多叠五层', stats: { crit: 8 } },
	{ id: 'deep', name: '深海庇护', two: '生命 +12%', four: '给出的治疗和护盾 +20%，被照顾的人伤害 +12%', stats: { hp: 12 } },
	{ id: 'academy', name: '学院咒典', two: '属性伤害 +10%', four: '战技伤害 +22%，放完战技多回 6 点能量', stats: { el: 10 } },
	{ id: 'cyber', name: '霓虹过载', two: '回能 +8%', four: '终结技伤害 +25%，放完后行动提前 25%', stats: { eff: 8 } },
	{ id: 'yokai', name: '百鬼缠身', two: '暴击伤害 +16%', four: '目标每带一个负面状态，伤害 +7%，最多 28%', stats: { cdmg: 16 } },
	{ id: 'toon', name: '纸片陷阱', two: '破韧 +20%', four: '对失衡的敌人伤害 +25%，击破时全队各回 5 点能量', stats: { brk: 20 } }
];
export const mainValue = (g: Gear) => (MAIN[g.main][0] + MAIN[g.main][1] * g.level) * rarities[g.rare].k;
export const gearCost = (g: Gear) => Math.round((6 + g.level * 3.2) * (0.5 + g.rare * 0.5));
export const gearDust = (g: Gear) => {
	let back = rarities[g.rare].dust;
	for (let l = 0; l < g.level; l++) back += gearCost({ ...g, level: l }) * 0.7;
	return Math.round(back);
};
const roundOne = (n: number) => Math.round(n * 10) / 10;
const rollSub = (stat: Stat, rare: number, rand: () => number) => {
	const [lo, hi] = SUB[stat]!;
	return roundOne((lo + rand() * (hi - lo)) * (0.75 + rare * 0.125));
};
export function rollGear(id: string, rand: () => number, set: number, luck = 0, slot = Math.floor(rand() * 4)): Gear {
	const r = rand() - luck;
	const rare = r < 0.12 ? 2 : r < 0.45 ? 1 : 0;
	const main = pick(slots[slot].mains, rand) as Stat;
	const subs = shuffle(subStats.filter((stat) => stat !== main), rand)
		.slice(0, rarities[rare].subs)
		.map((stat) => ({ stat, value: rollSub(stat, rare, rand), ups: 0 }));
	return { id, set, slot, rare, level: 0, main, subs, lock: false };
}
/** One step up; every third one adds to one of the lesser numbers, or brings a fourth. */
export function raiseGear(g: Gear, rand: () => number): Gear {
	if (g.level >= GEAR_MOST) return g;
	const next = { ...g, level: g.level + 1, subs: g.subs.map((sub) => ({ ...sub })) };
	if (next.level % 3) return next;
	if (next.subs.length < 4) {
		const stat = pick(subStats.filter((one) => one !== g.main && !g.subs.some((sub) => sub.stat === one)), rand);
		next.subs.push({ stat, value: rollSub(stat, g.rare, rand), ups: 0 });
	} else {
		const sub = pick(next.subs, rand);
		sub.value = roundOne(sub.value + rollSub(sub.stat, g.rare, rand));
		sub.ups++;
	}
	return next;
}
/** a hint of how good it is: what its lesser numbers are worth beside the best that could be */
export const gearScore = (g: Gear) => Math.round(g.subs.reduce((sum, sub) => sum + (sub.value / (SUB[sub.stat]![1] || 1)) * (['crit', 'cdmg', 'spd', 'atk'].includes(sub.stat) ? 10 : 6), 0) + mainValue(g) / (MAIN[g.main][0] + MAIN[g.main][1] * GEAR_MOST) * 20 + g.rare * 5);

// the whole store as one short text: the save takes six thousand letters for each thing laid out
const STATS = ['hp', 'atk', 'def', 'spd', 'crit', 'cdmg', 'brk', 'el', 'heal', 'hpf', 'atkf', 'eff'] satisfies Stat[];
export const BAG_MOST = 120;
export const packGear = (list: readonly Gear[]) =>
	list
		.map((g) => [g.id, `${g.set}${g.slot}${g.rare}${g.level.toString(16)}${STATS.indexOf(g.main).toString(16)}${g.lock ? 1 : 0}`, ...g.subs.map((sub) => `${STATS.indexOf(sub.stat).toString(16)}${Math.round(sub.value * 10).toString(36)}.${sub.ups}`)].join(','))
		.join(';');
export function unpackGear(text: string): Gear[] {
	return text
		.split(';')
		.map((row): Gear | null => {
			const [id, head, ...subs] = row.split(',');
			if (!id || !/^[0-7][0-3][0-2][0-9a-f][0-9a-b][01]$/.test(head ?? '')) return null;
			return {
				id,
				set: Number(head[0]),
				slot: Number(head[1]),
				rare: Number(head[2]),
				level: parseInt(head[3], 16),
				main: STATS[parseInt(head[4], 16)],
				lock: head[5] === '1',
				subs: subs.flatMap((one) => {
					const [value, ups] = one.slice(1).split('.');
					const stat = STATS[parseInt(one[0], 16)];
					return stat && Number.isFinite(parseInt(value, 36)) ? [{ stat, value: parseInt(value, 36) / 10, ups: Number(ups) || 0 }] : [];
				})
			};
		})
		.filter((g): g is Gear => !!g)
		.slice(0, BAG_MOST + 40);
}
export const bagOf = (s: OrbitSave) => unpackGear(docOf(s, 'gate.bag'));
/** To be used inside `change`. */
export const putBag = (s: OrbitSave, list: readonly Gear[]) => write(s, 'gate.bag', packGear(list));
export type Worn = Partial<Record<HeroId, Array<string | null>>>;
export interface Plan {
	team: HeroId[];
	worn: Worn;
}
export function planOf(s: OrbitSave): Plan {
	try {
		const kept = JSON.parse(docOf(s, 'gate.plan') || 'null');
		const team = (Array.isArray(kept?.team) ? kept.team : []).filter((id: HeroId) => fighters.some((f) => f.id === id)).slice(0, 4);
		return { team: [...new Set<HeroId>(team)], worn: kept?.worn && typeof kept.worn === 'object' ? kept.worn : {} };
	} catch {
		return { team: [], worn: {} };
	}
}
export const putPlan = (s: OrbitSave, plan: Plan) => write(s, 'gate.plan', JSON.stringify(plan));
export const wornBy = (plan: Plan, bag: readonly Gear[], id: HeroId): Array<Gear | null> =>
	slots.map((_, i) => bag.find((g) => g.id === plan.worn[id]?.[i] && g.slot === i) ?? null);

// ---- a partner as it goes out ----
export interface Sheet {
	id: HeroId;
	level: number;
	rise: number;
	hp: number;
	atk: number;
	def: number;
	spd: number;
	crit: number;
	cdmg: number;
	brk: number;
	el: number;
	heal: number;
	eff: number;
	/** sets of which four are worn */
	four: StyleId[];
	power: number;
}
export function sheetOf(id: HeroId, grown: Pick<Grown, 'level' | 'rise'>, worn: ReadonlyArray<Gear | null>, live = { atk: 0, spd: 0, crit: 0 }): Sheet {
	const f = fighterOf(id);
	const sum: Record<Stat, number> = { hp: 0, atk: 0, def: 0, spd: 0, crit: 0, cdmg: 0, brk: 0, el: 0, heal: 0, hpf: 0, atkf: 0, eff: 0 };
	const count = new Map<number, number>();
	for (const g of worn) {
		if (!g) continue;
		sum[g.main] += mainValue(g);
		for (const sub of g.subs) sum[sub.stat] += sub.value;
		count.set(g.set, (count.get(g.set) ?? 0) + 1);
	}
	for (const [i, n] of count) if (n >= 2) for (const [stat, value] of Object.entries(sets[i].stats)) sum[stat as Stat] += value;
	const k = (1 + 0.075 * (grown.level - 1)) * (1 + grown.rise * 0.06);
	const sheet = {
		id,
		level: grown.level,
		rise: grown.rise,
		hp: Math.round(f.hp * k * (1 + sum.hp / 100) + sum.hpf),
		atk: Math.round((f.atk * k * (1 + (sum.atk + live.atk) / 100) + sum.atkf) * 10) / 10,
		def: Math.round(f.def * k * (1 + sum.def / 100)),
		spd: Math.round(f.spd + sum.spd + live.spd + (grown.rise >= 5 ? 6 : 0)),
		crit: Math.min(100, Math.round((8 + sum.crit + live.crit) * 10) / 10),
		cdmg: Math.round((50 + sum.cdmg) * 10) / 10,
		brk: Math.round(sum.brk * 10) / 10,
		el: Math.round(sum.el * 10) / 10,
		heal: Math.round(sum.heal * 10) / 10,
		eff: Math.round(sum.eff * 10) / 10,
		four: [...count].filter(([, n]) => n >= 4).map(([i]) => sets[i].id)
	};
	const hit = sheet.atk * (1 + (Math.min(100, sheet.crit) / 100) * (sheet.cdmg / 100)) * (1 + sheet.el / 100) * (sheet.spd / 100);
	return { ...sheet, power: Math.round(hit * 6 + sheet.hp * 0.6 + sheet.def * 3 + (sheet.heal + sheet.brk + sheet.eff) * 2 + sheet.four.length * 60) };
}

// ---- behind the gates ----
export type FoeKind = 'minion' | 'elite' | 'boss';
export type Trick = FaultKind | 'summon' | 'rage' | 'none';
export interface FoeSpec {
	art: string;
	name: string;
	kind: FoeKind;
	weak: El[];
	level: number;
	trick: Trick;
	/** of its kind's usual life and strength */
	hp?: number;
	atk?: number;
}
export type Twist = 'none' | 'swift' | 'thick' | 'fierce' | 'dry' | 'hard' | 'mist' | 'heavy';
export const twists: Record<Twist, { name: string; about: string }> = {
	none: { name: '无', about: '' },
	swift: { name: '疾行', about: '敌人速度 +15%' },
	thick: { name: '厚甲', about: '敌人生命 +25%' },
	fierce: { name: '狂暴', about: '敌人攻击 +20%' },
	dry: { name: '干涸', about: '开场少 2 个战技点' },
	hard: { name: '坚韧', about: '敌人韧性 +35%' },
	mist: { name: '迷雾', about: '治疗和护盾 -25%' },
	heavy: { name: '重力', about: '我方速度 -8%' }
};
export interface Stage {
	id: string;
	name: string;
	style: StyleId;
	bg: string;
	level: number;
	waves: FoeSpec[][];
	twists: Twist[];
	about?: string;
}
export const bgOf = (id: StyleId) => (id === 'space' ? 'gateway' : `bg-${id}`);
const foeArt = (style: StyleId, boss: boolean, i: number) => `${boss ? 'boss' : 'foe'}-${style === 'space' ? '' : `${style}-`}${i}`;
const TRICKS: Trick[] = ['summon', 'rage', 'slow', 'cut', 'down', 'refuse', 'limit', 'auth'];
function foe(style: StyleId, kind: FoeKind, i: number, level: number, weak: El[], trick: Trick = 'none'): FoeSpec {
	const world = styles.find((one) => one.id === style)!;
	const names = kind === 'boss' ? world.bosses : world.foes;
	const at = i % names.length;
	return { art: foeArt(style, kind === 'boss', at), name: names[at], kind, level, weak, trick };
}
export const STAGES = 6;
/** which worlds the gates lead to, one after the other */
export const worlds: StyleId[] = ['space', 'quest', 'pixel', 'deep', 'academy', 'cyber', 'yokai', 'toon'];
/** the three each world fears: two stages apart they turn over */
const fears = (world: number, step: number): El[] => {
	const own = shuffle(elList, seeded(hash(`gate.world.${world}`)));
	return [own[step % 6], own[(step + 2) % 6], own[(step + 3) % 6]];
};
/** the first round climbs steeply; each of the others goes on a little below where the last one ended */
export const levelAt = (round: number, world: number, step: number) =>
	Math.round(round ? 50 + (round - 1) * 20 + world * 2.9 + step * 0.45 : 1 + world * 7.6 + step * 1.3);
export const ROUNDS = 5;
export const roundNames = ['初探', '二周目', '三周目', '四周目', '终局'];
export const stageId = (round: number, world: number, step: number) => `${round}.${world}.${step}`;
/** The gates proper: eight worlds of six, and the whole again four times over, higher up and with twists. */
export function gateStage(round: number, world: number, step: number): Stage {
	const style = worlds[world];
	const rand = seeded(hash(`gate.${round}.${world}.${step}`));
	const level = levelAt(round, world, step);
	const weak = fears(world, step);
	const boss = step === 5 || step === 2;
	const some = (n: number) => Array.from({ length: n }, () => foe(style, 'minion', Math.floor(rand() * 6), level, weak));
	const waves: FoeSpec[][] = [some(step === 0 && !world ? 2 : 3)];
	if (step >= 1) waves.push([...some(step >= 3 ? 2 : 1), foe(style, 'elite', Math.floor(rand() * 6), level, weak, step >= 4 ? 'rage' : 'none')]);
	if (boss) waves[waves.length - 1] = [foe(style, 'boss', step === 5 ? 1 : 0, level, weak, TRICKS[(world * 2 + (step === 5 ? 1 : 0) + round) % TRICKS.length]), ...(step === 5 && round ? some(1) : [])];
	const list = shuffle((Object.keys(twists) as Twist[]).slice(1), rand).slice(0, Math.min(3, round));
	return { id: stageId(round, world, step), name: `${world + 1}-${step + 1}`, style, bg: bgOf(style), level, waves, twists: list };
}
/** 回廊: a floor after the other without an end; the week decides what makes it hard. */
export function towerStage(floor: number, week: string): Stage {
	const rand = seeded(hash(`gate.tower.${week}.${floor}`));
	const style = worlds[Math.floor(rand() * worlds.length)];
	const level = Math.round(2 + floor * 1.35);
	const weak = shuffle(elList, rand).slice(0, 3);
	const some = (n: number, kind: FoeKind = 'minion') => Array.from({ length: n }, () => foe(style, kind, Math.floor(rand() * 6), level, weak));
	const waves = floor % 5 ? [some(3), [...some(1 + (floor % 2)), ...some(1, 'elite')]] : [some(2), [foe(style, 'boss', Math.floor(rand() * 2), level, weak, pick(TRICKS, rand))]];
	const weekly = shuffle((Object.keys(twists) as Twist[]).slice(1), seeded(hash(`gate.week.${week}`))).slice(0, floor < 15 ? 1 : floor < 40 ? 2 : 3);
	return { id: `t.${floor}`, name: `第 ${floor} 层`, style, bg: bgOf(style), level, waves, twists: weekly };
}
/** 补给: what one fetches again and again. `tier` goes by how far the gates were opened. */
export type Mine = 'drill' | 'core' | 'soul';
export const mines: Record<Mine, { name: string; about: string; art: string }> = {
	drill: { name: '训练场', about: '大量经验', art: 'icon-drill' },
	core: { name: '星核矿', about: '指定套装的装备和星尘', art: 'gear-3' },
	soul: { name: '魂晶洞', about: '出战伙伴的魂晶', art: 'icon-soul' }
};
export const MINE_FULL = 5;
export function mineStage(kind: Mine, tier: number, set = 0): Stage {
	const style = worlds[kind === 'core' ? set : kind === 'drill' ? 1 : 3];
	const level = tierLevel(tier);
	const weak = shuffle(elList, seeded(hash(`gate.mine.${kind}.${set}`))).slice(0, 4);
	const rand = seeded(hash(`gate.mine.${kind}.${tier}`));
	const some = (n: number, k: FoeKind = 'minion') => Array.from({ length: n }, () => foe(style, k, Math.floor(rand() * 6), level, weak));
	return { id: `m.${kind}.${tier}`, name: `${mines[kind].name} ${tier + 1} 级`, style, bg: bgOf(style), level, waves: [some(3), some(2, 'elite')], twists: [] };
}
export const TIERS = 20;
export const tierLevel = (tier: number) => Math.round(2 + tier * 6.4);
/** One of the gateway's own failures, or a drill when it had none of that kind. */
export function faultStage(kind: FaultKind, level: number, name: string, seed: string): Stage {
	const rand = seeded(hash(`gate.fault.${seed}`));
	const weak = shuffle(elList, rand).slice(0, 3);
	return {
		id: `f.${kind}`,
		name,
		style: 'space',
		bg: 'gateway',
		level,
		waves: [[{ art: `boss-fault-${kind}`, name, kind: 'boss', level, weak, trick: kind, hp: 1.35, atk: 1.05 }]],
		twists: []
	};
}

// ---- how far, and what it brings ----
export const starsOf = (s: OrbitSave, id: string) => num(s, `gt.st.${id}`);
export const openGate = (s: OrbitSave, round: number, world: number, step: number): boolean => {
	if (step) return starsOf(s, stageId(round, world, step - 1)) > 0;
	if (world) return starsOf(s, stageId(round, world - 1, STAGES - 1)) > 0;
	return !round || starsOf(s, stageId(round - 1, worlds.length - 1, STAGES - 1)) > 0;
};
/** gates gone through, all rounds together */
export const gatesDone = (s: OrbitSave) => Object.keys(s.n).filter((key) => key.startsWith('gt.st.') && /^gt\.st\.\d/.test(key) && s.n[key] > 0).length;
export const gateStars = (s: OrbitSave) => Object.entries(s.n).reduce((sum, [key, n]) => sum + (/^gt\.st\.\d/.test(key) ? n : 0), 0);
/** the strongest gate gone through */
export function topLevel(s: OrbitSave): number {
	let level = 1;
	for (let round = 0; round < ROUNDS; round++) for (let world = 0; world < worlds.length; world++) for (let step = 0; step < STAGES; step++) if (starsOf(s, stageId(round, world, step))) level = Math.max(level, levelAt(round, world, step));
	return level;
}
/** the hardest supply run that is open */
export const openTier = (s: OrbitSave) => Math.max(0, Math.min(TIERS - 1, Math.floor((topLevel(s) + 2) / 6.4)));
/** the power with which four get through without much luck */
export const powerFor = (level: number) => Math.round((650 + 42 * level + 0.62 * level * level) / 10) * 10;
/** A real failure is fought once; when it happens again, it is there again. */
export const faultKey = (kind: FaultKind, model: string) => `gt.fx.${kind}.${model.toLowerCase().replace(/[^a-z0-9.-]+/g, '-')}`.slice(0, 48);
/** three stars: won; nobody down; within so many turns of one's own */
export const parOf = (stage: Stage) => 12 + stage.waves.flat().reduce((n, f) => n + (f.kind === 'boss' ? 20 : f.kind === 'elite' ? 9 : 4), 0);

export interface Spoils {
	coins: number;
	xp: number;
	dust: number;
	souls: number;
	gear: Gear[];
}
export const noSpoils = (): Spoils => ({ coins: 0, xp: 0, dust: 0, souls: 0, gear: [] });
const nextId = (s: OrbitSave) => {
	add(s, 'gt.made');
	return num(s, 'gt.made').toString(36);
};
/** To be used inside `change`: what fits goes into the bag, the rest turns to dust. */
export function stow(s: OrbitSave, spoils: Spoils, team: readonly HeroId[]) {
	add(s, 'coin.in', Math.round(spoils.coins));
	add(s, 'gt.dust.in', spoils.dust);
	const best = Math.max(...fighters.map((f) => grownOf(s, f.id).level));
	for (const id of team) {
		// who joins late learns faster
		add(s, `gt.x.${id}`, Math.round(spoils.xp * (grownOf(s, id).level + 10 <= best ? 2 : 1)));
		add(s, `gt.s.${id}.in`, spoils.souls);
	}
	if (!spoils.gear.length) return;
	const bag = bagOf(s);
	const room = Math.max(0, BAG_MOST - bag.length);
	for (const g of spoils.gear.slice(room)) add(s, 'gt.dust.in', gearDust(g));
	putBag(s, [...bag, ...spoils.gear.slice(0, room)]);
	for (const g of spoils.gear) if (g.rare === 2) add(s, 'gt.gold');
}
export const dustOf = (s: OrbitSave) => Math.max(0, num(s, 'gt.dust.in') - num(s, 'gt.dust.out'));
const gears = (s: OrbitSave, n: number, set: () => number, luck: number, rand: () => number) => Array.from({ length: n }, () => rollGear(nextId(s), rand, set(), luck));
/** Inside `change`: the spoils of a gate. The first time through brings most. */
export function gateSpoils(s: OrbitSave, stage: Stage, world: number, first: boolean, rand: () => number = Math.random): Spoils {
	const k = 1 + stage.level * 0.05;
	const boss = stage.waves.flat().some((f) => f.kind === 'boss');
	return {
		coins: Math.round((first ? 110 : 30) * k * (boss ? 1.6 : 1)),
		xp: Math.round((first ? 90 : 34) * (1 + stage.level * 0.16)),
		dust: Math.round((first ? 18 : 5) * k),
		souls: first ? (boss ? 4 : 1) : 0,
		gear: first ? gears(s, boss ? 2 : 1, () => world, boss ? 0.14 : 0.04, rand) : rand() < 0.3 ? gears(s, 1, () => world, 0, rand) : []
	};
}
export function mineSpoils(s: OrbitSave, kind: Mine, tier: number, set: number, double: boolean, rand: () => number = Math.random): Spoils {
	const level = tierLevel(tier);
	const k = double ? 2 : 1;
	const out = noSpoils();
	out.coins = Math.round(20 * (1 + level * 0.04) * k);
	out.xp = Math.round((kind === 'drill' ? 130 : 30) * (1 + level * 0.17) * k);
	if (kind === 'core') {
		out.dust = Math.round((16 + level * 0.7) * k);
		out.gear = gears(s, k + (rand() < 0.35 ? 1 : 0), () => set, tier * 0.008, rand);
	}
	if (kind === 'soul') out.souls = k + Math.floor(tier / 5);
	return out;
}
export function towerSpoils(s: OrbitSave, floor: number, rand: () => number = Math.random): Spoils {
	const k = 1 + floor * 0.07;
	const big = floor % 5 === 0;
	return { coins: Math.round((big ? 260 : 80) * k), xp: Math.round(70 * (1 + floor * 0.2)), dust: Math.round((big ? 60 : 15) * k), souls: big ? 3 : 0, gear: big ? gears(s, 2, () => Math.floor(rand() * 8), 0.16, rand) : [] };
}
export function faultSpoils(s: OrbitSave, level: number, real: boolean, rand: () => number = Math.random): Spoils {
	const k = (1 + level * 0.05) * (real ? 1.5 : 1);
	return { coins: Math.round(320 * k), xp: Math.round(160 * (1 + level * 0.15)), dust: Math.round(50 * k), souls: real ? 8 : 5, gear: gears(s, 2, () => Math.floor(rand() * 8), 0.3, rand) };
}
