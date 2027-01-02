/** 星门讨伐, one fight: who acts when, what a blow does, what the other side does. No DOM and no
 * clock: every call changes the fight at once and returns what happened as a list of beats, which
 * GateFight.svelte plays one after the other. What each partner can do is in gate-kits.ts. */
import { type El, elList, fighterOf, type FoeSpec, type Sheet, sets, type Stage, type Trick, type Twist } from './gate-data';
import { kits } from './gate-kits';
import { synergiesOf, synergyBy, type ActiveSynergy } from './gate-synergy';
import type { HeroId } from './heroes';
import { seeded } from './rand';
import type { StyleId } from './styles';

export interface Fx {
	id: string;
	name: string;
	good: boolean;
	/** turns of whoever has it */
	turns: number;
	/** hundredths, but speed: a share as well */
	atk?: number;
	def?: number;
	spd?: number;
	crit?: number;
	cdmg?: number;
	dmg?: number;
	/** takes so much more (less than nothing: less) */
	vuln?: number;
	/** hurts at the start of its turn */
	dot?: number;
	/** heals at the start of its turn */
	regen?: number;
	stun?: boolean;
	sealed?: boolean;
	taunt?: boolean;
	weak?: El;
	el?: El;
	n?: number;
}
export interface Unit {
	uid: number;
	foe: boolean;
	id: string;
	name: string;
	art: string;
	el: El;
	kind: 'hero' | FoeSpec['kind'];
	level: number;
	max: number;
	hp: number;
	shield: number;
	atk: number;
	def: number;
	spd: number;
	crit: number;
	cdmg: number;
	brk: number;
	elUp: number;
	heal: number;
	eff: number;
	rise: number;
	energy: number;
	full: number;
	four: StyleId[];
	tough: number;
	toughMax: number;
	weak: El[];
	broken: boolean;
	trick: Trick;
	/** what it gathers strength for: struck on its next turn */
	charge: boolean;
	turns: number;
	/** of a kit's own: pages written, moons, turrets… */
	stack: number;
	/** how far until its turn */
	av: number;
	fx: Fx[];
}
export type Beat =
	| { t: 'turn'; who: number }
	| { t: 'move'; who: number; name: string; kind: 'basic' | 'skill' | 'ult' | 'foe' | 'extra'; at: number[] }
	| { t: 'hit'; who: number; to: number; n: number; crit: boolean; el: El; weak: boolean; hp: number; shield: number; tough: number; dot?: boolean }
	| { t: 'heal'; to: number; n: number; hp: number }
	| { t: 'shield'; to: number; shield: number }
	| { t: 'break'; to: number; el: El }
	| { t: 'fx'; to: number; name: string; good: boolean }
	| { t: 'energy'; to: number; energy: number }
	| { t: 'down'; who: number }
	| { t: 'say'; who: number; text: string }
	| { t: 'wave'; n: number; join: Unit[] }
	| { t: 'join'; join: Unit[] }
	| { t: 'over'; won: boolean };

export interface Fight {
	stage: Stage;
	units: Unit[];
	wave: number;
	points: number;
	pointsMax: number;
	/** whose turn it is, when that is a partner's */
	now: number;
	/** partners' turns taken */
	turns: number;
	/** partners fallen */
	lost: number;
	over: 'won' | 'lost' | '';
	seed: number;
	rolls: number;
	nextUid: number;
	/** the last skill a partner used: 阿索 remembers it */
	memory: { who: number; at: number } | null;
	/** skills used since the gatekeeper last counted */
	heat: number;
	/** active 4-partner team synergies (gate-synergy.ts) */
	synergies: ActiveSynergy[];
	beats: Beat[];
}
export const POINTS = 5;
const rnd = (f: Fight) => seeded((f.seed + f.rolls++ * 7919) >>> 0)();
export const roll = (f: Fight, chance: number) => rnd(f) < chance;
export const choose = <T>(f: Fight, list: readonly T[]): T => list[Math.floor(rnd(f) * list.length)];
export const unitOf = (f: Fight, uid: number) => f.units.find((u) => u.uid === uid) as Unit;
export const foesOf = (f: Fight) => f.units.filter((u) => u.foe && u.hp > 0);
export const teamOf = (f: Fight) => f.units.filter((u) => !u.foe && u.hp > 0);
const has = (f: Fight, twist: Twist) => f.stage.twists.includes(twist);

