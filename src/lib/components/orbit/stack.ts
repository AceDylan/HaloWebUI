/**
 * 叠叠寻宝: tiles in layers, three of a kind leave the tray. A board is dealt backwards: the
 * dealer walks through the free tiles as a player would and names them on the way, so there is
 * always at least one way to clear it. Rules only.
 */
import { pick, seeded, shuffle } from './rand';

/** Positions are in half tiles, so that a layer can sit between the tiles below. */
export const COLS = 14;
export const ROWS = 16;
export const TRAY = 7;
export const SHELF = 3;

export interface Tile {
	id: number;
	x: number;
	y: number;
	z: number;
	/** which picture */
	kind: number;
	/** board, tray, put aside, or gone */
	at: 'board' | 'tray' | 'shelf' | 'gone';
	/** order in the tray */
	seat: number;
}

export interface Level {
	tiles: number;
	kinds: number;
	layers: number;
	/** how many unfinished kinds the dealer keeps open: more is harder */
	open: number;
	shape: number;
}

const breath = (n: number) => (n % 5 === 0 ? 1.12 : n % 5 === 1 && n > 1 ? 0.84 : 1);

/** Grows quickly at first and slowly for ever; every fifth is a hard one, the next one a rest. */
export function levelOf(n: number): Level {
	const grow = 1 - Math.exp(-(n - 1) / 18);
	const more = Math.min(1, (n - 1) / 120);
	return {
		tiles: Math.max(6, Math.round((8 + (grow * 21 + more * 10) * breath(n)))) * 3,
		kinds: Math.max(4, Math.min(14, Math.round(5 + (grow * 7 + more * 2) * breath(n)))),
		layers: Math.min(6, 2 + Math.round(grow * 3 + more)),
		open: n < 4 ? 1 : n < 16 ? 2 : 3,
		shape: n
	};
}

const shapes: Array<(u: number, v: number) => boolean> = [
	() => true,
	(u, v) => Math.abs(u) + Math.abs(v) < 1.18,
	(u, v) => u * u + v * v < 1.12,
	(u, v) => Math.abs(u) < 0.42 || Math.abs(v) < 0.36,
	(u, v) => Math.hypot(u, v) > 0.42,
	(u, v) => Math.abs(u) > 0.3 || Math.abs(v) < 0.3,
	(u, v) => v < 0.95 - Math.abs(u) * 1.1 && v > -0.9 + Math.abs(Math.abs(u) - 0.5) * 0.9,
	(u, v) => Math.abs(u) < 0.35 + Math.abs(v) * 0.7
];

export const covers = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2;

function places(level: Level, rand: () => number): Array<{ x: number; y: number; z: number }> {
	const inside = shapes[level.shape % shapes.length];
	const out: Array<{ x: number; y: number; z: number }> = [];
	const each = Math.ceil(level.tiles / level.layers);
	for (let z = 0; out.length < level.tiles && z < 14; z++) {
		const ox = z % 2;
		const oy = (z >> 1) % 2;
		const spots: Array<[number, number]> = [];
		for (let x = ox; x <= COLS - 2; x += 2) {
			for (let y = oy; y <= ROWS - 2; y += 2) {
				if (inside((x + 1 - COLS / 2) / (COLS / 2), (y + 1 - ROWS / 2) / (ROWS / 2))) spots.push([x, y]);
			}
		}
		// mirrored left and right: a heap that looks built, not spilled
		const left = shuffle(spots.filter(([x]) => x <= COLS - 2 - x), rand);
		let n = 0;
		for (const [x, y] of left) {
			for (const mx of new Set([x, COLS - 2 - x])) {
				if (n >= each || out.length >= level.tiles) break;
				if (!spots.some(([a, b]) => a === mx && b === y)) continue;
				out.push({ x: mx, y, z });
				n++;
			}
		}
	}
	return out;
}

export const isFree = (tiles: Tile[], t: Tile) =>
	t.at === 'board' && !tiles.some((o) => o.at === 'board' && o.z > t.z && covers(o, t));

