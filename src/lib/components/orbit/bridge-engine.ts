/** The rules of 舰桥值班, apart from the screen: what is dealt next, what an answer does, when a watch
 * ends and what it pays. A watch is plain data, so that it can be put aside and taken up again. */
import type { OrbitSave } from '$lib/apis/hermes';
import { cardOf, cards, endings, gauges, read, type Answer, type Card, type EndingId, type Gauge, type GearId } from './bridge-data';
import { heroOf, type HeroId } from './heroes';
import { masterBonus } from './mastery';
import { hash, pick, pickWeighted, seeded } from './rand';
import { add, addToday, atLeast, earn, num, today } from './save';

export type Levels = Record<Gauge, number>;
export type LiveKind = 'errand' | 'report' | 'mission' | 'task';
/** Something real that waits or runs in HaloWebUI, dealt among the made-up ones. */
export interface Live {
	kind: LiveKind;
	key: string;
	name: string;
	art: string;
	text: string;
	left: Answer;
	right: Answer;
	href?: string;
}
/** The card on the desk, settled when it is dealt: it reads the same after a break. */
export interface Dealt {
	id: string;
	name: string;
	art: string;
	/** who tells it, when the picture shows something else */
	face?: string;
	text: string;
	left: Answer;
	right: Answer;
	live?: Pick<Live, 'kind' | 'key' | 'href'>;
}
export interface Watch {
	seed: number;
	/** cards answered */
	turn: number;
	g: Levels;
	cast: HeroId[];
	gear: GearId[];
	/** what in the drawer has done its one turn */
	used: GearId[];
	swaps: number;
	/** cards answered in all the watches before */
	known: number;
	seen: string[];
	due: Array<{ id: string; at: number }>;
	lives: string[];
	helped: number;
	now: Dealt | null;
	over?: EndingId;
}
export type Side = 'left' | 'right';

/** a hand-over is accepted from this card on */
export const SHIFT = 30;
/** every so often a real thing lies on the desk */
const LIVE_EACH = 6;
const LIVE_AT = 3;
export const SWAPS = 3;
export const HELP = 12;
const STEADY: [number, number] = [40, 60];

export function start(opts: { seed: number; g: Levels; cast: HeroId[]; gear: GearId[]; known: number }): Watch {
	return {
		...opts,
		g: { ...opts.g },
		cast: opts.cast.length ? opts.cast : ['halo'],
		turn: 0,
		used: [],
		swaps: opts.gear.includes('dice') ? SWAPS : 0,
		seen: [],
		due: [],
		lives: [],
		helped: 0,
		now: null
	};
}
const randOf = (w: Watch, what: string) => seeded(hash(`${w.seed}.${w.turn}.${w.seen.length}.${what}`));

function spoken(w: Watch, c: Card): Dealt {
	const base = { id: c.id, text: c.text, left: c.left, right: c.right };
	if (typeof c.by === 'object') return { ...base, name: c.by.name, art: c.by.art };
	const last = w.now?.name;
	const others = w.cast.filter((id) => heroOf(id).name !== last);
	const id = c.by === '*' ? pick(others.length ? others : w.cast, randOf(w, 'who')) : c.by;
	const self = c.pose ? `pose-${id}-${c.pose}` : `hero-${id}-0`;
	return { ...base, name: heroOf(id).name, art: c.art ?? self, ...(c.art ? { face: `hface-${id}` } : {}) };
}
const mayCome = (w: Watch, c: Card) =>
	!c.chained && c.after <= w.known && (typeof c.by === 'object' || c.by === '*' || w.cast.includes(c.by));

/** Whether the next card may be a real one: what followed from an answer goes first. */
export const wantsLive = (w: Watch) => w.turn % LIVE_EACH === LIVE_AT && !w.due.some((d) => d.at <= w.turn);

export function deal(w: Watch, live: Live | null = null): Dealt {
	const due = w.due.filter((d) => d.at <= w.turn).sort((a, b) => a.at - b.at)[0];
	if (due) {
		w.due = w.due.filter((d) => d !== due);
		w.seen.push(due.id);
		return (w.now = spoken(w, cardOf(due.id)!));
	}
	if (live && wantsLive(w)) {
		const { kind, key, href, ...told } = live;
		w.lives.push(key);
		return (w.now = { id: `live.${kind}`, ...told, live: { kind, key, ...(href ? { href } : {}) } });
	}
	const all = cards.filter((c) => mayCome(w, c));
	let left = all.filter((c) => !w.seen.includes(c.id));
	if (!left.length) {
		// a very long watch: the desk starts over
		w.seen = [];
		left = all;
	}
	// what was unlocked last comes a little sooner
	const next = pickWeighted(left, (c) => (c.after ? 1.6 : 1), randOf(w, 'card'));
	w.seen.push(next.id);
	return (w.now = spoken(w, next));
}

/** The longer the watch, the harder everything hits. */
export const weight = (turn: number) => 1 + Math.min(0.9, turn * 0.018);
const SOFT: Partial<Record<GearId, Gauge>> = { tea: 'm', toolbox: 'h', jar: 'f', sticky: 'n' };
/** What an answer would do, all told. */
export function effectOf(w: Watch, side: Side): Levels {
	const by = w.now?.[side].by ?? { f: 0, m: 0, h: 0, n: 0 };
	const soft = new Set(w.gear.map((id) => SOFT[id]));
	return Object.fromEntries(
		gauges.map(({ id }) => [id, Math.round(by[id] * weight(w.turn) * (by[id] < 0 && soft.has(id) ? 0.75 : 1))])
	) as Levels;
}