// ---- numbers as they stand ----
type Share = 'atk' | 'def' | 'spd' | 'crit' | 'cdmg' | 'dmg' | 'vuln';
const sum = (u: Unit, key: Share) => u.fx.reduce((n, fx) => n + (fx[key] ?? 0), 0);
export const atkOf = (u: Unit) => u.atk * Math.max(0.3, 1 + sum(u, 'atk') / 100);
export const defOf = (u: Unit) => u.def * Math.max(0.1, 1 + sum(u, 'def') / 100);
export const spdOf = (u: Unit) => Math.max(30, u.spd * Math.max(0.4, 1 + sum(u, 'spd') / 100));
export const weakOf = (u: Unit): El[] => [...new Set([...u.weak, ...u.fx.flatMap((fx) => (fx.weak ? [fx.weak] : []))])];
export const badOf = (u: Unit) => u.fx.filter((fx) => !fx.good).length;
/** a partner's skills do more with each 突破 */
export const gift = (u: Unit, kind: string) => 1 + (kind === 'ult' ? (u.rise >= 3 ? 0.15 : 0) : 0) + (u.rise >= 1 ? 0.08 : 0) + (u.rise >= 4 ? 0.08 : 0);

// ---- what can be done to somebody ----
export function give(f: Fight, to: Unit, fx: Fx) {
	if (to.hp <= 0) return;
	const old = to.fx.find((one) => one.id === fx.id);
	if (old) Object.assign(old, fx, { turns: Math.max(old.turns, fx.turns) });
	else to.fx.push({ ...fx });
	f.beats.push({ t: 'fx', to: to.uid, name: fx.name, good: fx.good });
}
export function cleanse(f: Fight, to: Unit, n = 1) {
	for (let i = 0; i < n; i++) {
		const at = to.fx.findIndex((fx) => !fx.good);
		if (at < 0) return;
		const [gone] = to.fx.splice(at, 1);
		f.beats.push({ t: 'fx', to: to.uid, name: `解除${gone.name}`, good: true });
	}
}
export function charge(f: Fight, to: Unit, n: number) {
	if (to.foe || to.hp <= 0) return;
	to.energy = Math.max(0, Math.min(to.full, to.energy + n * (n > 0 ? 1 + to.eff / 100 : 1)));
	f.beats.push({ t: 'energy', to: to.uid, energy: to.energy });
}
/** Its turn comes so much sooner (in shares of a whole round); less than nothing: later. */
export function advance(u: Unit, share: number) {
	u.av = Math.max(0, u.av - (10_000 / spdOf(u)) * share);
}
const care = (f: Fight, by: Unit) => (1 + by.heal / 100) * (by.four.includes('deep') ? 1.2 : 1) * (has(f, 'mist') && !by.foe ? 0.75 : 1);
const warm = (f: Fight, by: Unit, to: Unit) => {
	if (by.four.includes('deep') && by !== to) give(f, to, { id: 'deep', name: '被照顾', good: true, turns: 2, dmg: 12 });
};
export function heal(f: Fight, by: Unit, to: Unit, n: number) {
	if (to.hp <= 0) return;
	const got = Math.min(to.max - to.hp, Math.round(n * care(f, by)));
	to.hp += got;
	f.beats.push({ t: 'heal', to: to.uid, n: got, hp: to.hp });
	warm(f, by, to);
}
export function guard(f: Fight, by: Unit, to: Unit, n: number) {
	if (to.hp <= 0) return;
	to.shield = Math.min(to.max, Math.max(to.shield, Math.round(n * care(f, by))) + Math.round(Math.min(to.shield, n) * 0.35));
	f.beats.push({ t: 'shield', to: to.uid, shield: to.shield });
	warm(f, by, to);
}
function fall(f: Fight, who: Unit, by: Unit | null) {
	who.hp = 0;
	who.shield = 0;
	who.fx = [];
	who.charge = false;
	f.beats.push({ t: 'down', who: who.uid });
	if (!who.foe) f.lost++;
	else if (by && !by.foe) {
		charge(f, by, 10);
		if (by.four.includes('quest')) give(f, by, { id: 'quest', name: '乘胜', good: true, turns: 2, dmg: 25 });
		kits[by.id as HeroId]?.kill?.(f, by, who);
	}
}
export interface Blow {
	/** of the striker's attack */
	k: number;
	kind: 'basic' | 'skill' | 'ult' | 'extra' | 'foe';
	tough?: number;
	/** breaks toughness whatever its element */
	any?: boolean;
	crit?: number;
	el?: El;
}
export function hit(f: Fight, by: Unit, to: Unit, blow: Blow): number {
	if (to.hp <= 0) return 0;
	const el = blow.el ?? by.el;
	const weak = weakOf(to).includes(el);
	let up = 1 + (sum(by, 'dmg') + by.elUp) / 100;
	if (by.four.includes('quest') && blow.kind === 'basic') up += 0.35;
	if (by.four.includes('academy') && blow.kind === 'skill') up += 0.22;
	if (by.four.includes('cyber') && blow.kind === 'ult') up += 0.25;
	if (by.four.includes('yokai')) up += Math.min(0.28, badOf(to) * 0.07);
	if (by.four.includes('toon') && to.broken) up += 0.25;
	if (!by.foe) {
		const coreSyn = synergyBy(f.synergies, 'core');
		if (coreSyn && to.foe) up += Math.min(coreSyn.tier === 2 ? 0.24 : 0.16, badOf(to) * (coreSyn.tier === 2 ? 0.06 : 0.04));
		const studioSyn = synergyBy(f.synergies, 'studio');
		if (studioSyn && blow.kind === 'ult') up += studioSyn.tier === 2 ? 0.2 : 0.12;
		up += kits[by.id as HeroId]?.up?.(f, by, to) ?? 0;
	}
	const crit = roll(f, Math.min(1, (by.crit + sum(by, 'crit') + (blow.crit ?? 0)) / 100));
	const street = by.fx.find((fx) => fx.id === 'pixel')?.n ?? 0;
	const edge = crit ? 1 + Math.max(0, by.cdmg + sum(by, 'cdmg') + street * 8) / 100 : 1;
	const soft = by.foe ? 1 - defOf(to) / (defOf(to) + 60 + 7 * by.level) : (200 + 10 * by.level) / (200 + 10 * by.level + (200 + 10 * to.level) * Math.max(0.1, 1 + sum(to, 'def') / 100));
	const fit = to.foe ? (weak ? 1.12 : 0.85) : 1;
	const state = to.foe ? (to.broken ? 1.3 : to.toughMax ? 0.92 : 1) : 1;
	const wall = to.trick === 'auth' && !to.broken ? 0.45 : 1;
	const power = atkOf(by) * blow.k * (by.foe ? 1 : gift(by, blow.kind)) * up * edge * soft * fit * state * wall * Math.max(0.2, 1 + sum(to, 'vuln') / 100) * (0.95 + rnd(f) * 0.1);
	const n = Math.max(1, Math.round(power));
	const took = Math.min(to.shield, n);
	to.shield -= took;
	to.hp = Math.max(0, to.hp - (n - took));
	let brokeNow = false;
	if (to.foe && blow.tough && !to.broken && to.toughMax && (weak || blow.any)) {
		to.tough = Math.max(0, to.tough - blow.tough * (1 + by.brk / 100));
		brokeNow = to.tough <= 0;
	}
	f.beats.push({ t: 'hit', who: by.uid, to: to.uid, n, crit, el, weak, hp: to.hp, shield: to.shield, tough: to.tough });
	if (crit && by.four.includes('pixel')) give(f, by, { id: 'pixel', name: '连击', good: true, turns: 3, n: Math.min(5, street + 1) });
	if (!to.foe && to.hp > 0) charge(f, to, 8);
	if (to.hp <= 0) fall(f, to, by);
	else if (brokeNow) shatter(f, by, to, el);
	return n;
}
/** Damage that is not a blow: burning, poison, a detonated charm. */
export function hurt(f: Fight, by: Unit | null, to: Unit, n: number, el: El) {
	if (to.hp <= 0) return;
	const real = Math.max(1, Math.round(n * Math.max(0.2, 1 + sum(to, 'vuln') / 100)));
	const took = Math.min(to.shield, real);
	to.shield -= took;
	to.hp = Math.max(0, to.hp - (real - took));
	f.beats.push({ t: 'hit', who: by?.uid ?? to.uid, to: to.uid, n: real, crit: false, el, weak: false, hp: to.hp, shield: to.shield, tough: to.tough, dot: true });
	if (to.hp <= 0) fall(f, to, by);
}
const soak = (by: Unit, to: Unit) => (200 + 10 * by.level) / (200 + 10 * by.level + 200 + 10 * to.level);
function shatter(f: Fight, by: Unit, to: Unit, el: El) {
	to.broken = true;
	to.charge = false;
	f.beats.push({ t: 'break', to: to.uid, el });
	const force = atkOf(by) * (1 + by.brk / 100) * soak(by, to) * (synergyBy(f.synergies, 'runners')?.tier === 2 ? 1.18 : 1);
	hurt(f, by, to, force * (to.kind === 'boss' ? 2.6 : 1.8), el);
	advance(to, el === 'ice' ? -0.45 : el === 'light' ? -0.35 : -0.25);
	if (synergyBy(f.synergies, 'prism')) for (const mate of teamOf(f)) advance(mate, 0.1);
	if (to.hp > 0) {
		if (el === 'fire' || el === 'bolt' || el === 'dark') give(f, to, { id: `brk.${el}`, name: { fire: '灼烧', bolt: '触电', dark: '侵蚀' }[el], good: false, turns: 2, dot: force * 0.7, el });
		if (el === 'wind') give(f, to, { id: 'brk.wind', name: '撕裂', good: false, turns: 2, dot: Math.min(force * 1.4, to.max * 0.05), el });
		if (el === 'light') give(f, to, { id: 'brk.light', name: '致盲', good: false, turns: 2, atk: -20 });
		if (el === 'ice') give(f, to, { id: 'brk.ice', name: '冻结', good: false, turns: 1, stun: to.kind !== 'boss', vuln: 10 });
	}
	if (by.four.includes('toon')) for (const mate of teamOf(f)) charge(f, mate, 5);
	kits[by.id as HeroId]?.broke?.(f, by, to);
}
/** The one in the middle and who stands beside it. */
export function beside(f: Fight, at: Unit): Unit[] {
	const row = f.units.filter((u) => u.foe === at.foe && (u.hp > 0 || u === at));
	const i = row.indexOf(at);
	return [row[i - 1], row[i + 1]].filter((u) => u && u.hp > 0);
}