export function deal(level: Level, seed: number): Tile[] {
	const rand = seeded(seed);
	const spots = places(level, rand);
	spots.length -= spots.length % 3;
	const tiles: Tile[] = spots.map((s, id) => ({ ...s, id, kind: -1, at: 'board', seat: 0 }));
	const kinds = shuffle([...Array(level.kinds).keys()], rand);
	let turn = 0;
	const open: Array<{ kind: number; left: number }> = [];
	for (let done = 0; done < tiles.length; done++) {
		const ready = tiles.filter((t) => isFree(tiles, t));
		const next = pick(ready, rand);
		const groupsLeft = Math.floor((tiles.length - done - open.reduce((n, g) => n + g.left, 0)) / 3);
		if (groupsLeft > 0 && open.length < level.open && (!open.length || rand() < 0.6)) open.push({ kind: kinds[turn++ % kinds.length], left: 3 });
		const group = pick(open, rand);
		next.kind = group.kind;
		next.at = 'gone';
		if (--group.left === 0) open.splice(open.indexOf(group), 1);
	}
	for (const t of tiles) t.at = 'board';
	return tiles;
}

export const trayOf = (tiles: Tile[]) => tiles.filter((t) => t.at === 'tray').sort((a, b) => a.seat - b.seat);

/** Moves a tile to the tray, next to its like. Returns the three that left, if any. */
export function take(tiles: Tile[], t: Tile): Tile[] {
	const tray = trayOf(tiles);
	const like = tray.filter((o) => o.kind === t.kind);
	const seat = like.length ? tray.indexOf(like[like.length - 1]) + 1 : tray.length;
	tray.splice(seat, 0, t);
	t.at = 'tray';
	tray.forEach((o, i) => (o.seat = i));
	if (like.length < 2) return [];
	const three = [...like, t];
	for (const o of three) o.at = 'gone';
	trayOf(tiles).forEach((o, i) => (o.seat = i));
	return three;
}

export const isFull = (tiles: Tile[]) => trayOf(tiles).length >= TRAY;
export const isClear = (tiles: Tile[]) => tiles.every((t) => t.at === 'gone');

/** The pictures left on the heap change places. */
export function mix(tiles: Tile[], rand: () => number = Math.random) {
	const board = tiles.filter((t) => t.at === 'board');
	const kinds = shuffle(board.map((t) => t.kind), rand);
	board.forEach((t, i) => (t.kind = kinds[i]));
}

/** Takes the first three out of the tray; they can be taken back at any time. */
export function putAside(tiles: Tile[]): boolean {
	const room = SHELF - tiles.filter((t) => t.at === 'shelf').length;
	const go = trayOf(tiles).slice(0, room);
	go.forEach((t) => (t.at = 'shelf'));
	trayOf(tiles).forEach((t, i) => (t.seat = i));
	return go.length > 0;
}

export function starsOf(helps: number) {
	return helps === 0 ? 3 : helps <= 2 ? 2 : 1;
}
export const stackCoins = (n: number, stars: number) => 45 + Math.min(120, n * 4) + stars * 20;

/**
 * Pick the highest-value clickable tile (from open board or shelf) to relieve dead-stare monotony:
 * 1) completes an immediate 3-match with 2 copies already in the tray
 * 2) matches 1 copy in tray when a second open copy exists
 * 3) starts a clean open triple (>= 3 open tiles of the same kind)
 * 4) matches any copy in tray, else first open tile.
 */
export function hintTileOf(tiles: readonly Tile[]): Tile | null {
	const open = tiles.filter((t) => t.at === 'shelf' || isFree(tiles as Tile[], t));
	if (!open.length) return null;
	const tray = trayOf(tiles as Tile[]);
	const trayCount = new Map<number, number>();
	for (const t of tray) trayCount.set(t.kind, (trayCount.get(t.kind) ?? 0) + 1);
	const openCount = new Map<number, number>();
	for (const t of open) openCount.set(t.kind, (openCount.get(t.kind) ?? 0) + 1);

	const score = (t: Tile) => {
		const inTray = trayCount.get(t.kind) ?? 0;
		const inOpen = openCount.get(t.kind) ?? 0;
		if (inTray >= 2) return 400 + t.z;
		if (inTray === 1 && inOpen >= 2) return 300 + t.z;
		if (inOpen >= 3) return 200 + t.z;
		if (inTray === 1) return 100 + t.z;
		return t.z;
	};
	return [...open].sort((a, b) => score(b) - score(a) || a.id - b.id)[0] ?? null;
}
