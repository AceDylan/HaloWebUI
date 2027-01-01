/** 集邮册: each finished task brings one stamp. Who did it, when the report came and how long it took
 * settle which, so nothing is drawn by chance and every device sees the same book; a few days of the
 * year and a few feats have stamps of their own. Pictures: static/port/stamp-<who>-<time>.webp */
import type { OrbitSave } from '$lib/apis/hermes';
import { startOf, type Trip } from './deeds';
import { add, earn, own } from './save';

/** The book was opened with the year. */
export const STAMPS_DAY = '2027-01-01';

export const TIMES = ['清晨', '白天', '傍晚', '深夜'];
export const SIZES = ['近海', '远航', '远洋'];
export const SIZE_NOTES = ['3 分钟内', '3 到 15 分钟', '15 分钟以上'];
const pictures = [
	['晨读', '晴空', '温室', '夜书'],
	['晨雾', '检修日', '钟楼', '月眠'],
	['捕蝶', '出海', '屋顶', '追彗星']
];
export const timeOf = (hour: number) => (hour >= 5 && hour < 11 ? 0 : hour >= 11 && hour < 17 ? 1 : hour >= 17 && hour < 22 ? 2 : 3);
export const sizeOf = (minutes = 0) => (minutes >= 15 ? 2 : minutes >= 3 ? 1 : 0);

export const specials = [
	{ id: 'crew', name: '全员到齐', how: '三位队友同一天都交了报告' },
	{ id: 'ten', name: '十件大吉', how: '一天里的第 10 份报告' },
	{ id: 'newyear', name: '新年快乐', how: '元旦当天' },
	{ id: 'spring', name: '回家过年', how: '春节七天' },
	{ id: 'yuanxiao', name: '元宵灯会', how: '正月十五' },
	{ id: 'dragon', name: '龙舟', how: '端午当天' },
	{ id: 'moon', name: '玉兔月饼', how: '中秋当天' },
	{ id: 'nation', name: '金秋', how: '国庆七天' },
	{ id: 'xmas', name: '炉边圣诞', how: '平安夜和圣诞节' }
] as const;
export type SpecialId = (typeof specials)[number]['id'];

/** The first days of 春节, 元宵, 端午, 中秋, by the official calendar (a browser's own is a day off in 2027). */
const lunar: Record<string, [string, string, string, string]> = {
	2027: ['02-06', '02-20', '06-09', '09-15'],
	2028: ['01-26', '02-09', '05-28', '10-03'],
	2029: ['02-13', '02-27', '06-16', '09-22'],
	2030: ['02-03', '02-17', '06-05', '09-12']
};
export function feastOf(day: string): SpecialId | null {
	const date = day.slice(5);
	if (date === '01-01') return 'newyear';
	if (date >= '10-01' && date <= '10-07') return 'nation';
	if (date === '12-24' || date === '12-25') return 'xmas';
	const year = lunar[day.slice(0, 4)];
	if (!year) return null;
	const since = Math.round((startOf(day) - startOf(`${day.slice(0, 5)}${year[0]}`)) / 86400);
	if (since >= 0 && since < 7) return 'spring';
	return date === year[1] ? 'yuanxiao' : date === year[2] ? 'dragon' : date === year[3] ? 'moon' : null;
}

export interface Stamp {
	/** 012: pilot 0, daytime, long; or the name of a special one */
	id: string;
	art: string;
	name: string;
	size: number;
	special: boolean;
	who: number;
}
export const regular = (who: number, time: number, size: number): Stamp => ({
	id: `${who}${time}${size}`,
	art: `stamp-${who}-${time}`,
	name: `${pictures[who][time]} · ${SIZES[size]}`,
	size,
	special: false,
	who
});
export const special = (id: SpecialId, who = 0): Stamp => ({
	id,
	art: `stamp-${id}`,
	name: specials.find((s) => s.id === id)?.name ?? '',
	size: 2,
	special: true,
	who
});

/** A pilot's own page: four times of the day, three lengths. */
export const pageOf = (who: number) => [0, 1, 2, 3].flatMap((time) => [0, 1, 2].map((size) => regular(who, time, size)));
export const STAMP_KINDS = 36 + specials.length;

/** The stamp of every task, by its id. `trips` in the order they came, so a later one changes none before it. */
export function stampsOf(trips: readonly Trip[]): Map<string, Stamp> {
	const out = new Map<string, Stamp>();
	let day = '';
	let count = 0;
	let feast = false;
	let crew = new Set<number>();
	for (const t of trips) {
		if (t.day < STAMPS_DAY) continue;
		if (t.day !== day) {
			day = t.day;
			count = 0;
			feast = false;
			crew = new Set();
		}
		count++;
		const whole = crew.size < 3 && crew.add(t.who).size === 3;
		const today = feast ? null : feastOf(day);
		if (today) feast = true;
		const rare = today ?? (whole ? 'crew' : count === 10 ? 'ten' : null);
		out.set(t.id, rare ? special(rare, t.who) : regular(t.who, timeOf(new Date(t.at * 1000).getHours()), sizeOf(t.minutes)));
	}
	return out;
}

/** how many of each */
export function bookOf(stamps: Map<string, Stamp>): Map<string, number> {
	const book = new Map<string, number>();
	for (const { id } of stamps.values()) book.set(id, (book.get(id) ?? 0) + 1);
	return book;
}

/** Copies make the edge of a stamp finer: paper, silver, gold. */
export const EDGES = [1, 10, 30];
export const edgeOf = (copies: number) => EDGES.filter((n) => copies >= n).length - 1;

// ---- rewards, each once ----
export const NEW_COINS = 30;
export const SPECIAL_COINS = 120;
export const PAGE_COINS = 500;
const mark = (id: string) => `st.${id}`;
export const stampTaken = (s: OrbitSave, id: string) => s.own.includes(mark(id));
const pageMark = (who: number) => `st.page${who}`;
export const pageFull = (book: Map<string, number>, who: number) => pageOf(who).every((one) => book.has(one.id));

export interface StampPay {
	stamps: string[];
	pages: number[];
	coins: number;
	candy: number;
}
export function stampsWaiting(s: OrbitSave, book: Map<string, number>): StampPay {
	const stamps = [...book.keys()].filter((id) => !stampTaken(s, id));
	const pages = [0, 1, 2].filter((who) => pageFull(book, who) && !s.own.includes(pageMark(who)));
	const coins = stamps.reduce((sum, id) => sum + (/^\d/.test(id) ? NEW_COINS : SPECIAL_COINS), 0) + pages.length * PAGE_COINS;
	return { stamps, pages, coins, candy: pages.length * 2 };
}
/** To be used inside `change`. */
export function takeStamps(s: OrbitSave, book: Map<string, number>): StampPay {
	const pay = stampsWaiting(s, book);
	for (const id of pay.stamps) own(s, mark(id));
	for (const who of pay.pages) own(s, pageMark(who));
	earn(s, pay.coins);
	add(s, 'candy.in', pay.candy);
	return pay;
}
