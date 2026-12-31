/** Paints ships made of parts: in the yard, in a duel, and as the ship of 远征. */
import { canvasOf, INK, loadAll } from './art';
import { pic } from './base-draw';
import { cellsOf, partOf, parts, SHIELD_REACH, type Piece, type Trouble } from './ship-data';
import type { Duel, Unit, Vessel } from './ship-engine';

type Draw = CanvasRenderingContext2D;

/** One part, `cell` px a cell, its plate in one piece whatever its shape. */
export function drawPiece(ctx: Draw, piece: Piece, cell: number, how: { bad?: Trouble; flash?: number; hurt?: number; dead?: boolean; lift?: boolean } = {}) {
	const kind = partOf(piece.id)!;
	const cells = cellsOf(piece);
	const has = (x: number, y: number) => cells.some((c) => c.x === x && c.y === y);
	const pad = cell * 0.05;
	const shape = (grow: number, color: string) => {
		ctx.fillStyle = color;
		for (const c of cells) {
			const l = has(c.x - 1, c.y) ? 0 : pad - grow;
			const r = has(c.x + 1, c.y) ? 0 : pad - grow;
			const t = has(c.x, c.y - 1) ? 0 : pad - grow;
			const b = has(c.x, c.y + 1) ? 0 : pad - grow;
			ctx.beginPath();
			ctx.roundRect(c.x * cell + l, c.y * cell + t, cell - l - r + (r ? 0 : 0.6), cell - t - b + (b ? 0 : 0.6), [l || t ? (l && t ? cell * 0.2 : 0) : 0, r && t ? cell * 0.2 : 0, r && b ? cell * 0.2 : 0, l && b ? cell * 0.2 : 0]);
			ctx.fill();
		}
	};
	shape(cell * 0.045, INK);
	shape(-cell * 0.02, how.bad ? '#b8b0c4' : kind.color);
	const xs = cells.map((c) => c.x);
	const ys = cells.map((c) => c.y);
	// an odd shape carries its picture on the cell the others touch
	const box = cells.length === 3 ? { x: xs.reduce((a, b) => a + b, 0) / 3 - 0.08, y: ys.reduce((a, b) => a + b, 0) / 3 - 0.08, w: 1.16, h: 1.16 } : { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs) + 1, h: Math.max(...ys) - Math.min(...ys) + 1 };
	const img = pic(`part-${piece.id}`);
	if (img) {
		const k = Math.min((box.w * cell * 0.94) / img.width, (box.h * cell * 0.94) / img.height);
		ctx.save();
		if (how.bad) ctx.globalAlpha *= 0.5;
		ctx.translate((box.x + box.w / 2) * cell, (box.y + box.h / 2) * cell);
		if (piece.id === 'wing' && piece.r % 2) ctx.rotate(Math.PI / 2);
		ctx.drawImage(img, (-img.width * k) / 2, (-img.height * k) / 2, img.width * k, img.height * k);
		ctx.restore();
	}
	if (how.hurt) {
		ctx.fillStyle = `rgba(60,10,20,${how.hurt * 0.55})`;
		for (const c of cells) ctx.fillRect(c.x * cell + pad, c.y * cell + pad, cell - pad * 2, cell - pad * 2);
	}
	if (how.flash) {
		ctx.fillStyle = 'rgba(255,255,255,0.75)';
		for (const c of cells) ctx.fillRect(c.x * cell, c.y * cell, cell, cell);
	}
	if (how.bad) {
		const c = cells[0];
		ctx.beginPath();
		ctx.arc((c.x + 0.24) * cell, (c.y + 0.24) * cell, cell * 0.17, 0, 7);
		ctx.fillStyle = '#ff5a50';
		ctx.fill();
		ctx.lineWidth = Math.max(1.5, cell * 0.04);
		ctx.strokeStyle = INK;
		ctx.stroke();
		ctx.fillStyle = '#fff';
		ctx.font = `900 ${cell * 0.24}px system-ui`;
		ctx.textAlign = 'center';
		ctx.fillText('!', (c.x + 0.24) * cell, (c.y + 0.32) * cell);
	}
}

/** The ship as one picture, for 远征 and the slots of the yard. */
export async function shipPicture(pieces: Piece[], size = 220): Promise<HTMLCanvasElement | null> {
	if (!pieces.length) return null;
	await loadAll(parts.map((p) => `part-${p.id}`));
	for (const p of parts) pic(`part-${p.id}`);
	await Promise.resolve();
	const cells = pieces.flatMap(cellsOf);
	const [l, t] = [Math.min(...cells.map((c) => c.x)), Math.min(...cells.map((c) => c.y))];
	const [w, h] = [Math.max(...cells.map((c) => c.x)) - l + 1, Math.max(...cells.map((c) => c.y)) - t + 1];
	const cell = size / Math.max(w, h);
	return canvasOf(w * cell + 8, h * cell + 8, (ctx) => {
		ctx.translate(4 - l * cell, 4 - t * cell);
		for (const p of pieces) drawPiece(ctx, p, cell);
	});
}