// ---- setting out ----
const KIND = { minion: { hp: 1, atk: 0.8, tough: 30, spd: 92 }, elite: { hp: 2.7, atk: 1.05, tough: 60, spd: 96 }, boss: { hp: 8.2, atk: 1.25, tough: 120, spd: 100 } };
function foeUnit(f: Fight, spec: FoeSpec): Unit {
	const base = KIND[spec.kind];
	const grow = spec.level - 1;
	const max = Math.round(60 * base.hp * (spec.hp ?? 1) * (1 + 0.11 * grow + 0.0021 * grow * grow) * (has(f, 'thick') ? 1.25 : 1));
	const toughMax = Math.round(base.tough * (has(f, 'hard') ? 1.35 : 1));
	return {
		uid: f.nextUid++, foe: true, id: spec.art, name: spec.name, art: spec.art, el: choose(f, elList), kind: spec.kind, level: spec.level,
		max, hp: max, shield: 0, atk: 19 * base.atk * (spec.atk ?? 1) * (1 + 0.082 * grow + 0.0009 * grow * grow) * (has(f, 'fierce') ? 1.2 : 1), def: 0,
		spd: (base.spd + grow * 0.28) * (has(f, 'swift') ? 1.15 : 1), crit: 6, cdmg: 40, brk: 0, elUp: 0, heal: 0, eff: 0, rise: 0, energy: 0, full: 0, four: [],
		tough: toughMax, toughMax, weak: [...spec.weak], broken: false, trick: spec.trick, charge: false, turns: 0, stack: 0, av: 0, fx: []
	};
}
/** as it stands now: the screen keeps its own, a beat behind */
export const copyOf = (u: Unit): Unit => ({ ...u, fx: u.fx.map((fx) => ({ ...fx })) });
const fresh = (u: Unit, f: Fight) => (u.av = (10_000 / spdOf(u)) * (0.92 + rnd(f) * 0.16));
function enter(f: Fight) {
	f.units = f.units.filter((u) => !u.foe);
	const join = f.stage.waves[f.wave].map((spec) => foeUnit(f, spec));
	const coreSyn = synergyBy(f.synergies, 'core');
	for (const u of join) {
		fresh(u, f);
		if (coreSyn?.tier === 2) u.fx.push({ id: 'syn.core', name: '路由压制', good: false, turns: 2, def: -10 });
	}
	f.units.push(...join);
	f.beats.push({ t: 'wave', n: f.wave + 1, join: join.map(copyOf) });
}
export function startFight(
	stage: Stage,
	team: ReadonlyArray<{ sheet: Sheet; name: string }>,
	seed: number,
	onDutyIds?: ReadonlySet<HeroId>
): Fight {
	const synergies = synergiesOf(team.map((t) => t.sheet.id), onDutyIds);
	const runnerSyn = synergyBy(synergies, 'runners');
	const tableSyn = synergyBy(synergies, 'roundtable');
	const dutySyn = synergyBy(synergies, 'duty');
	const focusSyn = synergyBy(synergies, 'focus');
	const f: Fight = { stage, units: [], wave: 0, points: 3, pointsMax: POINTS, now: -1, turns: 0, lost: 0, over: '', seed, rolls: 0, nextUid: 1, memory: null, heat: 0, synergies, beats: [] };
	for (const { sheet, name } of team) {
		const own = fighterOf(sheet.id);
		const focusMatch = focusSyn?.el === own.el;
		const spdMul = (has(f, 'heavy') ? 0.92 : 1) * (runnerSyn ? (runnerSyn.tier === 2 ? 1.1 : 1.05) : 1);
		const u: Unit = {
			uid: f.nextUid++, foe: false, id: sheet.id, name, art: `hero-${sheet.id}`, el: own.el, kind: 'hero', level: sheet.level,
			max: sheet.hp, hp: sheet.hp, shield: 0,
			atk: sheet.atk * (dutySyn ? 1.07 : 1),
			def: sheet.def,
			spd: sheet.spd * spdMul,
			crit: sheet.crit + (tableSyn ? (tableSyn.tier === 2 ? 12 : 7) : 0),
			cdmg: sheet.cdmg,
			brk: sheet.brk + (focusMatch ? (focusSyn!.tier === 2 ? 30 : 18) : 0),
			elUp: sheet.el + (focusMatch && focusSyn!.tier === 2 ? 10 : 0),
			heal: sheet.heal + (tableSyn ? (tableSyn.tier === 2 ? 16 : 10) : 0),
			eff: sheet.eff,
			rise: sheet.rise, energy: 0, full: own.full - (sheet.rise >= 6 ? 20 : 0), four: sheet.four, tough: 0, toughMax: 0, weak: [], broken: false, trick: 'none', charge: false, turns: 0, stack: 0, av: 0, fx: []
		};
		u.energy = Math.min(u.full, u.full * 0.4 + (sheet.rise >= 2 ? 30 : 0) + (dutySyn ? 12 : 0));
		f.units.push(u);
		fresh(u, f);
		if (u.four.includes('space')) {
			f.points++;
			advance(u, 0.4);
		}
	}
	if (runnerSyn) f.points++;
	if (stage.waves.flat().some((spec) => spec.trick === 'limit')) f.pointsMax = 4;
	if (has(f, 'dry')) f.points -= 2;
	enter(f);
	for (const u of teamOf(f)) kits[u.id as HeroId]?.start?.(f, u);
	f.points = Math.max(0, Math.min(f.pointsMax, f.points));
	return f;
}
const flush = (f: Fight) => f.beats.splice(0);

