// 日期时间: days between dates, working days with the State Council's holidays and make-up days,
// time zones, and cron. A calendar day is a UTC midnight here, so daylight saving never shifts it.

const DAY = 86400000;
export const WEEKDAY = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// From the yearly notice (gov.cn, by way of github.com/NateScarlet/holiday-cn). The next year's comes
// out in November: add it here. A year that is not listed counts weekends only, and the page says so.
type Year = { off: [name: string, from: string, to: string][]; work: string[] };
const YEARS: Record<number, Year> = {
	2025: {
		off: [
			['元旦', '01-01', '01-01'],
			['春节', '01-28', '02-04'],
			['清明节', '04-04', '04-06'],
			['劳动节', '05-01', '05-05'],
			['端午节', '05-31', '06-02'],
			['国庆节、中秋节', '10-01', '10-08']
		],
		work: ['01-26', '02-08', '04-27', '09-28', '10-11']
	},
	2026: {
		off: [
			['元旦', '01-01', '01-03'],
			['春节', '02-15', '02-23'],
			['清明节', '04-04', '04-06'],
			['劳动节', '05-01', '05-05'],
			['端午节', '06-19', '06-21'],
			['中秋节', '09-25', '09-27'],
			['国庆节', '10-01', '10-07']
		],
		work: ['01-04', '02-14', '02-28', '05-09', '09-20', '10-10']
	},
	2027: {
		off: [
			['元旦', '01-01', '01-03'],
			['春节', '02-05', '02-13'],
			['清明节', '04-03', '04-05'],
			['劳动节', '05-01', '05-05'],
			['端午节', '06-09', '06-09'],
			['中秋节', '09-15', '09-15'],
			['国庆节', '10-01', '10-07']
		],
		work: ['01-31', '02-14', '05-08', '09-26', '10-09']
	}
};

export type Holiday = { name: string; from: number; to: number; days: number };
const HOLIDAYS: Holiday[] = Object.entries(YEARS).flatMap(([year, { off }]) =>
	off.map(([name, from, to]) => {
		const a = Date.parse(`${year}-${from}`);
		const b = Date.parse(`${year}-${to}`);
		return { name, from: a, to: b, days: (b - a) / DAY + 1 };
	})
);
const MAKE_UP = new Set(
	Object.entries(YEARS).flatMap(([year, { work }]) =>
		work.map((day) => Date.parse(`${year}-${day}`))
	)
);

/** "2026-12-31" → its day, or null when it is no date (2026-02-30). */
export const parseDay = (text: string): number | null => {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
	const at = Date.parse(text);
	return Number.isNaN(at) || dayText(at) !== text ? null : at;
};
export const dayText = (day: number) => new Date(day).toISOString().slice(0, 10);
export const dayLabel = (day: number) => {
	const d = new Date(day);
	return `${d.getUTCFullYear()} 年 ${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日 ${WEEKDAY[d.getUTCDay()]}`;
};
/** Today where the reader is. */
export const today = (now = new Date()) =>
	Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());

export const holidayOn = (day: number) =>
	HOLIDAYS.find((h) => day >= h.from && day <= h.to) ?? null;
export const isWorkday = (day: number) => {
	if (MAKE_UP.has(day)) return true;
	const weekday = new Date(day).getUTCDay();
	return weekday !== 0 && weekday !== 6 && !holidayOn(day);
};
/** The years of a span whose holidays are not known here. */
export const unknownYears = (from: number, to: number): number[] => {
	const out: number[] = [];
	const last = new Date(Math.max(from, to)).getUTCFullYear();
	for (let y = new Date(Math.min(from, to)).getUTCFullYear(); y <= last; y++)
		if (!YEARS[y]) out.push(y);
	return out;
};
/** The holiday that is on, or the next one. */
export const nextHoliday = (day: number) => HOLIDAYS.find((h) => h.to >= day) ?? null;

export const addMonths = (day: number, months: number) => {
	const d = new Date(day);
	const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
	const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
	// a month after 1 月 31 日 is the last day of February
	return first.getTime() + (Math.min(d.getUTCDate(), last) - 1) * DAY;
};

