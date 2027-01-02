/** 舰长手册: every game has a level from 1 to 100 of its own, counted from what the save already
 * remembers of it, so that what was played before counts too. Together they are the captain's. And
 * 每周悬赏: five wanted things a week, read from the day's counters. Nothing here is a second ledger:
 * only how far the prizes were fetched is written down. */
import type { OrbitSave } from '$lib/apis/hermes';
import { dayAfter, mondayOf } from './deeds';
import { hash, seeded, shuffle } from './rand';
import { add, atLeast, earn, num, own } from './save';
import type { Place } from './ui';

export type TrackId = 'voyage' | 'tower' | 'squad' | 'deck' | 'fishing' | 'diner' | 'cargo' | 'treasure' | 'alchemy' | 'base' | 'gate' | 'bridge';
export interface Track {
	id: TrackId;
	name: string;
	place: Place;
	art: string;
	color: string;
	/** what brings experience */
	how: string;
	xp: (s: OrbitSave) => number;
}
const sum = (s: OrbitSave, prefix: string, of: (n: number) => number = (n) => n) => {
	let total = 0;
	for (const key in s.n) if (key.startsWith(prefix)) total += of(s.n[key]);
	return total;
};
const some = (n: number) => (n > 0 ? 1 : 0);

export const tracks: Track[] = [
	{ id: 'voyage', name: '远征', place: 'voyage', art: 'ship-0', color: '#ff8f6b', how: '出航、击落、首领、关卡星星', xp: (s) => num(s, 'fly.n') * 20 + num(s, 'fly.bosses') * 25 + num(s, 'fly.kills') / 40 + sum(s, 'star') * 15 },
	{ id: 'tower', name: '塔防', place: 'tower', art: 'tower-cannon', color: '#55bdff', how: '击落虫群、挡住的波数、守住的星星', xp: (s) => num(s, 'td.kills') / 5 + num(s, 'td.waves') * 6 + sum(s, 'td.star') * 15 },
	{ id: 'squad', name: '演武', place: 'squad', art: 'squad-1', color: '#ffc83d', how: '开队、赢的轮数、打赢的队长', xp: (s) => num(s, 'sq.games') * 20 + num(s, 'sq.wins') * 12 + num(s, 'sq.boss') * 20 },
	{ id: 'deck', name: '秘境', place: 'deck', art: 'bld-yard-1', color: '#9a7bf0', how: '走过的层、精英、首领、通关', xp: (s) => num(s, 'dk.n') * 5 + num(s, 'dk.floors') * 5 + num(s, 'dk.elites') * 10 + num(s, 'dk.bosses') * 30 + num(s, 'dk.won') * 50 },
	{ id: 'fishing', name: '垂钓', place: 'fishing', art: 'fish-bluefin', color: '#35c6d8', how: '钓到的鱼、新鱼种、闪光鱼', xp: (s) => (sum(s, 'fish.') - num(s, 'fish.combo')) * 4 + sum(s, 'fish.', some) * 12 + sum(s, 'shiny.') * 20 },
	{ id: 'diner', name: '餐厅', place: 'diner', art: 'kit-chef', color: '#ff9db8', how: '招待的客人、开张的晚数', xp: (s) => num(s, 'dn.served') + num(s, 'dn.days') * 8 },
	{ id: 'cargo', name: '物流', place: 'cargo', art: 'cargo-freighter', color: '#7ec27a', how: '送出的货、接通的航线', xp: (s) => num(s, 'cargo.sent') * 3 + sum(s, 'pipe.s.') * 10 },
	{ id: 'treasure', name: '寻宝', place: 'treasure', art: 'icon-chest-open', color: '#d08a52', how: '叠叠乐的星星、拼好的图', xp: (s) => num(s, 'stack.stars') * 12 + sum(s, 'jig.') * 25 },
	{ id: 'alchemy', name: '炼金', place: 'alchemy', art: 'icon-cauldron', color: '#46d39a', how: '炼过的配方、集到的卡、奇迹配方', xp: (s) => num(s, 'brew') * 12 + sum(s, 'card.', some) * 6 + s.own.filter((id) => id.startsWith('secret.')).length * 40 },
	{ id: 'base', name: '建设', place: 'base', art: 'bld-dock-1', color: '#c79bff', how: '建筑等级、装饰、认出的星座、收过的租', xp: (s) => sum(s, 'lv.', (n) => 5 * n * n) + sum(s, 'deco.') * 4 + sum(s, 'sky.') * 20 + num(s, 'base.n') * 6 },
	{ id: 'bridge', name: '值班', place: 'bridge', art: 'bend-cat', color: '#6f8cff', how: '答过的牌、值过的班、见过的结局、顺手办的真事', xp: (s) => num(s, 'br.cards') * 0.8 + num(s, 'br.n') * 8 + sum(s, 'br.e.', some) * 25 + num(s, 'br.real') * 12 },
	{ id: 'gate', name: '讨伐', place: 'gate', art: 'boss-fault-limit', color: '#ff7ab0', how: '打赢的场次、星星、故障首领、回廊层数、突破', xp: (s) => num(s, 'gt.won') * 5 + sum(s, 'gt.st.') * 8 + num(s, 'gt.faults') * 20 + num(s, 'gt.tower') * 8 + sum(s, 'gt.r.') * 25 }
];
export const trackOf = (id: TrackId) => tracks.find((t) => t.id === id)!;