/** Who comes next, and after that, and after that: the faces at the top. */
export function orderOf(f: Fight, n = 8): number[] {
	const line = f.units.filter((u) => u.hp > 0).map((u) => ({ uid: u.uid, av: u.uid === f.now ? -1 : u.av, step: 10_000 / spdOf(u) }));
	const out: number[] = [];
	while (line.length && out.length < n) {
		const first = line.reduce((a, b) => (b.av < a.av ? b : a));
		out.push(first.uid);
		first.av = Math.max(0, first.av) + first.step;
	}
	return out;
}

function settle(f: Fight): boolean {
	if (f.over) return true;
	if (!teamOf(f).length) f.over = 'lost';
	else if (!foesOf(f).length) {
		if (f.wave + 1 < f.stage.waves.length) {
			f.wave++;
			enter(f);
			return false;
		}
		f.over = 'won';
	}
	if (f.over) {
		f.now = -1;
		f.beats.push({ t: 'over', won: f.over === 'won' });
	}
	return !!f.over;
}
function wear(u: Unit) {
	for (const fx of u.fx) fx.turns--;
	u.fx = u.fx.filter((fx) => fx.turns > 0);
}
/** Goes on until a partner has to decide, or it is over. */
export function run(f: Fight): Beat[] {
	for (let guardrail = 0; guardrail < 400 && !settle(f) && f.now < 0; guardrail++) {
		const line = f.units.filter((u) => u.hp > 0);
		const next = line.reduce((a, b) => (b.av < a.av || (b.av === a.av && !b.foe && a.foe) ? b : a));
		const past = next.av;
		for (const u of line) u.av -= past;
		next.av = 10_000 / spdOf(next);
		f.beats.push({ t: 'turn', who: next.uid });
		for (const fx of [...next.fx]) {
			if (next.hp <= 0) break;
			if (fx.dot) hurt(f, null, next, fx.dot, fx.el ?? 'fire');
			if (fx.regen) heal(f, next, next, fx.regen);
		}
		if (next.hp <= 0) continue;
		next.turns++;
		if (next.fx.some((fx) => fx.stun)) {
			f.beats.push({ t: 'say', who: next.uid, text: '动不了' });
			if (next.foe) recover(next);
			wear(next);
			continue;
		}
		if (!next.foe) {
			if (next.shield && next.turns % 3 === 0) next.shield = Math.round(next.shield * 0.7);
			f.now = next.uid;
			break;
		}
		recover(next);
		foeTurn(f, next);
		wear(next);
	}
	return flush(f);
}
/** One that was broken stands again at its next turn. */
function recover(u: Unit) {
	if (!u.broken) return;
	u.broken = false;
	u.tough = u.toughMax;
}