/** Both ends counted for 工作日 and 休息日; `days` is the plain difference. */
export const between = (a: number, b: number) => {
	const from = Math.min(a, b);
	const to = Math.max(a, b);
	let work = 0;
	for (let day = from; day <= to; day += DAY) if (isWorkday(day)) work++;
	let months = 0;
	while (addMonths(from, months + 1) <= to) months++;
	const days = (to - from) / DAY;
	return {
		days,
		work,
		rest: days + 1 - work,
		years: Math.floor(months / 12),
		months: months % 12,
		rem: (to - addMonths(from, months)) / DAY
	};
};
/** Spans longer than this are not counted day by day. */
export const MAX_SPAN = 366 * 200 * DAY;

export type Unit = 'day' | 'work' | 'week' | 'month' | 'year';
export const addTo = (day: number, count: number, unit: Unit): number => {
	if (unit === 'day') return day + count * DAY;
	if (unit === 'week') return day + count * 7 * DAY;
	if (unit === 'month') return addMonths(day, count);
	if (unit === 'year') return addMonths(day, count * 12);
	const step = count < 0 ? -DAY : DAY;
	let left = Math.abs(count);
	let at = day;
	while (left > 0) {
		at += step;
		if (isWorkday(at)) left--;
	}
	return at;
};

// ---- time zones ----

export const ZONES = [
	{ id: 'Asia/Shanghai', label: '北京' },
	{ id: 'UTC', label: 'UTC' },
	{ id: 'America/Los_Angeles', label: '洛杉矶' },
	{ id: 'America/New_York', label: '纽约' },
	{ id: 'Europe/London', label: '伦敦' },
	{ id: 'Asia/Tokyo', label: '东京' }
];

const formatters = new Map<string, Intl.DateTimeFormat>();
/** The wall clock of a zone at a moment, written as if it were UTC (so it can be compared). */
export const wallClock = (at: number, zone: string): number => {
	let format = formatters.get(zone);
	if (!format) {
		format = new Intl.DateTimeFormat('en-US', {
			timeZone: zone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric'
		});
		formatters.set(zone, format);
	}
	const part = Object.fromEntries(format.formatToParts(at).map((p) => [p.type, Number(p.value)]));
	return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
};
/** The moment a zone's wall clock shows this. */
export const fromWallClock = (wall: number, zone: string): number => {
	const guess = wall - (wallClock(wall, zone) - wall);
	return guess - (wallClock(guess, zone) - wall);
};
export const clockText = (at: number, zone: string) => {
	const wall = new Date(wallClock(at, zone));
	return `${wall.toISOString().slice(0, 19).replace('T', ' ')} ${WEEKDAY[wall.getUTCDay()]}`;
};

/** A timestamp (10 or 13 digits) or a written time; a time without a zone is read in `zone`. */
export const parseMoment = (raw: string, zone: string): number | null => {
	const text = raw.trim();
	if (/^-?\d{9,10}(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
	if (/^\d{12,13}$/.test(text)) return Number(text);
	if (/^\d{16}$/.test(text)) return Math.floor(Number(text) / 1000);
	const m = text.match(
		/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:[.,](\d{1,9}))?)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i
	);
	if (!m) return null;
	const [, y, mo, d, h = '0', mi = '0', s = '0', f = '', offset] = m;
	if (Number(h) > 23 || Number(mi) > 59 || Number(s) > 59) return null;
	const wall = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
	const back = new Date(wall);
	if (back.getUTCMonth() !== Number(mo) - 1 || back.getUTCDate() !== Number(d)) return null;
	const ms = f ? Math.floor(Number(`0.${f}`) * 1000) : 0;
	if (!offset) return fromWallClock(wall, zone) + ms;
	if (/z|utc/i.test(offset)) return wall + ms;
	const minutes = Number(offset.slice(1, 3)) * 60 + Number(offset.slice(-2));
	return wall - (offset[0] === '-' ? -minutes : minutes) * 60000 + ms;
};