export const MASTER_MOST = 100;
/** Experience needed, all told, for a level: a busy day makes about 14, the last one a good year. */
export const xpAt = (level: number) => Math.round(12 * (level - 1) + 1.05 * Math.pow(level - 1, 2.6));
export interface Standing {
	level: number;
	xp: number;
	/** into this level, and how much it takes */
	into: number;
	need: number;
}
export function standingOf(s: OrbitSave, t: Track): Standing {
	const xp = Math.floor(t.xp(s));
	let level = 1;
	while (level < MASTER_MOST && xp >= xpAt(level + 1)) level++;
	return { level, xp, into: xp - xpAt(level), need: level < MASTER_MOST ? xpAt(level + 1) - xpAt(level) : 0 };
}
export const masterOf = (s: OrbitSave, id: TrackId) => standingOf(s, trackOf(id)).level;
export const ranksAt: Array<[number, string]> = [[1, '新手'], [10, '熟手'], [20, '行家'], [35, '高手'], [50, '大师'], [70, '宗师'], [85, '传奇'], [100, '登峰']];
export const rankAt = (level: number) => ranksAt.filter(([at]) => level >= at).at(-1)![1];
/** One percent more coins in that game every two levels. */
export const masterBonus = (s: OrbitSave, id: TrackId) => Math.floor(masterOf(s, id) / 2) / 100;

export interface Prize {
	coins: number;
	candy: number;
	shards: number;
}
const nothing = (): Prize => ({ coins: 0, candy: 0, shards: 0 });
export const prizeAt = (level: number): Prize => ({ coins: 30 + level * 8, candy: level % 5 ? 0 : 1, shards: level % 10 ? 0 : 15 + level });
const plus = (a: Prize, b: Prize): Prize => ({ coins: a.coins + b.coins, candy: a.candy + b.candy, shards: a.shards + b.shards });
function hand(s: OrbitSave, p: Prize) {
	earn(s, p.coins);
	add(s, 'candy.in', p.candy);
	add(s, 'shard.in', p.shards);
}
const takenKey = (id: TrackId) => `my.${id}`;
/** Levels reached whose prize was not fetched; the first level has none. */
export const levelsWaiting = (s: OrbitSave, t: Track) => Math.max(0, standingOf(s, t).level - Math.max(1, num(s, takenKey(t.id))));
export function prizeWaiting(s: OrbitSave, t: Track): Prize {
	let all = nothing();
	for (let n = levelsWaiting(s, t), level = standingOf(s, t).level; n > 0; n--) all = plus(all, prizeAt(level - n + 1));
	return all;
}
/** To be used inside `change`. */
export function takeLevels(s: OrbitSave, t: Track): Prize {
	const prize = prizeWaiting(s, t);
	if (!levelsWaiting(s, t)) return prize;
	atLeast(s, takenKey(t.id), standingOf(s, t).level);
	hand(s, prize);
	return prize;
}

