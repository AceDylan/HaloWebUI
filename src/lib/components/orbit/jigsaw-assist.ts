/**
 * 图库拼图辅助规则：边角片识别与整齐排布、智能提示一片、收藏原画结算加成。
 * 纯函数模块（无 DOM）。
 */
import type { Piece } from './jigsaw';

export const FAV_JIGSAW_BONUS = 0.25;
export const JIGSAW_HINTS_PER_ROUND = 1;

export const isEdgePiece = (p: Piece): boolean =>
	p.top === 0 || p.right === 0 || p.bottom === 0 || p.left === 0;

/**
 * Neatly lay out all unplaced pieces inside the loose area, placing edge/corner pieces first
 * so large puzzles (24/48 pieces) stay easy to scan on touchscreens.
 */
export function sortLoosePieces(
	pieces: readonly Piece[],
	loose: { x: number; y: number; w: number; h: number },
	cw: number,
	ch: number
): number {
	const looseList = pieces
		.filter((p) => !p.set)
		.sort((a, b) => Number(isEdgePiece(b)) - Number(isEdgePiece(a)) || a.row - b.row || a.col - b.col);
	if (!looseList.length) return 0;
	const wide = Math.max(
		1,
		Math.ceil(Math.sqrt((looseList.length * loose.w) / Math.max(40, loose.h) / Math.max(0.25, cw / Math.max(1, ch))))
	);
	const tall = Math.ceil(looseList.length / wide);
	looseList.forEach((p, i) => {
		p.x = loose.x + ((i % wide) + 0.5) * (loose.w / wide);
		p.y = loose.y + (Math.floor(i / wide) + 0.5) * (loose.h / tall);
	});
	return looseList.length;
}

/** Pick the most helpful unplaced piece: prefers pieces adjacent to placed ones, then edge pieces. */
export function pickHintPiece(pieces: readonly Piece[]): Piece | null {
	const placed = new Set(pieces.filter((p) => p.set).map((p) => `${p.col},${p.row}`));
	const unplaced = pieces.filter((p) => !p.set);
	if (!unplaced.length) return null;
	const touching = (p: Piece) =>
		placed.has(`${p.col - 1},${p.row}`) ||
		placed.has(`${p.col + 1},${p.row}`) ||
		placed.has(`${p.col},${p.row - 1}`) ||
		placed.has(`${p.col},${p.row + 1}`);
	return (
		unplaced.find((p) => isEdgePiece(p) && touching(p)) ??
		unplaced.find((p) => touching(p)) ??
		unplaced.find((p) => isEdgePiece(p)) ??
		unplaced[0]
	);
}
