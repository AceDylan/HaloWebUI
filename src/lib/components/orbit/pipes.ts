/** 接通航线: turn the pieces of track until every planet hangs on the port. A tree grown from the
 * port and then turned about, so there always is a way. */
import { dayKey, hash, seeded, shuffle } from './rand';

/** the open sides of a piece: 1 up, 2 right, 4 down, 8 left */
export interface Board {
	w: number;
	h: number;
	port: number;
	/** cells with one open side: a planet each */
	planets: number[];
	/** as grown, before turning */
	base: number[];
	/** quarter turns now, never reduced (so that a piece always turns the same way) */
	turns: number[];
	/** turns that are needed at least */
	par: number;
}
const DIRS = [
	{ bit: 1, back: 4, dx: 0, dy: -1 },
	{ bit: 2, back: 8, dx: 1, dy: 0 },
	{ bit: 4, back: 1, dx: 0, dy: 1 },
	{ bit: 8, back: 2, dx: -1, dy: 0 }
];
export const turned = (mask: number, n: number) => {
	const k = ((n % 4) + 4) % 4;
	return ((mask << k) | (mask >> (4 - k))) & 15;
};
const countOf = (mask: number) => DIRS.filter((d) => mask & d.bit).length;

export const LEVELS = 60;
export const sizeAt = (level: number) => ({ w: Math.min(7, 4 + Math.floor(level / 8)), h: Math.min(8, 4 + Math.floor((level + 4) / 8)) });

export function boardOf(level: number, salt = ''): Board {
	const rand = seeded(hash(`pipes.${level}.${salt}`));
	const { w, h } = sizeAt(level);
	const port = Math.floor(h / 2) * w + Math.floor(w / 2);
	const base = Array<number>(w * h).fill(0);
	const met = new Set([port]);
	const open = [port];
	while (met.size < w * h) {
		// mostly from the newest cell: long arms, few crossings
		const at = open[rand() < 0.65 ? open.length - 1 : Math.floor(rand() * open.length)];
		const [x, y] = [at % w, Math.floor(at / w)];
		const way = shuffle(DIRS, rand).find((d) => x + d.dx >= 0 && x + d.dx < w && y + d.dy >= 0 && y + d.dy < h && !met.has(at + d.dx + d.dy * w) && countOf(base[at]) < (at === port ? 4 : 3));
		if (!way) {
			open.splice(open.indexOf(at), 1);
			// everything else is shut in: let the limit of three go
			if (!open.length) break;
			continue;
		}
		const to = at + way.dx + way.dy * w;
		base[at] |= way.bit;
		base[to] |= way.back;
		met.add(to);
		open.push(to);
	}
	const planets = base.map((m, i) => (i !== port && countOf(m) === 1 ? i : -1)).filter((i) => i >= 0);
	const turns = base.map((m) => (m && m !== 15 ? Math.floor(rand() * 4) : 0));
	const least = (m: number, n: number) => {
		for (let k = 0; k < 4; k++) if (turned(m, n + k) === m) return k;
		return 0;
	};
	if (turns.every((n, i) => least(base[i], n) === 0)) turns[planets[0]]++;
	return { w, h, port, planets, base, turns, par: turns.reduce((sum, n, i) => sum + least(base[i], n), 0) };
}

/** The cells the port reaches now. */
export function litOf(b: Board): Set<number> {
	const lit = new Set([b.port]);
	const queue = [b.port];
	while (queue.length) {
		const at = queue.pop()!;
		const mask = turned(b.base[at], b.turns[at]);
		const [x, y] = [at % b.w, Math.floor(at / b.w)];
		for (const d of DIRS) {
			if (!(mask & d.bit) || x + d.dx < 0 || x + d.dx >= b.w || y + d.dy < 0 || y + d.dy >= b.h) continue;
			const to = at + d.dx + d.dy * b.w;
			if (lit.has(to) || !(turned(b.base[to], b.turns[to]) & d.back)) continue;
			lit.add(to);
			queue.push(to);
		}
	}
	return lit;
}
export const solved = (b: Board, lit = litOf(b)) => b.planets.every((p) => lit.has(p));
export const starsFor = (b: Board, taps: number) => (taps <= b.par + 2 ? 3 : taps <= b.par * 1.6 + 4 ? 2 : 1);
export const PIPE_COINS = (level: number, stars: number) => 20 + Math.min(80, level * 2) + stars * 10;

/** True when a tile's current rotation matches its solved connectivity (respecting symmetries). */
export const tileAligned = (mask: number, turns: number): boolean =>
	!mask || mask === 15 || turned(mask, turns) === mask;

/** Pick one high-value misaligned tile to nudge the player without spoiling the whole board. */
export function hintTileOf(b: Board): number {
	const lit = litOf(b);
	const misaligned: number[] = [];
	for (let i = 0; i < b.base.length; i++) {
		if (!tileAligned(b.base[i], b.turns[i])) misaligned.push(i);
	}
	if (!misaligned.length) return -1;
	// Prefer a misaligned tile sitting on the frontier of the currently powered network.
	const frontier = misaligned.find((i) => {
		if (lit.has(i)) return true;
		const [x, y] = [i % b.w, Math.floor(i / b.w)];
		return DIRS.some((d) => {
			const [nx, ny] = [x + d.dx, y + d.dy];
			return nx >= 0 && nx < b.w && ny >= 0 && ny < b.h && lit.has(ny * b.w + nx);
		});
	});
	if (frontier !== undefined) return frontier;
	const planet = misaligned.find((i) => b.planets.includes(i));
	return planet ?? misaligned[0];
}

/** Undo the most recent tile rotation in-place, returning the reverted index or null. */
export function undoTurn(b: Board, history: number[]): number | null {
	const idx = history.pop();
	if (idx === undefined || idx < 0 || idx >= b.turns.length || b.turns[idx] <= 0) return null;
	b.turns[idx] -= 1;
	return idx;
}

export const DAILY_PIPE_LEVEL = 24;
export const DAILY_PIPE_KEY = 'pipe.daily';
export const DAILY_PIPE_COINS = 100;
export const DAILY_PIPE_PERFECT_BONUS = 40;
export const DAILY_PIPE_SHARDS = 3;

export const dailyBoardOf = (day = dayKey()): Board => boardOf(DAILY_PIPE_LEVEL, `daily.${day}`);