// ---- the captain ----
export const captainLevel = (s: OrbitSave) => tracks.reduce((n, t) => n + standingOf(s, t).level, 0);
export interface CaptainRank {
	at: number;
	name: string;
	prize: Prize;
}
export const captainRanks: CaptainRank[] = (
	[[10, '见习水手'], [40, '水手长'], [80, '领航员'], [130, '三副'], [190, '二副'], [260, '大副'], [340, '舰长'], [430, '分舰队长'], [530, '舰队司令'], [640, '星区总督'], [760, '银河上将'], [880, '群星守望者'], [1000, '星港传说']] as Array<[number, string]>
).map(([at, name], i) => ({ at, name, prize: i ? { coins: 300 * i * i, candy: 1 + i, shards: 20 * i } : nothing() }));
export const captainOf = (level: number) => captainRanks.filter((r) => level >= r.at).at(-1) ?? captainRanks[0];
export const captainNext = (level: number) => captainRanks.find((r) => level < r.at);
const capMark = (r: CaptainRank) => `cap.${r.at}`;
export const captainWaiting = (s: OrbitSave, level = captainLevel(s)) => captainRanks.filter((r, i) => i && level >= r.at && !s.own.includes(capMark(r)));
export function takeCaptain(s: OrbitSave) {
	for (const r of captainWaiting(s)) {
		own(s, capMark(r));
		hand(s, r.prize);
	}
}

// ---- 每周悬赏 ----
export interface Bounty {
	key: string;
	need: number;
	text: string;
	place: Place;
	art: string;
}
const pool: Bounty[] = [
	{ key: 'kill', need: 8000, text: '远征里击落 8000 只', place: 'voyage', art: 'foe-0' },
	{ key: 'boss', need: 10, text: '远征里打赢 10 个首领', place: 'voyage', art: 'boss-1' },
	{ key: 'run', need: 12, text: '出航 12 次', place: 'voyage', art: 'ship-1' },
	{ key: 'waves', need: 80, text: '塔防挡住 80 波', place: 'tower', art: 'tower-tesla' },
	{ key: 'defend', need: 8, text: '守 8 局塔防', place: 'tower', art: 'tower-laser' },
	{ key: 'boutwin', need: 30, text: '演武赢 30 轮', place: 'squad', art: 'squad-2' },
	{ key: 'floors', need: 70, text: '秘境里走 70 层', place: 'deck', art: 'rl-compass' },
	{ key: 'deckboss', need: 6, text: '打倒 6 个秘境首领', place: 'deck', art: 'rl-phoenix' },
	{ key: 'fish', need: 80, text: '钓上 80 条鱼', place: 'fishing', art: 'icon-rod' },
	{ key: 'rare', need: 20, text: '钓上 20 条稀有以上的鱼', place: 'fishing', art: 'fish-bluefin' },
	{ key: 'order', need: 8, text: '交 8 张钓鱼委托', place: 'fishing', art: 'icon-paper' },
	{ key: 'serve', need: 250, text: '招待 250 位客人', place: 'diner', art: 'kit-waiter' },
	{ key: 'shift', need: 8, text: '餐厅开 8 晚', place: 'diner', art: 'kit-grill' },
	{ key: 'watch', need: 10, text: '舰桥值 10 班', place: 'bridge', art: 'bend-cat' },
	{ key: 'deskcard', need: 220, text: '值班答 220 张牌', place: 'bridge', art: 'be-mail' },
	{ key: 'stack', need: 6, text: '叠叠寻宝过 6 关', place: 'treasure', art: 'icon-chest' },
	{ key: 'alchemy', need: 12, text: '炼 12 张灵感配方', place: 'alchemy', art: 'icon-cauldron' },
	{ key: 'cargo', need: 60, text: '收 60 船货', place: 'cargo', art: 'cargo-whale' },
	{ key: 'pipe', need: 6, text: '接通 6 次航线', place: 'cargo', art: 'cargo-station' },
	{ key: 'gate', need: 25, text: '星门讨伐打赢 25 场', place: 'gate', art: 'gear-3' },
	{ key: 'gatefault', need: 5, text: '讨伐 5 只故障首领', place: 'gate', art: 'boss-fault-slow' }
];
/** Two of the five are real work. Nothing here that only an admin has (a 定时任务 put right counts for
 * the first), since the five are the same for everybody. */