// ---- the other side ----
function aim(f: Fight): Unit {
	const team = teamOf(f);
	const loud = team.find((u) => u.fx.some((fx) => fx.taunt));
	if (loud && roll(f, 0.8)) return loud;
	return choose(f, team);
}
const TELLS: Partial<Record<Trick, string>> = { slow: '沙漏翻过来了', limit: '红灯！都不许动', cut: '线缆绷紧了', refuse: '印章举起来了', down: '机房在冒烟', auth: '锁眼睁开了', rage: '眼睛红了', summon: '在叫帮手' };
export const tellOf = (u: Unit) => TELLS[u.trick] ?? '在蓄力';
function foeTurn(f: Fight, u: Unit) {
	const team = teamOf(f);
	const move = (name: string, at: Unit[]) => f.beats.push({ t: 'move', who: u.uid, name, kind: 'foe', at: at.map((one) => one.uid) });
	const big = u.kind === 'boss' ? 1 : 0.8;
	if (u.charge) {
		u.charge = false;
		switch (u.trick) {
			case 'slow': {
				move('倒转沙漏', team);
				for (const one of team) {
					hit(f, u, one, { k: 1.25 * big, kind: 'foe' });
					advance(one, -0.3);
				}
				return;
			}
			case 'limit': {
				move('全线限流', team);
				for (const one of team) hit(f, u, one, { k: (0.9 + f.heat * 0.16) * big, kind: 'foe' });
				f.heat = 0;
				return;
			}
			case 'cut': {
				move('拔线', team);
				for (const one of team) {
					hit(f, u, one, { k: 1.05 * big, kind: 'foe' });
					charge(f, one, -30);
				}
				return;
			}
			case 'refuse': {
				const at = aim(f);
				move('驳回', [at]);
				hit(f, u, at, { k: 2.1 * big, kind: 'foe' });
				give(f, at, { id: 'sealed', name: '封印', good: false, turns: 2, sealed: true });
				return;
			}
			case 'down': {
				move('过载爆燃', team);
				for (const one of team) {
					hit(f, u, one, { k: 0.95 * big, kind: 'foe' });
					give(f, one, { id: 'burn', name: '灼烧', good: false, turns: 2, dot: u.atk * 0.28, el: 'fire' });
				}
				return;
			}
			case 'auth': {
				const at = aim(f);
				move('锁链穿心', [at, ...beside(f, at)]);
				hit(f, u, at, { k: 2.2 * big, kind: 'foe' });
				for (const one of beside(f, at)) hit(f, u, one, { k: 1 * big, kind: 'foe' });
				return;
			}
			default: {
				const at = aim(f);
				move('重击', [at]);
				hit(f, u, at, { k: 2.6 * big, kind: 'foe' });
				return;
			}
		}
	}
	const often = u.kind === 'boss' ? 3 : u.kind === 'elite' ? 4 : 0;
	if (often && u.turns % often === 0) {
		if (u.trick === 'summon' && foesOf(f).length < 4) {
			const help = f.stage.waves.flat().find((spec) => spec.kind === 'minion') ?? { ...f.stage.waves[f.wave][0], kind: 'minion' as const, trick: 'none' as const, hp: 1, atk: 1 };
			move('叫来帮手', []);
			const one = foeUnit(f, help);
			f.units.push(one);
			fresh(one, f);
			f.beats.push({ t: 'join', join: [copyOf(one)] });
			return;
		}
		u.charge = true;
		f.beats.push({ t: 'say', who: u.uid, text: tellOf(u) });
		return;
	}
	if (u.trick === 'rage' && u.hp < u.max / 2 && !u.fx.some((fx) => fx.id === 'rage')) give(f, u, { id: 'rage', name: '发怒', good: true, turns: 99, atk: 25, spd: 10 });
	if (u.trick === 'down' && u.hp < u.max * 0.6 && u.turns % 4 === 1) heal(f, u, u, u.max * 0.05);
	if (u.kind !== 'minion' && roll(f, 0.34)) {
		move('横扫', team);
		for (const one of team) hit(f, u, one, { k: 0.72, kind: 'foe' });
		return;
	}
	const at = aim(f);
	move('攻击', [at]);
	hit(f, u, at, { k: 1.25, kind: 'foe' });
}