export function drawYard(ctx: Draw, pieces: Piece[], n: number, cell: number, trouble: Map<Piece, Trouble>, look: { picked: Piece | null; ghost: { piece: Piece; ok: boolean } | null; reach: boolean; time: number }) {
	for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
		ctx.beginPath();
		ctx.roundRect(x * cell + 2, y * cell + 2, cell - 4, cell - 4, cell * 0.16);
		ctx.fillStyle = (x + y) % 2 ? 'rgba(255,255,255,0.13)' : 'rgba(255,255,255,0.2)';
		ctx.fill();
	}
	for (const p of pieces) {
		if (p.id !== 'engine' || trouble.has(p)) continue;
		const c = cellsOf(p).at(-1)!;
		ctx.fillStyle = '#ffb347';
		ctx.beginPath();
		ctx.moveTo((c.x + 0.25) * cell, (c.y + 1) * cell);
		ctx.lineTo((c.x + 0.5) * cell, (c.y + 1.4 + Math.sin(look.time * 20 + c.x) * 0.1) * cell);
		ctx.lineTo((c.x + 0.75) * cell, (c.y + 1) * cell);
		ctx.fill();
	}
	for (const p of pieces) drawPiece(ctx, p, cell, { bad: trouble.get(p) });
	for (const p of pieces) if (p.id === 'shield' && !trouble.has(p)) {
		ctx.beginPath();
		ctx.arc((p.x + 0.5) * cell, (p.y + 0.5) * cell, SHIELD_REACH * cell, 0, 7);
		ctx.fillStyle = 'rgba(110,230,215,0.13)';
		ctx.fill();
		ctx.strokeStyle = 'rgba(110,230,215,0.65)';
		ctx.lineWidth = 2;
		ctx.stroke();
	}
	for (const [piece, color] of [[look.ghost?.piece, look.ghost?.ok ? 'rgba(70,211,154,0.75)' : 'rgba(255,90,80,0.75)'], [look.picked, 'rgba(255,200,61,0.9)']] as const) {
		if (!piece) continue;
		if (piece === look.ghost?.piece) {
			ctx.globalAlpha = 0.75;
			drawPiece(ctx, piece, cell);
			ctx.globalAlpha = 1;
		}
		ctx.strokeStyle = color;
		ctx.lineWidth = 4;
		for (const c of cellsOf(piece)) ctx.strokeRect(c.x * cell + 3, c.y * cell + 3, cell - 6, cell - 6);
	}
}

