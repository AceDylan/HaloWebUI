/** Paints a round of 塔防. The board that never changes is painted once. */
import { canvasOf, INK } from './art';
import { pic } from './base-draw';
import { COLS, maps, rangeOf, ROWS, towerOf, type TowerId } from './tower-data';
import { canMerge, canStand, roadCells, roadLength, spotAt, type Round, type Tower } from './tower-engine';

export interface Board {
	/** CSS pixels of a cell, and where the board begins */
	cell: number;
	x: number;
	y: number;
}
export const boardFor = (w: number, h: number): Board => {
	const cell = Math.min(w / (COLS + 0.3), h / (ROWS + 0.3));
	return { cell, x: (w - cell * COLS) / 2, y: (h - cell * ROWS) / 2 };
};

let ground: { key: string; canvas: HTMLCanvasElement } | null = null;
function groundOf(map: number, cell: number): HTMLCanvasElement {
	const px = Math.round(cell * 2);
	const key = `${map}.${px}`;
	if (ground?.key === key) return ground.canvas;
	const { paths, rocks } = maps[map];
	const canvas = canvasOf(px * COLS, px * ROWS, (ctx) => {
		ctx.scale(px, px);
		const cells = roadCells(map);
		for (let y = 0; y < ROWS; y++) {
			for (let x = 0; x < COLS; x++) {
				if (cells.has(y * COLS + x)) continue;
				ctx.beginPath();
				ctx.roundRect(x + 0.05, y + 0.05, 0.9, 0.9, 0.18);
				ctx.fillStyle = (x + y) % 2 ? 'rgba(255,248,230,0.2)' : 'rgba(255,248,230,0.27)';
				ctx.fill();
			}
		}
		ctx.lineJoin = 'round';
		ctx.lineCap = 'round';
		for (const [color, width] of [[INK, 0.98], ['#f3dfff', 0.84], ['#fff8ea', 0.68]] as const) {
			ctx.strokeStyle = color;
			ctx.lineWidth = width;
			for (const dots of paths) {
				ctx.beginPath();
				dots.forEach(([x, y], i) => (i ? ctx.lineTo(x + 0.5, y + 0.5) : ctx.moveTo(x + 0.5, y + 0.5)));
				ctx.stroke();
			}
		}
		// little arrows: which way they come
		ctx.fillStyle = 'rgba(154,123,240,0.5)';
		paths.forEach((_, p) => {
			for (let d = 1.2; d < roadLength(map, p) - 0.6; d += 1.6) {
				const a = spotAt(map, p, d);
				const b = spotAt(map, p, d + 0.1);
				ctx.save();
				ctx.translate(a.x, a.y);
				ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
				ctx.beginPath();
				ctx.moveTo(0.16, 0);
				ctx.lineTo(-0.08, -0.15);
				ctx.lineTo(-0.02, 0);
				ctx.lineTo(-0.08, 0.15);
				ctx.fill();
				ctx.restore();
			}
		});
		for (const [x, y] of rocks) {
			ctx.save();
			ctx.translate(x + 0.5, y + 0.55);
			ctx.lineWidth = 0.06;
			ctx.strokeStyle = INK;
			for (const [dx, dy, r, c] of [[-0.16, 0.06, 0.26, '#b79ce8'], [0.17, 0.1, 0.22, '#9a7bf0'], [0.02, -0.14, 0.24, '#d3c0f7']] as const) {
				ctx.beginPath();
				ctx.moveTo(dx - r, dy + r * 0.7);
				ctx.lineTo(dx - r * 0.7, dy - r * 0.6);
				ctx.lineTo(dx + r * 0.1, dy - r);
				ctx.lineTo(dx + r, dy - r * 0.1);
				ctx.lineTo(dx + r * 0.7, dy + r * 0.7);
				ctx.closePath();
				ctx.fillStyle = c;
				ctx.fill();
				ctx.stroke();
			}
			ctx.restore();
		}
	});
	ground = { key, canvas };
	return canvas;
}

export interface Look {
	/** the kind about to be put down and the cell under a mouse or finger */
	holding: TowerId | '';
	hover: { x: number; y: number } | null;
	picked: Tower | null;
	/** a turret being dragged, where the finger is (in cells) */
	drag: { tower: Tower; x: number; y: number } | null;
}

