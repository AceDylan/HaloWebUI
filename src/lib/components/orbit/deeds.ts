/** What the log of finished tasks adds up to: days in a row, the longest flight, the fullest week.
 * The medals (feats.ts), the stamps (stamps.ts) and the weekly awards (weeks.ts) read it. Days and
 * weeks are those of this device, and a task belongs to the moment its report came. */
import type { RunnerVoyage } from '$lib/apis/hermes';
import { pilotOf } from './pilots';
import { dayKey } from './rand';

export interface Trip {
	id: string;
	who: number;
	/** seconds: when it set out, and when its report came */
	from: number;
	at: number;
	/** minutes under way; undefined when nobody wrote it down */
	minutes?: number;
	/** how many things were done on the way */
	work: number;
	/** the day and the week (its Monday) the report came, as 2027-01-31 */
	day: string;
	week: string;
}

export const dayOf = (seconds: number) => dayKey(0, new Date(seconds * 1000));
export const mondayOf = (seconds: number) => {
	const date = new Date(seconds * 1000);
	return dayKey(-((date.getDay() + 6) % 7), date);
};
/** Midnight here, in seconds, at the start of a day written as 2027-01-31, `offset` days on. */
export const startOf = (day: string, offset = 0) => {
	const [y, m, d] = day.split('-').map(Number);
	return new Date(y, m - 1, d + offset).getTime() / 1000;
};
export const dayAfter = (day: string, offset = 1) => dayOf(startOf(day, offset) + 1);

/** In the order the reports came. */
export function tripsOf(voyages: readonly RunnerVoyage[]): Trip[] {
	const trips: Trip[] = [];
	for (const v of voyages) {
		const who = pilotOf(v.agent);
		if (who < 0) continue;
		const at = v.at + (v.duration_s ?? 0);
		trips.push({
			id: v.id,
			who,
			from: v.at,
			at,
			minutes: v.duration_s === undefined ? undefined : v.duration_s / 60,
			work: v.tool_calls ?? 0,
			day: dayOf(at),
			week: mondayOf(at)
		});
	}
	return trips.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

export const countBy = <T>(list: readonly T[], key: (one: T) => string) => {
	const out = new Map<string, number>();
	for (const one of list) out.set(key(one), (out.get(key(one)) ?? 0) + 1);
	return out;
};
export const most = (values: Iterable<number>) => {
	let best = 0;
	for (const value of values) if (value > best) best = value;
	return best;
};

/** The most days in a row among days written as 2027-01-31. */
export function longestRow(days: Iterable<string>): number {
	const all = new Set(days);
	let best = 0;
	for (const day of all) {
		if (all.has(dayAfter(day, -1))) continue;
		let n = 1;
		while (all.has(dayAfter(day, n))) n++;
		best = Math.max(best, n);
	}
	return best;
}

export interface Deeds {
	tasks: [number, number, number];
	total: number;
	/** days on which all three brought a report */
	trio: number;
	/** the most days in a row with a report */
	row: number;
	day: number;
	week: number;
	/** minutes */
	longest: number;
	work: number;
	// those nobody is told how to do
	owl: boolean;
	dawn: boolean;
	newyear: boolean;
	midnight: boolean;
	/** reports of all three within an hour */
	triple: boolean;
	/** the most reports of one weekend */
	weekend: number;
}

export function deedsOf(trips: readonly Trip[]): Deeds {
	const tasks: Deeds['tasks'] = [0, 0, 0];
	const crews = new Map<string, Set<number>>();
	const last = [-Infinity, -Infinity, -Infinity];
	const weekend: Trip[] = [];
	let triple = false;
	let owl = false;
	let dawn = false;
	let midnight = false;
	for (const t of trips) {
		tasks[t.who]++;
		if (!crews.has(t.day)) crews.set(t.day, new Set());
		crews.get(t.day)?.add(t.who);
		last[t.who] = t.at;
		triple ||= t.at - Math.min(...last) <= 3600;
		const set_out = new Date(t.from * 1000);
		const hour = set_out.getHours();
		owl ||= hour >= 2 && hour < 5;
		dawn ||= hour >= 5 && hour < 8;
		midnight ||= hour === 0 && set_out.getMinutes() < 10;
		if (new Date(t.at * 1000).getDay() % 6 === 0) weekend.push(t);
	}
	return {
		tasks,
		total: trips.length,
		trio: [...crews.values()].filter((who) => who.size === 3).length,
		row: longestRow(crews.keys()),
		day: most(countBy(trips, (t) => t.day).values()),
		week: most(countBy(trips, (t) => t.week).values()),
		longest: Math.floor(most(trips.map((t) => t.minutes ?? 0))),
		work: most(trips.map((t) => t.work)),
		owl,
		dawn,
		midnight,
		newyear: trips.some((t) => t.day.endsWith('-01-01')),
		triple,
		weekend: most(countBy(weekend, (t) => t.week).values())
	};
}