// ---- the partners' moves ----
export const sealed = (u: Unit) => u.fx.some((fx) => fx.sealed);
export const canSkill = (f: Fight, u: Unit) => f.points > 0 && !sealed(u);
function after(f: Fight, u: Unit, kind: 'basic' | 'skill' | 'ult') {
	for (const mate of teamOf(f)) kits[mate.id as HeroId]?.after?.(f, mate, u, kind);
	if (kind === 'skill' && u.four.includes('academy')) charge(f, u, 6);
	if (kind === 'ult' && u.four.includes('cyber')) advance(u, 0.25);
	const studioSyn = synergyBy(f.synergies, 'studio');
	if (kind === 'ult' && studioSyn) {
		const gain = studioSyn.tier === 2 ? 7 : 5;
		for (const mate of teamOf(f)) if (mate !== u) charge(f, mate, gain);
	}
}
/** The one whose turn it is strikes, or uses the skill; then on until the next decision. */
export function act(f: Fight, kind: 'basic' | 'skill', target: number): Beat[] {
	const u = f.now < 0 ? undefined : unitOf(f, f.now);
	if (!u || f.over) return [];
	const kit = kits[u.id as HeroId];
	const use = kind === 'skill' && canSkill(f, u) ? 'skill' : 'basic';
	const move = kit[use];
	const side = move.at === 'mate' ? teamOf(f) : foesOf(f);
	const at = side.find((one) => one.uid === target) ?? (move.at === 'mate' ? u : side[0]);
	if (!at) return [];
	f.points = Math.max(0, Math.min(f.pointsMax, f.points + (use === 'skill' ? -1 : 1)));
	f.beats.push({ t: 'move', who: u.uid, name: move.name, kind: use, at: move.at === 'all' || move.at === 'team' ? [] : [at.uid] });
	move.run(f, u, at);
	charge(f, u, use === 'skill' ? 30 : 22);
	if (use === 'skill') {
		f.memory = { who: u.uid, at: at.uid };
		f.heat++;
	}
	after(f, u, use);
	f.turns++;
	wear(u);
	f.now = -1;
	return run(f);
}
export const ready = (u: Unit) => !u.foe && u.hp > 0 && u.energy >= u.full;
/** An ultimate waits for nobody's turn. */
export function burst(f: Fight, uid: number, target: number): Beat[] {
	const u = unitOf(f, uid);
	if (!u || !ready(u) || f.over) return [];
	const move = kits[u.id as HeroId].ult;
	const at = (move.at === 'mate' ? teamOf(f) : foesOf(f)).find((one) => one.uid === target) ?? foesOf(f)[0];
	if (!at) return [];
	u.energy = 0;
	f.beats.push({ t: 'energy', to: u.uid, energy: 0 }, { t: 'move', who: u.uid, name: move.name, kind: 'ult', at: move.at === 'all' || move.at === 'team' ? [] : [at.uid] });
	move.run(f, u, at);
	after(f, u, 'ult');
	// the one who was to decide may have won it already, or a wave is through
	const beats = flush(f);
	if (settle(f) || f.now < 0) return [...beats, ...flush(f), ...(f.over ? [] : run(f))];
	return [...beats, ...flush(f)];
}

