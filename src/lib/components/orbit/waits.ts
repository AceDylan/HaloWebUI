/** What waits to be fetched, all over the port: the hall shows it in one place and hands it out at
 * once (Waits.svelte). Each kind is still paid by its own rule, once; nothing here makes a prize. */
import type { CityRows, OrbitSave, OrbitTotals, RunnerVoyage, TodayCounts } from '$lib/apis/hermes';
import type { AlbumId } from '$lib/apis/image-studio';
import { pagesWaiting, takePages } from './album-data';
import { type dutyWaiting, takeDuty } from './crew-live';
import { forgeOf, goalsWaiting, readLayout, takeForge, takeGoals, takeIncome } from './base-data';
import { idleCoins, takeIdle } from './diner-data';
import { takeFeats, type FeatRow } from './feats';
import { haulsWaiting, takeHauls } from './haul';
import { tankCoins, takeTank } from './fishing-data';
import { cratesOf, missionDone, missionMark, takeCrates, takeMission, type Mission } from './orbit';
import { handbookWaiting, takeHandbook } from './mastery';
import { num, today } from './save';
import { stampsWaiting, takeStamps } from './stamps';
import { settleTakeoutsForCrates } from './takeout-data';
import type { Place } from './ui';
import { takeWeek, weeksWaiting, type Week } from './weeks';
import { yardCount, yardWaits } from './yard-waits';

export interface WaitFacts {
	save: OrbitSave;
	voyages: RunnerVoyage[];
	missions: readonly Mission[];
	counts: TodayCounts;
	/** medals, stamps and weeks: empty until what they are counted from was read */
	rows: readonly FeatRow[];
	book: Map<string, number>;
	weeks: readonly Week[];
	/** what was really done, all told: empty until it was read */
	totals: Partial<OrbitTotals>;
	albums: ReadonlyArray<{ id: AlbumId; count: number }>;
	/** what the partners' real work has earned them in 星门讨伐 */
	duty?: ReturnType<typeof dutyWaiting>;
	/** how far the houses of 数字城区 have grown; null until it was read */
	city?: CityRows | null;
	/** what the port has earned since it was last emptied */
	income: number;
	now: number;
}
export interface Wait {
	id: 'crates' | 'hauls' | 'duty' | 'missions' | 'handbook' | 'feats' | 'stamps' | 'weeks' | 'goals' | 'yard' | 'pages' | 'income';
	name: string;
	/** how many; of the income, how much */
	count: number;
	unit: string;
	icon: string;
	/** where it lies, when that is another room */
	place: Place | null;
	/** earned by the hour: it is always there, so it is never what the number tells of */
	steady?: true;
	/** to be used inside `change` */
	take: (s: OrbitSave) => void;
}

export function waitsOf(f: WaitFacts): Wait[] {
	const s = f.save;
	const crates = cratesOf(f.voyages, s, f.now / 1000);
	const missions = f.missions.map((_, i) => i).filter((i) => missionDone(s, f.missions[i], f.counts) && !today(s, missionMark(i)));
	const rows = f.rows.filter((row) => row.waiting.length);
	const pay = stampsWaiting(s, f.book);
	const weeks = weeksWaiting(s, f.weeks);
	const goals = goalsWaiting(s);
	const pages = f.albums.map((one) => ({ ...one, full: pagesWaiting(s, one.id, one.count) })).filter((one) => one.full);
	const forge = forgeOf(s, f.voyages);
	const [idle, tank] = [idleCoins(s, f.now), tankCoins(s, f.now)];
	const income = f.income + idle + tank;
	const duty = f.duty ?? [];
	const yard = yardWaits(s, readLayout(s), f.city ?? null);
	const all: Wait[] = [
		{
			id: 'crates',
			name: '补给箱',
			count: crates.length,
			unit: '个',
			icon: 'icon-crate',
			place: null,
			take: (d) => {
				takeCrates(d, crates);
				settleTakeoutsForCrates(d, crates);
			}
		},
		{ id: 'hauls', name: '各处的补给', count: haulsWaiting(s, f.totals), unit: '份', icon: 'icon-box', place: 'dex', take: (d) => takeHauls(d, f.totals) },
		{ id: 'duty', name: '伙伴出勤', count: new Set(duty.map((one) => one.id)).size, unit: '位', icon: 'icon-ticket', place: 'crew', take: (d) => void takeDuty(d, duty) },
		{ id: 'missions', name: '今日三件事', count: missions.length, unit: '件', icon: 'icon-candy', place: null, take: (d) => missions.forEach((i) => takeMission(d, i)) },
		{ id: 'handbook', name: '升级和悬赏', count: handbookWaiting(s, f.now), unit: '份', icon: 'icon-hat', place: 'mastery', take: (d) => takeHandbook(d, f.now) },
		{ id: 'feats', name: '奖章', count: rows.reduce((n, row) => n + row.waiting.length, 0), unit: '枚', icon: 'icon-trophy', place: 'feats', take: (d) => void takeFeats(d, rows) },
		{ id: 'stamps', name: '新邮票', count: pay.stamps.length + pay.pages.length, unit: '款', icon: 'feat-stamps', place: 'stamps', take: (d) => void takeStamps(d, f.book) },
		{ id: 'weeks', name: '每周颁奖', count: weeks.length, unit: '周', icon: 'icon-cup', place: 'awards', take: (d) => weeks.forEach((week) => takeWeek(d, week)) },
		{ id: 'goals', name: '星港升级', count: goals.length, unit: '级', icon: 'icon-hammer', place: 'base', take: (d) => void takeGoals(d, goals) },
		{ id: 'yard', name: '街区、礼包和心愿', count: yardCount(yard), unit: '份', icon: 'city-gift', place: 'base', take: (d) => yard.forEach((one) => one.take(d)) },
		{ id: 'pages', name: '画册整页', count: pages.reduce((n, one) => n + one.full, 0), unit: '页', icon: 'icon-album', place: null, take: (d) => pages.forEach((one) => takePages(d, one.id, one.count)) },
		{
			id: 'income',
			name: '攒下的收入',
			count: income || forge.alloy,
			unit: income ? '星币' : '合金',
			icon: income ? 'icon-coin' : 'icon-alloy',
			place: null,
			steady: true,
			take: (d) => {
				if (f.income > 0) takeIncome(d, f.income);
				if (idle > 0) takeIdle(d, idle);
				if (tank > 0) takeTank(d, tank);
				if (forge.alloy) takeForge(d, f.voyages);
			}
		}
	];
	return all.filter((one) => one.count > 0);
}

/** How many things wait, the hourly income aside. */
export const waitCount = (list: readonly Wait[]) => list.reduce((n, one) => n + (one.steady ? 0 : one.count), 0);
/** Worth a card of its own: some of it lies in another room, or there is more than one kind. What the
 * hall shows anyway (crates, the day's three) needs no second place. */
export const waitsShown = (list: readonly Wait[]) => {
	const prizes = list.filter((one) => !one.steady);
	return prizes.length > 1 || prizes.some((one) => one.place || one.id === 'pages');
};

export interface Gains {
	coins: number;
	alloy: number;
	candy: number;
	shrimp: number;
	shards: number;
}
/** What came in between two states of the save, whichever rule paid it. */
export function gainsOf(before: OrbitSave, after: OrbitSave): Gains {
	const more = (key: string) => Math.max(0, num(after, key) - num(before, key));
	return {
		coins: Math.round(more('coin.in')),
		alloy: more('alloy.in'),
		candy: more('candy.in'),
		shrimp: more('shrimp.in'),
		shards: more('shard.in')
	};
}