export function drawRound(ctx: CanvasRenderingContext2D, round: Round, look: Look, size: { w: number; h: number; dpr: number }, time: number) {
	const board = boardFor(size.w, size.h);
	const map = round.setup.map;
	ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
	const sky = pic(`space-${maps[map].sky}`);
	if (sky) {
		const s = Math.max(size.w, size.h);
		ctx.drawImage(sky, (size.w - s) / 2, (size.h - s) / 2, s, s);
	} else {
		ctx.fillStyle = '#241552';
		ctx.fillRect(0, 0, size.w, size.h);
	}
	ctx.translate(board.x, board.y);
	ctx.drawImage(groundOf(map, board.cell), 0, 0, board.cell * COLS, board.cell * ROWS);
	ctx.scale(board.cell, board.cell);
	ctx.lineJoin = 'round';
	ctx.lineCap = 'round';

	// the way out is the port's core
	const ends = new Set<string>();
	maps[map].paths.forEach((_, p) => {
		const e = spotAt(map, p, roadLength(map, p) - 0.75);
		const key = `${e.x}.${e.y}`;
		if (ends.has(key)) return;
		ends.add(key);
		const pulse = 0.4 + Math.sin(time * 3) * 0.03;
		ctx.beginPath();
		ctx.arc(e.x, e.y, pulse, 0, 7);
		ctx.fillStyle = round.core > round.coreMax * 0.3 ? '#46d39a' : '#ff5a50';
		ctx.fill();
		ctx.lineWidth = 0.07;
		ctx.strokeStyle = INK;
		ctx.stroke();
		const heart = pic('icon-heart');
		if (heart) ctx.drawImage(heart, e.x - 0.26, e.y - 0.26, 0.52, 0.52);
	});

	// 虫巢: a scheduled task that failed, by the way in until it is mended
	for (let i = 0; i < (round.setup.nests ?? 0); i++) {
		const path = i % maps[map].paths.length;
		const n = spotAt(map, path, 1 + Math.floor(i / maps[map].paths.length) * 1.1);
		const r = 0.42 + Math.sin(time * 2 + i) * 0.03;
		ctx.beginPath();
		ctx.arc(n.x, n.y, r, 0, 7);
		ctx.fillStyle = '#7a3fb0';
		ctx.fill();
		ctx.lineWidth = 0.07;
		ctx.strokeStyle = INK;
		ctx.stroke();
		const bug = pic('foe-0');
		if (bug) ctx.drawImage(bug, n.x - 0.3, n.y - 0.3, 0.6, 0.6);
	}

	for (const b of round.burns) {
		ctx.globalAlpha = 0.28 + Math.sin(time * 20) * 0.05;
		ctx.fillStyle = '#ff7a3c';
		ctx.beginPath();
		ctx.arc(b.x, b.y, b.r, 0, 7);
		ctx.fill();
		ctx.globalAlpha = 1;
	}

	const circle = (x: number, y: number, r: number, color: string) => {
		ctx.beginPath();
		ctx.arc(x, y, Math.min(r, 14), 0, 7);
		ctx.fillStyle = color;
		ctx.globalAlpha = 0.18;
		ctx.fill();
		ctx.globalAlpha = 0.9;
		ctx.lineWidth = 0.05;
		ctx.strokeStyle = color;
		ctx.stroke();
		ctx.globalAlpha = 1;
	};
	const active = look.drag?.tower ?? look.picked;
	if (active) circle(active.x + 0.5, active.y + 0.5, rangeOf(active.k, active.lv), '#ffffff');
	if (look.holding) {
		for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
			if (!canStand(round, x, y)) continue;
			ctx.beginPath();
			ctx.arc(x + 0.5, y + 0.5, 0.09, 0, 7);
			ctx.fillStyle = 'rgba(255,255,255,0.75)';
			ctx.fill();
		}
		if (look.hover) {
			const ok = canStand(round, look.hover.x, look.hover.y);
			circle(look.hover.x + 0.5, look.hover.y + 0.5, rangeOf(look.holding, 1), ok ? '#7dffc0' : '#ff8a80');
			ctx.globalAlpha = 0.7;
			turret(ctx, look.holding, look.hover.x + 0.5, look.hover.y + 0.5, 1, 0, 0);
			ctx.globalAlpha = 1;
		}
	}

	for (const t of [...round.towers].sort((a, b) => a.y - b.y)) {
		const dragged = look.drag?.tower === t;
		if (active && canMerge(active, t)) {
			ctx.beginPath();
			ctx.arc(t.x + 0.5, t.y + 0.5, 0.5 + Math.sin(time * 6) * 0.04, 0, 7);
			ctx.fillStyle = 'rgba(255,200,61,0.65)';
			ctx.fill();
		}
		if (dragged) ctx.globalAlpha = 0.35;
		turret(ctx, t.k, t.x + 0.5, t.y + 0.5, t.lv, t.kick, t.off);
		ctx.globalAlpha = 1;
	}

	for (const f of [...round.foes].sort((a, b) => a.y - b.y)) {
		if (f.d < 0.2) continue;
		const boss = f.boss >= 0;
		const img = pic(boss ? `boss-${f.boss}` : `foe-${f.k}`);
		const r = boss ? 0.78 : f.small ? 0.26 : 0.38;
		const bob = Math.sin(time * 7 + f.id) * 0.05;
		const cold = f.slow > 0 || round.slowAll > 0;
		if (img) {
			ctx.save();
			ctx.translate(f.x, f.y - 0.1 + bob);
			ctx.rotate(Math.sin(time * 5 + f.id) * 0.07);
			const k = (r * 2) / Math.max(img.width, img.height);
			ctx.drawImage(img, (-img.width * k) / 2, (-img.height * k) / 2, img.width * k, img.height * k);
			ctx.restore();
		}
		if (f.flash > 0 || cold || f.stun > 0) {
			ctx.beginPath();
			ctx.arc(f.x, f.y - 0.1 + bob, r * 0.92, 0, 7);
			ctx.fillStyle = f.flash > 0 ? 'rgba(255,255,255,0.55)' : f.stun > 0 ? 'rgba(150,220,255,0.6)' : 'rgba(110,180,255,0.32)';
			ctx.fill();
		}
		if (f.hp < f.max) {
			const w = boss ? 1.5 : 0.66;
			const y = f.y - r - 0.24;
			ctx.fillStyle = INK;
			ctx.fillRect(f.x - w / 2 - 0.04, y - 0.04, w + 0.08, boss ? 0.2 : 0.15);
			ctx.fillStyle = boss ? '#ff5a50' : f.armor > 3 ? '#b9c3d6' : '#7be08a';
			ctx.fillRect(f.x - w / 2, y, Math.max(0, w * (f.hp / f.max)), boss ? 0.12 : 0.07);
		}
	}

	for (const s of round.shots) {
		ctx.save();
		ctx.translate(s.x, s.y);
		if (s.kind === 'ball') {
			ctx.beginPath();
			ctx.arc(0, 0, 0.09 + s.lv * 0.015, 0, 7);
			ctx.fillStyle = '#ffd25e';
			ctx.fill();
			ctx.lineWidth = 0.04;
			ctx.strokeStyle = INK;
			ctx.stroke();
		} else {
			ctx.rotate(Math.atan2(s.ty - s.y, s.tx - s.x) + Math.PI / 2);
			const img = pic(s.kind === 'rocket' ? 'icon-rocket' : 'cargo-beacon');
			const k = s.kind === 'rocket' ? 0.42 + s.lv * 0.03 : 0.4;
			if (img) {
				if (s.kind === 'rocket') ctx.rotate(-Math.PI / 4);
				ctx.drawImage(img, -k / 2, -k / 2, k, k);
			}
		}
		ctx.restore();
	}
	for (const m of round.marks) {
		if (m.kind === 'beam') {
			for (const [w, c] of [[m.w * 0.05, m.color], [m.w * 0.02, '#fff']] as const) {
				ctx.strokeStyle = c;
				ctx.lineWidth = w;
				ctx.beginPath();
				ctx.moveTo(m.x, m.y);
				ctx.lineTo(m.tx, m.ty);
				ctx.stroke();
			}
		} else if (m.kind === 'bolt') {
			for (const [w, c] of [[0.14, '#a46bff'], [0.05, '#fff']] as const) {
				ctx.strokeStyle = c;
				ctx.lineWidth = w;
				ctx.beginPath();
				m.dots.forEach(([x, y], i) => {
					if (!i) return ctx.moveTo(x, y);
					const [px, py] = m.dots[i - 1];
					const n = Math.sin(i * 9 + time * 40) * 0.22;
					ctx.lineTo((px + x) / 2 + n, (py + y) / 2 - n);
					ctx.lineTo(x, y);
				});
				ctx.stroke();
			}
		} else if (m.kind === 'ring') {
			ctx.globalAlpha = Math.min(1, m.life * 3);
			ctx.strokeStyle = m.color;
			ctx.lineWidth = 0.1;
			ctx.beginPath();
			ctx.arc(m.x, m.y, m.r * (1 - m.life * 0.9), 0, 7);
			ctx.stroke();
			ctx.globalAlpha = 1;
		} else {
			ctx.globalAlpha = Math.min(1, m.life * 2);
			text(ctx, m.text, m.x, m.y - (1 - m.life) * 0.6, 0.42, m.color);
			ctx.globalAlpha = 1;
		}
	}
	for (const b of round.bombs) {
		const y = b.y - b.t * 7;
		const img = pic('icon-comet');
		ctx.globalAlpha = 0.5;
		ctx.strokeStyle = '#ff8a50';
		ctx.lineWidth = 0.06;
		ctx.beginPath();
		ctx.arc(b.x, b.y, 1.4 * Math.max(0.1, 1 - b.t), 0, 7);
		ctx.stroke();
		ctx.globalAlpha = 1;
		if (img) ctx.drawImage(img, b.x - 0.45, y - 0.45, 0.9, 0.9);
	}
	if (look.drag) turret(ctx, look.drag.tower.k, look.drag.x, look.drag.y - 0.25, look.drag.tower.lv, 0, 0);
	if (round.slowAll > 0 || round.rush > 0) {
		ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
		ctx.fillStyle = round.rush > 0 ? 'rgba(255,214,94,0.1)' : 'rgba(110,170,255,0.18)';
		ctx.fillRect(0, 0, size.w, size.h);
	}
	ctx.setTransform(1, 0, 0, 1, 0, 0);
}