// ---- left to itself ----
export const lowest = (list: readonly Unit[]) => [...list].sort((a, b) => a.hp / a.max - b.hp / b.max)[0];
/** Whom to strike: what is nearly down, then what fears the element, then what threatens most. */
export function preyOf(f: Fight, u: Unit): Unit {
	const score = (one: Unit) => (weakOf(one).includes(u.el) ? 3 : 0) + (one.charge ? 2.5 : 0) + (one.broken ? 1 : 0) + (1 - one.hp / one.max) * 2 + (one.kind === 'boss' ? 0.5 : 0) + (one.hp < atkOf(u) ? 2 : 0);
	return [...foesOf(f)].sort((a, b) => score(b) - score(a))[0];
}
export function autoUlt(f: Fight): { uid: number; at: number } | null {
	for (const u of teamOf(f).filter(ready)) {
		const kit = kits[u.id as HeroId];
		if (kit.wait?.(f, u)) continue;
		return { uid: u.uid, at: kit.ult.at === 'mate' ? lowest(teamOf(f)).uid : preyOf(f, u).uid };
	}
	return null;
}
export function autoMove(f: Fight): { kind: 'basic' | 'skill'; at: number } {
	const u = unitOf(f, f.now);
	const kit = kits[u.id as HeroId];
	const wish = canSkill(f, u) && (kit.want?.(f, u) ?? f.points > 1);
	const move = wish ? kit.skill : kit.basic;
	return { kind: wish ? 'skill' : 'basic', at: move.at === 'mate' ? (kit.mate?.(f, u) ?? lowest(teamOf(f))).uid : preyOf(f, u).uid };
}
/** The whole fight without anybody looking: for the tests and for 扫荡. */
export function playOut(f: Fight, limit = 600): Fight {
	run(f);
	for (let i = 0; i < limit && !f.over; i++) {
		const ult = autoUlt(f);
		if (ult) burst(f, ult.uid, ult.at);
		else {
			const move = autoMove(f);
			act(f, move.kind, move.at);
		}
	}
	return f;
}
export const setName = (id: StyleId) => sets.find((one) => one.id === id)?.name ?? '';

export type BreakPreview = 'break' | 'weak' | 'none';

/** Predict whether the active partner's basic or skill hits the aimed foe's weakness and breaks toughness right away. */
export function breakPreviewOf(
	who: Unit | null | undefined,
	foe: Unit | null | undefined,
	kind: 'basic' | 'skill',
	moveAt: 'foe' | 'mate' | 'all' | 'team'
): BreakPreview {
	if (!who || !foe || !foe.foe || foe.hp <= 0 || foe.broken || !foe.toughMax) return 'none';
	if (moveAt === 'mate' || moveAt === 'team') return 'none';
	if (!weakOf(foe).includes(who.el)) return 'none';
	const base = kind === 'basic' ? 10 : 20;
	const drop = base * (1 + (who.brk ?? 0) / 100);
	return drop >= foe.tough ? 'break' : 'weak';
}
