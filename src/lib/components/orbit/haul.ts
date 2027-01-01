/** 补给: what real work in each part of HaloWebUI brings to 星港, beside the crates of background
 * tasks (orbit.ts). Counted from what the server says was done (`totals`), so it is the same on
 * every device and a thing done brings its piece once. */
import type { OrbitSave, OrbitTotals } from '$lib/apis/hermes';
import { heroDeeds, heroes } from './heroes';
import { crew, SPARES } from './orbit';
import { dayKey, hash, seeded, shuffle } from './rand';
import { add, atLeast, earn } from './save';
import type { Module } from './styles';

export interface HaulKind {
	module: Module;
	/** how many times it was done, all told */
	done: (t: Partial<OrbitTotals>) => number;
	unit: string;
	gives: string;
	icon: string;
	/** inside `change` */
	pay: (s: OrbitSave, times: number, upTo: number) => void;
}
const sum = (models: Record<string, number> | undefined) => Object.values(models ?? {}).reduce((n, one) => n + (Number(one) || 0), 0);

export const hauls: HaulKind[] = [
	{ module: 'chat', done: (t) => sum(t.models), unit: '次回答', gives: '2 星币', icon: 'icon-coin', pay: (s, n) => earn(s, n * 2) },
	{ module: 'answer', done: (t) => t.asks ?? 0, unit: '次精答', gives: '1 只蓝虾饵', icon: 'icon-shrimp', pay: (s, n) => add(s, 'shrimp.in', n) },
	{ module: 'discuss', done: (t) => t.discussions ?? 0, unit: '场讨论', gives: '4 块合金', icon: 'icon-alloy', pay: (s, n) => add(s, 'alloy.in', n * 4) },
	{ module: 'image', done: (t) => t.pictures ?? 0, unit: '张图', gives: '5 星币', icon: 'icon-coin', pay: (s, n) => earn(s, n * 5) },
	{
		module: 'video',
		done: (t) => t.films ?? 0,
		unit: '条视频',
		gives: '1 个飞船零件',
		icon: 'icon-blueprint',
		// which one depends on the film's number alone
		pay: (s, n, upTo) => Array.from({ length: n }, (_, i) => add(s, `part.${SPARES[hash(`film.${upTo - i}`) % SPARES.length]}`))
	},
	{ module: 'team', done: (t) => t.teams ?? 0, unit: '次协作', gives: '1 颗星糖', icon: 'icon-candy', pay: (s, n) => add(s, 'candy.in', n) },
	{ module: 'auto', done: (t) => t.autos ?? 0, unit: '次分流', gives: '8 星币', icon: 'icon-coin', pay: (s, n) => earn(s, n * 8) }
];
export const haulOf = (module: Module) => hauls.find((one) => one.module === module);

/** The first time only a taste of what was done before; later at most this many at once. */
const FIRST = 5;
const MOST = 50;
const keyOf = (kind: HaulKind) => `haul.${kind.module}`;
export function haulWaiting(s: OrbitSave, t: Partial<OrbitTotals>, kind: HaulKind): number {
	const done = kind.done(t);
	const taken = s.n[keyOf(kind)];
	return Math.max(0, Math.min(done - (taken ?? 0), taken === undefined ? FIRST : MOST));
}
export const haulsWaiting = (s: OrbitSave, t: Partial<OrbitTotals>) => hauls.reduce((n, kind) => n + haulWaiting(s, t, kind), 0);
/** Inside `change`. */
export function takeHauls(s: OrbitSave, t: Partial<OrbitTotals>, only: readonly HaulKind[] = hauls) {
	for (const kind of only) {
		const times = haulWaiting(s, t, kind);
		if (!times) continue;
		const done = kind.done(t);
		kind.pay(s, times, done);
		atLeast(s, keyOf(kind), done);
	}
}

const VISITORS = 4;
/** Who of the other partners is about in the port today: some of those who have answered, by the day. */
export function visitorsOf(models: Record<string, number> | undefined, day = dayKey()): number[] {
	const deeds = heroDeeds(models, []);
	const known = heroes.map((_, who) => who).filter((who) => who >= crew.length && deeds.has(heroes[who].id));
	return shuffle(known, seeded(hash(`visit.${day}`))).slice(0, VISITORS);
}
