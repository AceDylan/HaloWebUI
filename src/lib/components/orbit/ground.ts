/**
 * Where one stands in 星港建设: the deck one builds on and, to the east of it, 数字城区 (an island of
 * blocks that came over from the Hub), with a bridge between the two. One grid for both, so that
 * people walk from one to the other. No DOM here.
 */
export const CITY_X = 20;
/** blocks of the city along a side; a road every fourth cell, 3 × 3 cells between the roads */
export const BLOCKS = 5;
export const CITY_SIZE = BLOCKS * 4 + 1;
/** there from the first day: eight houses and the park in their middle */
export const CORE = ['1-1', '2-1', '3-1', '1-2', '2-2', '3-2', '1-3', '2-3', '3-3'];

export type LotId = 'tower' | 'lab' | 'power' | 'library' | 'plaza' | 'studio' | 'port' | 'radar';
/** the houses of the city stand where they stand */
export const LOT_AT: Record<string, LotId> = {
	'1-1': 'tower', '2-1': 'lab', '3-1': 'power', '1-2': 'library', '3-2': 'plaza', '1-3': 'studio', '2-3': 'port', '3-3': 'radar'
};

export interface Cell {
	x: number;
	y: number;
}
export interface Ground {
	/** the deck: size × size cells from 0.0 */
	size: number;
	/** blocks of the city that are land */
	land: ReadonlySet<string>;
	bridge: { y: number; from: number; to: number };
}

export const WIDE = 64;
export const cellKey = (x: number, y: number) => y * WIDE + x;
export const cellAt = (key: number): Cell => ({ x: key % WIDE, y: Math.floor(key / WIDE) });
export const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;

const onRoad = (x: number, y: number) => x % 4 === 0 || y % 4 === 0;
/** the block a cell of the map lies in; '' on a road, on the deck, off the map */
export function blockAt(x: number, y: number): string {
	const cx = x - CITY_X;
	return cx < 0 || y < 0 || cx >= CITY_SIZE || y >= CITY_SIZE || onRoad(cx, y) ? '' : `${(cx - 1) >> 2}-${(y - 1) >> 2}`;
}
export const originOf = (block: string): Cell => {
	const [bx, by] = block.split('-').map(Number);
	return { x: CITY_X + bx * 4 + 1, y: by * 4 + 1 };
};
/** Roads come with the land: each cell beside a block (corners too) is there. */
export function cityTile(land: ReadonlySet<string>, x: number, y: number): boolean {
	const cx = x - CITY_X;
	if (cx < 0 || y < 0 || cx >= CITY_SIZE || y >= CITY_SIZE) return false;
	const side = (v: number) => (v % 4 === 0 ? [v / 4 - 1, v / 4] : [(v - 1) >> 2]);
	return side(cx).some((bx) => side(y).some((by) => land.has(`${bx}-${by}`)));
}

export function groundFor(size: number, more: Iterable<string> = []): Ground {
	const land = new Set([...CORE, ...more].filter((b) => /^[0-4]-[0-4]$/.test(b)));
	const y = size > 8 ? 8 : 4;
	let to = CITY_X;
	while (to < CITY_X + CITY_SIZE && !cityTile(land, to, y)) to++;
	return { size, land, bridge: { y, from: size, to } };
}

export const onDeck = (g: Ground, x: number, y: number) => x >= 0 && y >= 0 && x < g.size && y < g.size;
export const onBridge = (g: Ground, x: number, y: number) => y === g.bridge.y && x >= g.bridge.from && x < g.bridge.to;
/** a way that is part of the ground, not laid by hand */
export const isWay = (g: Ground, x: number, y: number) => onBridge(g, x, y) || (cityTile(g.land, x, y) && onRoad(x - CITY_X, y));
export const lotAt = (g: Ground, x: number, y: number): LotId | undefined => (cityTile(g.land, x, y) ? LOT_AT[blockAt(x, y)] : undefined);
/** where something may be put down */
export const canBuild = (g: Ground, x: number, y: number) => onDeck(g, x, y) || (cityTile(g.land, x, y) && !!blockAt(x, y) && !LOT_AT[blockAt(x, y)]);

/** Water beside the land: blocks that can be had next. */
export function plotOffers(g: Ground): string[] {
	const out: string[] = [];
	for (let by = 0; by < BLOCKS; by++)
		for (let bx = 0; bx < BLOCKS; bx++)
			if (!g.land.has(`${bx}-${by}`) && SIDES.some(([dx, dy]) => g.land.has(`${bx + dx}-${by + dy}`))) out.push(`${bx}-${by}`);
	return out;
}

/** The cheapest way from a cell to the nearest of `goals`, without the cell one stands on; null when
 * there is none. `cost` of a cell: 0 cannot be entered, 1 a road, 2 open floor. */
export function pathTo(cost: (x: number, y: number) => number, from: Cell, goals: ReadonlySet<number>): Cell[] | null {
	const start = cellKey(from.x, from.y);
	if (goals.has(start)) return [];
	const before = new Map<number, number>([[start, -1]]);
	const far = new Map<number, number>([[start, 0]]);
	// costs are 1 or 2: a row of buckets is a queue in order
	const queue: number[][] = [[start]];
	for (let d = 0; d < queue.length; d++) {
		for (const key of queue[d] ?? []) {
			if (far.get(key) !== d) continue;
			if (goals.has(key)) {
				const path: Cell[] = [];
				for (let at = key; at !== start; at = before.get(at)!) path.push(cellAt(at));
				return path.reverse();
			}
			const c = cellAt(key);
			for (const [dx, dy] of SIDES) {
				const x = c.x + dx;
				const y = c.y + dy;
				if (x < 0 || y < 0 || x >= WIDE) continue;
				const price = cost(x, y);
				const next = cellKey(x, y);
				if (!price || (far.get(next) ?? Infinity) <= d + price) continue;
				far.set(next, d + price);
				before.set(next, key);
				(queue[d + price] ??= []).push(next);
			}
		}
	}
	return null;
}