export function drawDuel(ctx: Draw, d: Duel, size: { w: number; h: number; dpr: number }, time: number) {
	ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
	const sky = pic('space-2');
	if (sky) {
		const s = Math.max(size.w, size.h);
		for (let i = 0; i < 2; i++) ctx.drawImage(sky, (size.w - s) / 2, ((time * 14) % s) - i * s, s, s + 1);
	} else {
		ctx.fillStyle = '#1b1040';
		ctx.fillRect(0, 0, size.w, size.h);
	}
	const wide = size.w > size.h * 1.15;
	const most = Math.max(d.ships[0].n, d.ships[1].n) + 0.6;
	const cell = wide ? Math.min((size.w * 0.42) / most, (size.h * 0.86) / most) : Math.min((size.w * 0.86) / most, (size.h * 0.41) / most);
	const spots = wide
		? [{ x: size.w * 0.25, y: size.h / 2, a: Math.PI / 2 }, { x: size.w * 0.75, y: size.h / 2, a: -Math.PI / 2 }]
		: [{ x: size.w / 2, y: size.h * 0.75, a: 0 }, { x: size.w / 2, y: size.h * 0.25, a: Math.PI }];
	const where = (side: 0 | 1, x: number, y: number) => {
		const s = spots[side];
		const sway = Math.sin(time * 1.6 + side * 2) * cell * 0.25;
		const [dx, dy] = [(x - d.ships[side].n / 2) * cell + sway, (y - d.ships[side].n / 2) * cell];
		return { x: s.x + dx * Math.cos(s.a) - dy * Math.sin(s.a), y: s.y + dx * Math.sin(s.a) + dy * Math.cos(s.a) };
	};
	const ship = (side: 0 | 1, v: Vessel) => {
		const s = spots[side];
		ctx.save();
		ctx.translate(s.x, s.y);
		ctx.rotate(s.a);
		ctx.translate((-v.n / 2) * cell + Math.sin(time * 1.6 + side * 2) * cell * 0.25, (-v.n / 2) * cell);
		for (const u of v.units) {
			if (u.dead || u.piece.id !== 'engine' || !u.works) continue;
			ctx.fillStyle = '#ffb347';
			ctx.beginPath();
			ctx.moveTo((u.x - 0.26) * cell, (u.y + 0.95) * cell);
			ctx.lineTo(u.x * cell, (u.y + 1.5 + Math.random() * 0.3) * cell);
			ctx.lineTo((u.x + 0.26) * cell, (u.y + 0.95) * cell);
			ctx.fill();
		}
		for (const u of v.units) if (!u.dead) drawPiece(ctx, u.piece, cell, { bad: u.works ? undefined : 'power', flash: u.flash, hurt: 1 - u.hp / u.max });
		for (const u of v.units) if (!u.dead && u.hold > 1) bubble(ctx, u, cell);
		ctx.restore();
	};
	ship(1, d.ships[1]);
	ship(0, d.ships[0]);
	ctx.lineCap = 'round';
	for (const s of d.shots) {
		const a = where(s.side, s.from.x, s.from.y - 0.8);
		const b = where((1 - s.side) as 0 | 1, s.to.x + (s.miss ? 2.4 : 0), s.to.y);
		const k = s.t / s.time;
		if (s.kind === 'laser') {
			for (const [w, c] of [[7, s.side ? '#ff7d5c' : '#35d3f0'], [2.5, '#fff']] as const) {
				ctx.strokeStyle = c;
				ctx.lineWidth = w;
				ctx.beginPath();
				ctx.moveTo(a.x, a.y);
				ctx.lineTo(b.x, b.y);
				ctx.stroke();
			}
			continue;
		}
		const bend = s.kind === 'missile' ? Math.sin(k * Math.PI) * 60 * (s.from.x % 2 ? 1 : -1) : s.kind === 'drone' ? Math.sin(k * 6) * 14 : 0;
		const x = a.x + (b.x - a.x) * k + bend * (wide ? 0 : 1);
		const y = a.y + (b.y - a.y) * k + bend * (wide ? 1 : 0);
		const img = s.kind === 'missile' ? pic('icon-rocket') : null;
		if (img) {
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 4);
			ctx.drawImage(img, -15, -15, 30, 30);
			ctx.restore();
		} else {
			ctx.beginPath();
			ctx.arc(x, y, s.kind === 'drone' ? 6 : 3.5, 0, 7);
			ctx.fillStyle = s.kind === 'drone' ? '#7dea6b' : '#ffd25e';
			ctx.fill();
			ctx.lineWidth = 2;
			ctx.strokeStyle = INK;
			ctx.stroke();
		}
	}
	for (const b of d.booms) {
		const p = where(b.side, b.x, b.y);
		const k = 1 - b.life * 2;
		ctx.globalAlpha = Math.max(0, Math.min(1, b.life * 3));
		for (const [r, c] of [[1, '#ff7d3c'], [0.62, '#ffd25e'], [0.3, '#fff']] as const) {
			ctx.beginPath();
			ctx.arc(p.x, p.y, Math.max(1, cell * (b.big ? 2.6 : 1.1) * r * (0.5 + k * 0.6)), 0, 7);
			ctx.fillStyle = c;
			ctx.fill();
		}
		ctx.globalAlpha = 1;
	}
	for (const w of d.words) {
		const p = where(w.side, w.x, w.y);
		ctx.globalAlpha = Math.min(1, w.life * 2);
		ctx.font = '900 15px system-ui';
		ctx.textAlign = 'center';
		ctx.lineWidth = 4;
		ctx.strokeStyle = INK;
		ctx.strokeText(w.text, p.x, p.y - (1 - w.life) * 20);
		ctx.fillStyle = '#bfe9ff';
		ctx.fillText(w.text, p.x, p.y - (1 - w.life) * 20);
		ctx.globalAlpha = 1;
	}
	ctx.setTransform(1, 0, 0, 1, 0, 0);
}
function bubble(ctx: Draw, u: Unit, cell: number) {
	ctx.beginPath();
	ctx.arc(u.x * cell, u.y * cell, SHIELD_REACH * cell, 0, 7);
	ctx.strokeStyle = 'rgba(120,240,225,0.75)';
	ctx.lineWidth = 2.5;
	ctx.stroke();
	ctx.fillStyle = 'rgba(120,240,225,0.12)';
	ctx.fill();
}
