/** The cut of a jigsaw: which side bulges, and the outline of a piece. Rules only. */
import { seeded } from './rand';

export interface Piece {
	id: number;
	col: number;
	row: number;
	/** centre, in stage pixels */
	x: number;
	y: number;
	set: boolean;
	/** how much each side bulges: 1 out, -1 in, 0 flat (the edge of the picture) */
	top: number;
	right: number;
	bottom: number;
	left: number;
}

export const cuts = [
	{ id: 12, name: '12 片', cols: 4, rows: 3, coins: 50 },
	{ id: 30, name: '30 片', cols: 6, rows: 5, coins: 150 },
	{ id: 56, name: '56 片', cols: 8, rows: 7, coins: 340 }
];

export function cutPieces(cols: number, rows: number, seed: number): Piece[] {
	const rand = seeded(seed);
	const side = () => (rand() < 0.5 ? 1 : -1);
	const across = Array.from({ length: rows }, () => Array.from({ length: cols - 1 }, side));
	const down = Array.from({ length: rows - 1 }, () => Array.from({ length: cols }, side));
	return Array.from({ length: cols * rows }, (_, id) => {
		const col = id % cols;
		const row = Math.floor(id / cols);
		return {
			id,
			col,
			row,
			x: 0,
			y: 0,
			set: false,
			left: col ? -across[row][col - 1] : 0,
			right: col < cols - 1 ? across[row][col] : 0,
			top: row ? -down[row - 1][col] : 0,
			bottom: row < rows - 1 ? down[row][col] : 0
		};
	});
}

/** Traces a piece whose cell is w × h with its corner at 0,0. */
export function outline(ctx: CanvasRenderingContext2D, p: Piece, w: number, h: number) {
	const knob = Math.min(w, h) * 0.23;
	// one side: from here, `len` along, bulging `out` to the left hand
	const edge = (x: number, y: number, ax: number, ay: number, len: number, out: number) => {
		const nx = ay * out;
		const ny = -ax * out;
		const at = (along: number, off: number): [number, number] => [x + ax * along + nx * off, y + ay * along + ny * off];
		if (out) {
			const mid = len / 2;
			ctx.lineTo(...at(mid - knob * 0.55, 0));
			ctx.bezierCurveTo(...at(mid - knob * 0.2, knob * 0.12), ...at(mid - knob * 1.05, knob * 0.95), ...at(mid, knob));
			ctx.bezierCurveTo(...at(mid + knob * 1.05, knob * 0.95), ...at(mid + knob * 0.2, knob * 0.12), ...at(mid + knob * 0.55, 0));
		}
		ctx.lineTo(...at(len, 0));
	};
	ctx.beginPath();
	ctx.moveTo(0, 0);
	edge(0, 0, 1, 0, w, p.top);
	edge(w, 0, 0, 1, h, p.right);
	edge(w, h, -1, 0, w, p.bottom);
	edge(0, h, 0, -1, h, p.left);
	ctx.closePath();
}

/** Where the picture lies and where loose pieces may lie, for a stage of w × h. */
export function table(w: number, h: number, ratio: number) {
	const pad = 12;
	const beside = w > h * 1.12;
	const roomW = beside ? w * 0.6 - pad * 2 : w - pad * 2;
	const roomH = beside ? h - pad * 2 : h * 0.54 - pad;
	const k = Math.min(roomW / ratio, roomH);
	const bw = k * ratio;
	const bh = k;
	const board = { x: beside ? pad + (roomW - bw) / 2 : (w - bw) / 2, y: beside ? (h - bh) / 2 : pad, w: bw, h: bh };
	const loose = beside
		? { x: board.x + bw + pad, y: pad, w: w - board.x - bw - pad * 2, h: h - pad * 2 }
		: { x: pad, y: board.y + bh + pad, w: w - pad * 2, h: h - board.y - bh - pad * 2 };
	return { board, loose };
}