export const fromNow = (at: number, now: number) => {
	const gap = Math.abs(at - now) / 1000;
	const words =
		gap < 60
			? `${Math.round(gap)} 秒`
			: gap < 3600
				? `${Math.floor(gap / 60)} 分钟`
				: gap < 86400
					? `${Math.floor(gap / 3600)} 小时 ${Math.floor((gap % 3600) / 60)} 分`
					: `${Math.floor(gap / 86400)} 天 ${Math.floor((gap % 86400) / 3600)} 小时`;
	return gap < 1 ? '就是现在' : at > now ? `${words}后` : `${words}前`;
};

// ---- cron ----

const NAMES: Record<string, number> = {};
'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').forEach((n, i) => (NAMES[n] = i + 1));
'sun mon tue wed thu fri sat'.split(' ').forEach((n, i) => (NAMES[n] = i));
const MACROS: Record<string, string> = {
	'@hourly': '0 * * * *',
	'@daily': '0 0 * * *',
	'@midnight': '0 0 * * *',
	'@weekly': '0 0 * * 0',
	'@monthly': '0 0 1 * *',
	'@yearly': '0 0 1 1 *',
	'@annually': '0 0 1 1 *'
};
const FIELDS: [name: string, min: number, max: number][] = [
	['分钟', 0, 59],
	['小时', 0, 23],
	['日', 1, 31],
	['月', 1, 12],
	['星期', 0, 7]
];

const cronField = (text: string, [name, min, max]: (typeof FIELDS)[number]): Set<number> => {
	const out = new Set<number>();
	const value = (part: string) => {
		const n = /^\d+$/.test(part) ? Number(part) : (NAMES[part.toLowerCase()] ?? NaN);
		if (!(n >= min && n <= max))
			throw new Error(`「${name}」写的 ${part} 不对，应在 ${min}–${max} 之间`);
		return n;
	};
	for (const item of text.split(',')) {
		const [range, step, extra] = item.split('/');
		if (extra !== undefined || (step !== undefined && !/^[1-9]\d*$/.test(step))) {
			throw new Error(`「${name}」写的 ${item} 看不懂`);
		}
		const ends = range.split('-');
		if (ends.length > 2) throw new Error(`「${name}」写的 ${item} 看不懂`);
		const from = range === '*' ? min : value(ends[0]);
		const to = range === '*' ? max : ends[1] !== undefined ? value(ends[1]) : step ? max : from;
		if (from > to) throw new Error(`「${name}」写的 ${range} 前面比后面大`);
		for (let n = from; n <= to; n += Number(step ?? 1)) out.add(name === '星期' ? n % 7 : n);
	}
	return out;
};

/** The next `count` runs of a 5-field cron expression on a zone's clock. Throws what is wrong. */
export const cronRuns = (raw: string, zone: string, from: number, count = 5): number[] => {
	const text = MACROS[raw.trim().toLowerCase()] ?? raw.trim();
	const fields = text.split(/\s+/);
	if (fields.length !== 5) {
		throw new Error(`要写 5 段：分 时 日 月 星期，现在是 ${text ? fields.length : 0} 段`);
	}
	const [minutes, hours, doms, months, dows] = fields.map((f, i) => cronField(f, FIELDS[i]));
	// 日 and 星期 both given: either one is enough (Vixie cron)
	const either = !fields[2].startsWith('*') && !fields[4].startsWith('*');
	const onDay = (day: Date) => {
		const dom = doms.has(day.getUTCDate());
		const dow = dows.has(day.getUTCDay());
		return months.has(day.getUTCMonth() + 1) && (either ? dom || dow : dom && dow);
	};
	const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);
	const [hs, ms] = [sorted(hours), sorted(minutes)];
	const runs: number[] = [];
	const wall = wallClock(from, zone);
	const first = wall - (wall % DAY);
	// four years reach the next 2 月 29 日 (eight, over 2100)
	for (let day = first; day < first + 366 * 8 * DAY && runs.length < count; day += DAY) {
		if (!onDay(new Date(day))) continue;
		for (const h of hs) {
			for (const m of ms) {
				const time = day + h * 3600000 + m * 60000;
				const at = fromWallClock(time, zone);
				// an hour skipped by daylight saving never shows on the clock
				if (at <= from || wallClock(at, zone) !== time || at === runs.at(-1)) continue;
				runs.push(at);
				if (runs.length === count) return runs;
			}
		}
	}
	return runs;
};