const realPool: Bounty[] = [
	{ key: 'errand.done', need: 10, text: '用真事卡办成 10 件事', place: 'port', art: 'icon-ticket' },
	{ key: 'mem.day', need: 5, text: '盘点 5 条它记着的事', place: 'port', art: 'icon-chest' },
	{ key: 'check-n', need: 3, text: '抽查 3 份精答的出处', place: 'taste', art: 'icon-book' },
	{ key: 'blind-n', need: 5, text: '蒙着名字挑 5 次', place: 'taste', art: 'icon-mirror' },
	{ key: 'quiz-n', need: 5, text: '真题擂台出题 5 次', place: 'squad', art: 'squad-1' },
	{ key: 'vid', need: 2, text: '从头审完 2 部视频', place: 'taste', art: 'feat-film' }
];
const REAL = 2;
export const BOUNTIES = 5;
export const BOUNTY_PRIZE: Prize = { coins: 500, candy: 0, shards: 25 };
export const BOUNTY_ALL: Prize = { coins: 1500, candy: 3, shards: 80 };
/** Five, each in another game, the same for everybody that week. */
export function bountiesOf(week: string): Bounty[] {
	const rand = seeded(hash(`bounty.${week}`));
	// 星门讨伐 opened in the middle of a week whose five were already hung out
	const open = week < '2027-01-04' ? pool.filter((b) => b.place !== 'gate') : pool;
	const seen = new Set<Place>();
	const games = shuffle(open, rand).filter((b) => !seen.has(b.place) && seen.add(b.place));
	// the real ones came in the middle of a week, too
	if (week < '2027-01-04') return games.slice(0, BOUNTIES);
	return [...shuffle(realPool, rand).slice(0, REAL), ...games.slice(0, BOUNTIES - REAL)];
}
const DAY_MS = 86_400_000;
export const weekOf = (now = Date.now()) => mondayOf(now / 1000);
const daysOf = (week: string) => Array.from({ length: 7 }, (_, i) => dayAfter(week, i));
export const bountyFar = (s: OrbitSave, week: string, b: Bounty) => daysOf(week).reduce((n, day) => n + (s.day[day]?.[b.key] ?? 0), 0);
const bountyMark = (i: number | 'all') => `bounty.${i}`;
export const bountyTaken = (s: OrbitSave, week: string, i: number | 'all') => (s.day[week]?.[bountyMark(i)] ?? 0) > 0;
/** Which of the week's are done and not fetched. */
export const bountiesReady = (s: OrbitSave, week: string) => bountiesOf(week).flatMap((b, i) => (bountyFar(s, week, b) >= b.need && !bountyTaken(s, week, i) ? [i] : []));
/** The week before counts too, for who did not look in on Sunday. */
export const weeksOpen = (now = Date.now()) => [weekOf(now), weekOf(now - 7 * DAY_MS)];
/** To be used inside `change`. */
export function takeBounties(s: OrbitSave, week: string, only = bountiesReady(s, week)) {
	const note = (i: number | 'all') => (s.day[week] = { ...s.day[week], [bountyMark(i)]: 1 });
	for (const i of only) {
		if (!bountiesReady(s, week).includes(i)) continue;
		note(i);
		hand(s, BOUNTY_PRIZE);
	}
	if (!bountyTaken(s, week, 'all') && bountiesOf(week).every((_, i) => bountyTaken(s, week, i))) {
		note('all');
		hand(s, BOUNTY_ALL);
	}
}

/** Everything of the handbook that can be fetched now. */
export const handbookWaiting = (s: OrbitSave, now = Date.now()) =>
	tracks.reduce((n, t) => n + levelsWaiting(s, t), 0) + captainWaiting(s).length + weeksOpen(now).reduce((n, week) => n + bountiesReady(s, week).length, 0);
export function takeHandbook(s: OrbitSave, now = Date.now()) {
	for (const t of tracks) takeLevels(s, t);
	takeCaptain(s);
	for (const week of weeksOpen(now)) takeBounties(s, week);
}