export interface Outcome {
	by: Levels;
	/** what held a gauge at its end */
	held: GearId[];
}
const clamp = (n: number) => Math.max(0, Math.min(100, n));
export function answer(w: Watch, side: Side): Outcome {
	const out: Outcome = { by: effectOf(w, side), held: [] };
	const said = w.now?.[side];
	if (!said || w.over) return out;
	const hold = (id: GearId) => {
		if (!w.gear.includes(id) || w.used.includes(id)) return false;
		w.used.push(id);
		out.held.push(id);
		return true;
	};
	w.turn++;
	for (const { id } of gauges) {
		w.g[id] = clamp(w.g[id] + out.by[id]);
		if (w.over || (w.g[id] > 0 && w.g[id] < 100)) continue;
		if (w.g[id] <= 0 && hold('cactus')) w.g[id] = 10;
		else if (w.g[id] >= 100 && hold('anchor')) w.g[id] = 90;
		else w.over = endings.find((e) => e.edge?.[0] === id && e.edge[1] === (w.g[id] <= 0 ? 0 : 100))!.id;
	}
	if (said.end) w.over = said.end;
	if (said.later) w.due.push({ id: said.later.id, at: w.turn + said.later.in - 1 });
	return out;
}
/** A real thing was settled: every gauge comes a step nearer to the middle. */
export function steady(w: Watch) {
	w.helped++;
	for (const { id } of gauges) w.g[id] += Math.sign(50 - w.g[id]) * Math.min(HELP, Math.abs(50 - w.g[id]));
}
export function swap(w: Watch): boolean {
	if (w.swaps < 1 || w.over || w.now?.live) return false;
	w.swaps--;
	return true;
}
export const mayHandOver = (w: Watch) => !w.over && w.turn >= SHIFT;
export function handOver(w: Watch) {
	if (mayHandOver(w)) w.over = gauges.every(({ id }) => w.g[id] >= STEADY[0] && w.g[id] <= STEADY[1]) ? 'scale' : 'dawn';
}
export const edgeOf = (level: number) => level <= 20 || level >= 80;

// ---- what the day brings to the desk ----
export interface Morning {
	/** percent left in the partners' quotas; null: not known, or no such account */
	fuel: number | null;
	done: number;
	bad: number;
	unread: number;
	/** whether tasks are known at all for this account */
	tasks: boolean;
}
export interface Reason {
	gauge: Gauge;
	by: number;
	text: string;
}
export function morningOf(f: Morning): { g: Levels; why: Reason[] } {
	const why: Reason[] = [];
	if (f.fuel !== null) why.push({ gauge: 'f', by: Math.round((f.fuel - 50) * 0.3), text: `额度平均剩 ${Math.round(f.fuel)}%` });
	if (f.tasks) {
		why.push({ gauge: 'm', by: f.done ? Math.min(15, f.done * 3) : -4, text: f.done ? `今天做完 ${f.done} 件任务` : '今天还没有做完的任务' });
		why.push({ gauge: 'h', by: f.bad ? -Math.min(15, f.bad * 5) : 5, text: f.bad ? `${f.bad} 处故障没修` : '定时任务都正常' });
		why.push({ gauge: 'n', by: f.unread ? -Math.min(12, f.unread * 4) : 5, text: f.unread ? `${f.unread} 份报告没看` : '报告都看过了' });
	}
	const g: Levels = { f: 50, m: 50, h: 50, n: 50 };
	for (const one of why) g[one.gauge] += one.by;
	return { g, why };
}

// ---- what it pays ----
export const PAID_A_DAY = 4;
const PER_CARD = 2;
const PAID_CARDS = 80;
const NEW_ENDING = 150;
const FULL: EndingId[] = ['dawn', 'scale', 'whale', 'cat', 'pirate', 'letter', 'hole', 'loop'];
export const paidLeft = (s: OrbitSave) => Math.max(0, PAID_A_DAY - today(s, 'watch'));
export const endingKey = (id: EndingId) => `br.e.${id}`;
export const endingsSeen = (s: OrbitSave) => endings.filter((e) => num(s, endingKey(e.id)) > 0).length;
export const cardKey = (id: string) => `br.c.${id}`;
export const cardsSeen = (s: OrbitSave) => cards.filter((c) => num(s, cardKey(c.id)) > 0).length;
export interface Pay {
	coins: number;
	/** never came to this end before */
	fresh: boolean;
	best: boolean;
}
/** To be used inside `change`. */
export function settle(s: OrbitSave, w: Watch): Pay {
	const end = w.over!;
	const fresh = !num(s, endingKey(end));
	const best = w.turn > num(s, 'br.best');
	// one who hands over in time, or comes to a tale's end, is paid in full; a wreck half as much
	const base = paidLeft(s) ? Math.min(PAID_CARDS, w.turn) * PER_CARD * (FULL.includes(end) ? 1.5 : 0.75) : 0;
	const coins = Math.round((base + (fresh ? NEW_ENDING : 0)) * (1 + masterBonus(s, 'bridge')));
	earn(s, coins);
	add(s, 'br.n');
	add(s, 'br.cards', w.turn);
	if (w.helped) add(s, 'br.real', w.helped);
	add(s, endingKey(end));
	atLeast(s, 'br.best', w.turn);
	for (const id of new Set(w.seen)) atLeast(s, cardKey(id), 1);
	addToday(s, 'watch');
	addToday(s, 'deskcard', w.turn);
	return { coins, fresh, best };
}
export { read };
