import { writable } from 'svelte/store';

/** Set by a game that must not be closed by accident (a flight under way): Esc, a click beside
 * the window and × then call it (it pauses) instead of closing. */
export const holdClose = writable<(() => void) | null>(null);

/** The window of 星港 is put aside with a round under way (one went to approve a command or read a
 * report): games neither draw, listen to keys nor sound, until `backToRound` shows it again. */
export const resting = writable(false);
export const backToRound = writable<(() => void) | null>(null);

/** Shown in a window the Bookmark Hub lays over its home page (it asks for it, see launch.ts): one more
 * each time it asks, 0 when this is an ordinary window of ours. */
export const hubWindow = writable(0);

/** The sheets that lie open in a room, the last one on top: Esc and the phone's own way back close
 * that one first, and not the whole window (Panel.svelte). For onMount: what it returns takes it off. */
export const sheets: Array<() => void> = [];
export function sheetOpen(close: () => void) {
	sheets.push(close);
	return () => void (sheets.includes(close) && sheets.splice(sheets.lastIndexOf(close), 1));
}

/** Out of the port to a page, from wherever one is in it; a round under way waits (Panel.svelte). */
export const portGo = writable<((href: string) => void) | null>(null);

/** The hall is entered for a 真事卡: it deals one as soon as it knows what waits. */
export const askErrand = writable(false);

/** A question or a command to approve lies over the room (Panel.svelte): what runs by itself there
 * and has nothing to pause waits for it. */
export const covered = writable(false);

/** One more each time a real task ends: a game that runs by the clock pauses. */
export const taskNews = writable(0);

/** 星港建设 is entered for one of its corners: the city, 开荒, or to take what the till holds. */
export type YardCorner = '' | 'city' | 'reclaim' | 'collect';
export const yardCorner = writable<YardCorner>('');
/** with the corner `city`: the house one wants to see there */
export const yardLot = writable('');

export type Place =
	| 'port'
	| 'voyage'
	| 'fishing'
	| 'treasure'
	| 'base'
	| 'bridge'
	| 'tower'
	| 'diner'
	| 'deck'
	| 'squad'
	| 'alchemy'
	| 'cargo'
	| 'gate'
	| 'crew'
	| 'mastery'
	| 'wardrobe'
	| 'feats'
	| 'stamps'
	| 'awards'
	| 'taste'
	| 'dex';
/** where something is played: the rest only shows or sells */
export type GamePlace = Exclude<Place, 'port' | 'crew' | 'mastery' | 'wardrobe' | 'feats' | 'stamps' | 'awards' | 'taste' | 'dex'>;
export const placeNames: Record<Place, string> = {
	port: '星港',
	base: '星港建设',
	bridge: '舰桥值班',
	voyage: '星际远征',
	tower: '星际塔防',
	squad: '小队演武',
	deck: '星牌秘境',
	fishing: '星海垂钓',
	diner: '星海餐厅',
	cargo: '星际物流',
	treasure: '图库寻宝',
	alchemy: '灵感炼金',
	gate: '星门讨伐',
	crew: '调度塔',
	mastery: '舰长手册',
	wardrobe: '装扮间',
	feats: '成就墙',
	stamps: '集邮册',
	awards: '每周颁奖',
	taste: '我的眼光',
	dex: '战斗图鉴'
};

export const clockText = (seconds: number) => {
	const s = Math.max(0, Math.floor(seconds));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const calm = () =>
	typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