function turret(ctx: CanvasRenderingContext2D, k: TowerId, x: number, y: number, lv: number, kick: number, off: number) {
	const img = pic(`tower-${k}`);
	const s = 0.98 + lv * 0.06;
	ctx.beginPath();
	ctx.ellipse(x, y + 0.34, 0.4, 0.15, 0, 0, 7);
	ctx.fillStyle = lv >= 3 ? towerOf(k).color : 'rgba(42,20,64,0.35)';
	ctx.fill();
	if (img) ctx.drawImage(img, x - s / 2, y - s * 0.6 + kick * 0.05, s, s * (1 - kick * 0.05));
	for (let i = 0; i < lv; i++) {
		ctx.beginPath();
		ctx.arc(x - (lv - 1) * 0.08 + i * 0.16, y + 0.42, 0.07, 0, 7);
		ctx.fillStyle = lv >= 5 ? '#ff6b9d' : lv >= 3 ? '#ffc83d' : '#fff';
		ctx.fill();
		ctx.lineWidth = 0.035;
		ctx.strokeStyle = INK;
		ctx.stroke();
	}
	if (off > 0) text(ctx, 'z', x + 0.3, y - 0.4, 0.4, '#fff');
}
function text(ctx: CanvasRenderingContext2D, words: string, x: number, y: number, size: number, color: string) {
	ctx.font = `900 ${size}px system-ui, sans-serif`;
	ctx.textAlign = 'center';
	ctx.lineWidth = size * 0.22;
	ctx.strokeStyle = INK;
	ctx.strokeText(words, x, y);
	ctx.fillStyle = color;
	ctx.fillText(words, x, y);
}
