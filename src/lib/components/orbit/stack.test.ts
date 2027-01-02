import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/image-studio', () => ({ getImageStudioItemPage: vi.fn() }));

import { cutPieces, cuts, table } from './jigsaw';
import { distinctPrompts, farthest } from './pictures';
import { deal, hintTileOf, isClear, isFree, isFull, levelOf, mix, putAside, starsOf, take, TRAY, trayOf, type Tile } from './stack';

/** Can it be cleared at all? Follows the dealer's promise by searching a little. */
function clears(tiles: Tile[], tries = 400): boolean {
	for (let n = 0; n < tries; n++) {
		const board = tiles.map((t) => ({ ...t }));
		for (;;) {
			const free = board.filter((t) => isFree(board, t));
			if (!free.length) break;
			const tray = trayOf(board);
			const score = (t: Tile) => {
				const held = tray.filter((o) => o.kind === t.kind).length;
				const open = free.filter((o) => o.kind === t.kind).length;
				return (held + open >= 3 ? 6 + held : held * 1.5 + open * 0.7) + Math.random() * 1.5;
			};
			take(board, free.map((t) => [score(t), t] as const).sort((a, b) => b[0] - a[0])[0][1]);
			if (isFull(board)) break;
		}
		if (isClear(board)) return true;
	}
	return false;
}

describe('叠叠寻宝', () => {
	it('deals every kind in threes, and a board that can be cleared', () => {
		for (const n of [1, 2, 3, 5, 9, 16, 25, 40]) {
			const tiles = deal(levelOf(n), n * 131);
			const kinds = new Map<number, number>();
			for (const t of tiles) kinds.set(t.kind, (kinds.get(t.kind) ?? 0) + 1);
			expect([...kinds.values()].every((c) => c % 3 === 0), `level ${n}`).toBe(true);
			expect(kinds.has(-1)).toBe(false);
			expect(clears(tiles), `level ${n}`).toBe(true);
		}
	});
	it('gets harder for ever, never beyond the pictures there are', () => {
		expect(levelOf(40).tiles).toBeGreaterThan(levelOf(4).tiles);
		expect(levelOf(5).tiles).toBeGreaterThan(levelOf(6).tiles - 6);
		expect(levelOf(5000).kinds).toBeLessThanOrEqual(16);
	});
	const row = (kinds: number[]): Tile[] => kinds.map((kind, id) => ({ id, x: id * 2, y: 0, z: 0, kind, at: 'board', seat: 0 }));
	it('puts like next to like, and three leave', () => {
		const tiles = row([1, 2, 1, 1, 3]);
		take(tiles, tiles[0]);
		take(tiles, tiles[1]);
		take(tiles, tiles[2]);
		expect(trayOf(tiles).map((t) => t.kind)).toEqual([1, 1, 2]);
		expect(take(tiles, tiles[3])).toHaveLength(3);
		expect(trayOf(tiles).map((t) => [t.kind, t.seat])).toEqual([[2, 0]]);
	});
	it('is over at seven, and putting three aside makes room', () => {
		const tiles = row([1, 2, 3, 4, 5, 6, 7]);
		tiles.forEach((t) => take(tiles, t));
		expect(trayOf(tiles)).toHaveLength(TRAY);
		expect(isFull(tiles)).toBe(true);
		expect(putAside(tiles)).toBe(true);
		expect(isFull(tiles)).toBe(false);
		expect(tiles.filter((t) => t.at === 'shelf')).toHaveLength(3);
		expect(putAside(tiles)).toBe(false);
	});
	it('mixes the pictures of the heap only', () => {
		const tiles = row([1, 1, 1, 2, 2, 2]);
		take(tiles, tiles[0]);
		mix(tiles);
		expect(tiles[0]).toMatchObject({ kind: 1, at: 'tray' });
		expect(tiles.map((t) => t.kind).sort()).toEqual([1, 1, 1, 2, 2, 2]);
	});
	it('gives three stars for no help', () => expect([0, 1, 2, 3].map(starsOf)).toEqual([3, 2, 2, 1]));
	it('prioritizes immediate tray completion, then tray+open pairs, then open triples in hintTileOf', () => {
		// 1. Completes a tray pair of 2 immediately
		const t1 = row([1, 1, 2, 2, 2, 1]);
		take(t1, t1[0]);
		take(t1, t1[1]);
		expect(hintTileOf(t1)?.kind).toBe(1);

		// 2. Matches 1 in tray when >= 2 open copies exist over unrelated open triple
		const t2 = row([3, 2, 2, 2, 3, 3]);
		take(t2, t2[0]);
		expect(hintTileOf(t2)?.kind).toBe(3);

		// 3. Picks an open triple when tray is empty
		const t3 = row([4, 5, 6, 6, 6, 4]);
		expect(hintTileOf(t3)?.kind).toBe(6);

		// 4. Returns null when no open tiles exist
		expect(hintTileOf([])).toBeNull();
	});
	it('picks pictures that do not look alike', () => {
		const all = [[0], [1], [100], [2], [50]].map((look, i) => ({ one: i, look }));
		expect(farthest(all, 3)).toEqual([0, 2, 4]);
		const same = [{ id: 'a', url: 'u', prompt: 'cat' }, { id: 'b', url: 'v', prompt: 'cat' }, { id: 'c', url: 'w', prompt: '' }];
		expect(distinctPrompts(same as never)).toHaveLength(2);
	});
});

describe('拼图', () => {
	it('cuts sides that fit each other, and a straight edge', () => {
		for (const c of cuts) {
			const pieces = cutPieces(c.cols, c.rows, 5);
			expect(pieces).toHaveLength(c.id);
			for (const p of pieces) {
				expect(p.left === 0).toBe(p.col === 0);
				expect(p.bottom === 0).toBe(p.row === c.rows - 1);
				const right = pieces.find((o) => o.row === p.row && o.col === p.col + 1);
				const below = pieces.find((o) => o.col === p.col && o.row === p.row + 1);
				if (right) expect(p.right + right.left).toBe(0);
				if (below) expect(p.bottom + below.top).toBe(0);
			}
		}
	});
	it('leaves room for loose pieces on every screen', () => {
		for (const [w, h] of [[390, 740], [345, 680], [711, 660], [770, 600], [972, 660]]) {
			for (const ratio of [0.56, 1, 1.78]) {
				const { board, loose } = table(w, h, ratio);
				expect(board.x).toBeGreaterThanOrEqual(0);
				expect(board.x + board.w).toBeLessThanOrEqual(w);
				expect(board.y + board.h).toBeLessThanOrEqual(h);
				expect(loose.w * loose.h, `${w}x${h} ${ratio}`).toBeGreaterThan(w * h * 0.2);
			}
		}
	});
});
