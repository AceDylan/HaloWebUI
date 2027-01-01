/** 每周颁奖: a week of finished tasks, over since its Sunday night: who did most, what each was best
 * at, and which records fell. */
import type { OrbitSave } from '$lib/apis/hermes';
import { countBy, dayAfter, mondayOf, most, type Trip } from './deeds';
import { add, earn, own } from './save';

/** The first week there is a prize for. */
export const WEEKS_FROM = '2026-12-21';

export interface Award {
	id: string;
	name: string;
	text: string;
}
export interface Week {
	/** its Monday */
	key: string;
	/** 12.21 – 12.27 */
	dates: string;
	total: number;
	by: [number, number, number];
	/** hours under way, all together */
	hours: number;
	/** pilots, most tasks first */
	order: number[];
	/** by pilot */
	awards: Award[];
	records: string[];
	/** more or fewer than the week before; null when there was none */
	change: number | null;
}

const short = (day: string) => day.slice(5).replace(/^0/, '').replace('-0', '.').replace('-', '.');
const minutesText = (minutes: number) => {
	const all = Math.max(1, Math.round(minutes));
	return all < 60 ? `${all} 分钟` : `${Math.floor(all / 60)} 小时${all % 60 ? ` ${all % 60} 分` : ''}`;
};
const middle = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const isNight = (t: Trip) => {
	const hour = new Date(t.at * 1000).getHours();
	return hour >= 22 || hour < 6;
};

/** What one can be best at: the value (0: not in the running), and how it is told. */
const fields: Array<{ id: string; name: string; of: (mine: Trip[]) => number; tell: (value: number) => string }> = [
	{ id: 'far', name: '远航奖', of: (mine) => most(mine.map((t) => t.minutes ?? 0)), tell: (v) => `一趟飞了 ${minutesText(v)}` },
	{ id: 'deep', name: '深挖奖', of: (mine) => most(mine.map((t) => t.work)), tell: (v) => `一趟做了 ${v} 个动作` },
	{ id: 'owl', name: '夜班奖', of: (mine) => mine.filter(isNight).length, tell: (v) => `深夜交了 ${v} 份报告` },
	{
		id: 'quick',
		name: '快手奖',
		of: (mine) => {
			const known = mine.flatMap((t) => (t.minutes ? [t.minutes] : []));
			return known.length >= 3 ? 1 / middle(known) : 0;
		},
		tell: (v) => `一般 ${minutesText(1 / v)}就交活`
	},
	{ id: 'steady', name: '全勤奖', of: (mine) => new Set(mine.map((t) => t.day)).size, tell: (v) => `${v} 天都在出勤` }
];

function awardsOf(trips: readonly Trip[], order: number[]): Award[] {
	const mine = [0, 1, 2].map((who) => trips.filter((t) => t.who === who));
	const values = fields.map((f) => mine.map(f.of));
	const given = new Set<string>();
	const awards: Award[] = [];
	// the one with the fewest tasks picks first: the busiest is best at most things anyway
	for (const who of [...order].reverse()) {
		if (!mine[who].length) {
			awards[who] = { id: 'rest', name: '休假中', text: '这周没有出勤' };
			continue;
		}
		const best = fields.findIndex((f, i) => !given.has(f.id) && values[i][who] > 0 && values[i][who] >= Math.max(...values[i]));
		const at = best >= 0 ? best : fields.findIndex((f) => f.id === 'steady');
		if (best >= 0) given.add(fields[at].id);
		awards[who] = { id: fields[at].id, name: best >= 0 ? fields[at].name : '同行奖', text: fields[at].tell(values[at][who]) };
	}
	return awards;
}

/** Every week that is over, oldest first, from the first with a task in it. */
export function weeksOf(trips: readonly Trip[], now = Date.now() / 1000): Week[] {
	if (!trips.length) return [];
	const thisWeek = mondayOf(now);
	const byWeek = new Map<string, Trip[]>();
	for (const t of trips) byWeek.set(t.week, [...(byWeek.get(t.week) ?? []), t]);
	const weeks: Week[] = [];
	let record = { total: 0, day: 0, far: 0, deep: 0 };
	for (let key = trips[0].week; key < thisWeek; key = dayAfter(key, 7)) {
		const list = byWeek.get(key) ?? [];
		const by: Week['by'] = [0, 0, 0];
		for (const t of list) by[t.who]++;
		const order = [0, 1, 2].sort((a, b) => by[b] - by[a] || a - b);
		const days = countBy(list, (t) => t.day);
		const now_ = { total: list.length, day: most(days.values()), far: most(list.map((t) => t.minutes ?? 0)), deep: most(list.map((t) => t.work)) };
		const records: string[] = [];
		if (weeks.length) {
			if (now_.total > record.total) records.push(`一周 ${now_.total} 件，历来最多`);
			if (now_.day > record.day) records.push(`一天 ${now_.day} 件，历来最多`);
			if (record.far && now_.far > record.far) records.push(`一趟 ${minutesText(now_.far)}，历来最久`);
			if (record.deep && now_.deep > record.deep) records.push(`一趟 ${now_.deep} 个动作，历来最多`);
		}
		weeks.push({
			key,
			dates: `${short(key)} – ${short(dayAfter(key, 6))}`,
			total: list.length,
			by,
			hours: Math.round(list.reduce((sum, t) => sum + (t.minutes ?? 0), 0) / 6) / 10,
			order,
			awards: awardsOf(list, order),
			records,
			change: weeks.length ? list.length - weeks[weeks.length - 1].total : null
		});
		record = { total: Math.max(record.total, now_.total), day: Math.max(record.day, now_.day), far: Math.max(record.far, now_.far), deep: Math.max(record.deep, now_.deep) };
	}
	return weeks;
}

export const weekCoins = (week: Week) => Math.min(900, 150 + week.total * 3) + week.records.length * 100;
const mark = (key: string) => `wk.${key}`;
export const weekTaken = (s: OrbitSave, key: string) => s.own.includes(mark(key));
/** Those with a prize still to fetch, oldest first. */
export const weeksWaiting = (s: OrbitSave, weeks: readonly Week[]) => weeks.filter((w) => w.key >= WEEKS_FROM && w.total > 0 && !weekTaken(s, w.key));
export const weeksTaken = (s: OrbitSave) => s.own.filter((id) => /^wk\.\d/.test(id)).length;
/** To be used inside `change`. */
export function takeWeek(s: OrbitSave, week: Week) {
	if (weekTaken(s, week.key)) return;
	own(s, mark(week.key));
	earn(s, weekCoins(week));
	if (week.records.length) add(s, 'candy.in');
}

/** One flower a week, for whom one likes: it counts as much as two presents in the dormitory. */
export const FLOWER_HEARTS = 2;
const flowerMark = (key: string, who: number) => `wf.${key}.${who}`;
export const flowerOf = (s: OrbitSave, key: string) => [0, 1, 2].find((who) => s.own.includes(flowerMark(key, who))) ?? -1;
export function giveFlower(s: OrbitSave, key: string, who: number) {
	if (flowerOf(s, key) >= 0) return;
	own(s, flowerMark(key, who));
	add(s, `heart.${who}`, FLOWER_HEARTS);
}
