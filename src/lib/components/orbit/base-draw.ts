/** Paints the port of 星港建设: a deck of tiles in the sky, seen from the south-east corner. */
import { artUrl, canvasOf, INK, loadArt } from './art';
import { buildingOf, cellKey, decorOf, GRAND_AT, gridOf, spanOf, type Item } from './base-data';
import { hourOf, type Hour } from './fishing-data';
import { portArt } from './heroes';

export const TW = 64;
export const TH = 32;

export interface Lens {
	w: number;
	h: number;
	dpr: number;
	zoom: number;
	/** of the middle of the deck, in CSS pixels from the middle of the canvas */
	panX: number;
	panY: number;
	size: number;
}
export const iso = (x: number, y: number) => ({ x: ((x - y) * TW) / 2, y: ((x + y) * TH) / 2 });
export function toScreen(lens: Lens, x: number, y: number) {
	const p = iso(x, y);
	return { x: lens.w / 2 + lens.panX + p.x * lens.zoom, y: lens.h / 2 + lens.panY + (p.y - (lens.size * TH) / 2) * lens.zoom };
}
export function toCell(lens: Lens, sx: number, sy: number) {
	const px = (sx - lens.w / 2 - lens.panX) / lens.zoom;
	const py = (sy - lens.h / 2 - lens.panY) / lens.zoom + (lens.size * TH) / 2;
	return { x: px / TW + py / TH, y: py / TH - px / TW };
}
/** The zoom at which the whole deck (and what stands on it) is in view. */
export const fitZoom = (w: number, h: number, size: number) => Math.min(w / (size * TW + 40), h / (size * TH + 130), 1.7);

export interface Walker {
	who: number;
	x: number;
	y: number;
	/** where it steps to */
	tx: number;
	ty: number;
	left: boolean;
	rest: number;
	hop: number;
}
export interface Flight {
	who: number;
	/** 0 at the dock … 1 out of sight */
	t: number;
	home: boolean;
}
export interface Scene {
	items: Item[];
	level: (id: string) => number;
	linked: Set<string>;
	walkers: Walker[];
	flights: Flight[];
	away: number[];
	hour: Hour;
	/** build mode: the grid shows */
	grid: boolean;
	picked: Item | null;
	ghost: { item: Item; ok: boolean } | null;
	/** a badge over a building */
	badge: (id: string) => boolean;
}

const pics = new Map<string, HTMLImageElement>();
const asked = new Set<string>();
/** The picture if it is here; else it is asked for and drawn from the next frame on. */
export function pic(name: string): HTMLImageElement | undefined {
	const got = pics.get(name);
	if (!got && !asked.has(name)) {
		asked.add(name);
		void loadArt(name).then((img) => (img ? pics.set(name, img) : asked.delete(name)));
	}
	return got;
}
export const buildingArt = (id: string, level: number) => `bld-${id}-${level >= GRAND_AT ? 1 : 0}`;
export const itemArt = (kind: string, level = 1) =>
	kind === 'road' ? artUrl('icon-road') : buildingOf(kind) ? artUrl(buildingArt(kind, level)) : artUrl(`deco-${kind}`);

const tints: Record<Hour, { deck: string; veil: string; dim: number }> = {
	dawn: { deck: '#fff2df', veil: 'rgba(255,190,150,0.22)', dim: 0.1 },
	day: { deck: '#fff8ea', veil: 'rgba(255,255,255,0)', dim: 0 },
	dusk: { deck: '#ffe9d6', veil: 'rgba(240,120,120,0.3)', dim: 0.35 },
	night: { deck: '#efe6ff', veil: 'rgba(38,22,100,0.52)', dim: 1 }
};

let deck: { key: string; canvas: HTMLCanvasElement } | null = null;
const SIDE_H = 26;

function diamond(ctx: CanvasRenderingContext2D, x: number, y: number, n = 1, grow = 0) {
	ctx.beginPath();
	ctx.moveTo(x, y - grow / 2);
	ctx.lineTo(x + (TW / 2) * n + grow, y + (TH / 2) * n);
	ctx.lineTo(x, y + TH * n + grow / 2);
	ctx.lineTo(x - (TW / 2) * n - grow, y + (TH / 2) * n);
	ctx.closePath();
}

/** The deck does not change from frame to frame: painted once for a size and a set of roads. */
function deckOf(size: number, items: Item[], tint: string): HTMLCanvasElement {
	const roads = items.filter((i) => i.kind === 'road');
	const key = `${size}.${tint}.${roads.map((r) => cellKey(r.x, r.y)).join()}`;
	if (deck?.key === key) return deck.canvas;
	const k = 2;
	const w = size * TW + 60;
	const h = size * TH + SIDE_H + 60;
	const canvas = canvasOf(w * k, h * k, (ctx) => {
		ctx.scale(k, k);
		ctx.translate(w / 2, 20);
		ctx.lineJoin = 'round';
		const [half, tall] = [(size * TW) / 2, size * TH];
		// the hull below
		for (const [x, fill] of [[-half, '#c7a7ee'], [half, '#a585dd']] as const) {
			ctx.beginPath();
			ctx.moveTo(x, tall / 2);
			ctx.lineTo(0, tall);
			ctx.lineTo(0, tall + SIDE_H);
			ctx.lineTo(x, tall / 2 + SIDE_H);
			ctx.closePath();
			ctx.fillStyle = fill;
			ctx.fill();
		}
		ctx.lineWidth = 2;
		for (let i = 1; i < size * 2; i++) {
			const t = i / (size * 2);
			const x = -half + t * size * TW;
			const y = tall / 2 + (t < 0.5 ? t : 1 - t) * tall;
			ctx.fillStyle = i % 4 === 2 ? '#ffd25e' : 'rgba(42,20,64,0.22)';
			ctx.beginPath();
			ctx.arc(x, y + SIDE_H / 2, i % 4 === 2 ? 4 : 2, 0, 7);
			ctx.fill();
		}
		ctx.strokeStyle = INK;
		ctx.lineWidth = 4;
		ctx.beginPath();
		ctx.moveTo(-half, tall / 2);
		ctx.lineTo(-half, tall / 2 + SIDE_H);
		ctx.lineTo(0, tall + SIDE_H);
		ctx.lineTo(half, tall / 2 + SIDE_H);
		ctx.lineTo(half, tall / 2);
		ctx.stroke();
		diamond(ctx, 0, 0, size);
		ctx.fillStyle = tint;
		ctx.fill();
		for (let y = 0; y < size; y++) {
			for (let x = 0; x < size; x++) {
				const p = iso(x, y);
				if ((x + y) % 2) {
					diamond(ctx, p.x, p.y);
					ctx.fillStyle = 'rgba(150,120,215,0.13)';
					ctx.fill();
				}
			}
		}
		for (const road of roads) {
			const p = iso(road.x, road.y);
			diamond(ctx, p.x, p.y, 1, 0.6);
			ctx.fillStyle = '#8f86b8';
			ctx.fill();
		}
		const on = new Set(roads.map((r) => cellKey(r.x, r.y)));
		ctx.lineCap = 'round';
		for (const road of roads) {
			const c = iso(road.x + 0.5, road.y + 0.5);
			ctx.strokeStyle = '#ffe08a';
			ctx.lineWidth = 3;
			for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
				if (!on.has(cellKey(road.x + dx, road.y + dy))) continue;
				ctx.setLineDash([4, 6]);
				ctx.beginPath();
				ctx.moveTo(c.x, c.y);
				ctx.lineTo(c.x + ((dx - dy) * TW) / 4, c.y + ((dx + dy) * TH) / 4);
				ctx.stroke();
				ctx.setLineDash([]);
			}
			// the kerb, where no road goes on
			ctx.strokeStyle = 'rgba(42,20,64,0.75)';
			ctx.lineWidth = 2;
			const p = iso(road.x, road.y);
			const corner = [[p.x, p.y], [p.x + TW / 2, p.y + TH / 2], [p.x, p.y + TH], [p.x - TW / 2, p.y + TH / 2]];
			[[0, -1, 0, 1], [1, 0, 1, 2], [0, 1, 2, 3], [-1, 0, 3, 0]].forEach(([dx, dy, a, b]) => {
				if (on.has(cellKey(road.x + dx, road.y + dy))) return;
				ctx.beginPath();
				ctx.moveTo(corner[a][0], corner[a][1]);
				ctx.lineTo(corner[b][0], corner[b][1]);
				ctx.stroke();
			});
		}
		diamond(ctx, 0, 0, size);
		ctx.strokeStyle = INK;
		ctx.lineWidth = 4;
		ctx.stroke();
	});
	deck = { key, canvas };
	return canvas;
}

/** Where a picture stands: its feet at the southern corner of its cells. */
function boxOf(item: Item, img: HTMLImageElement) {
	const n = spanOf(item.kind);
	const foot = iso(item.x + n, item.y + n);
	if (n === 2) {
		const w = TW * 2 * 1.04;
		const h = (img.height / img.width) * w;
		return { x: foot.x - w / 2, y: foot.y - h + 2, w, h };
	}
	const scale = { tree: 0.86, lamp: 0.7, wheel: 1.25, balloon: 1.15, arch: 1.12, sakura: 1.1, star: 0.95 }[item.kind] ?? 0.88;
	const w = TW * scale * (img.height > img.width * 1.25 ? 0.82 : 1);
	const h = (img.height / img.width) * w;
	return { x: foot.x - w / 2, y: foot.y - TH * 0.22 - h, w, h };
}

/** What is under a finger: the frontmost picture hit, else the cell. */
export function hitItem(lens: Lens, items: Item[], sx: number, sy: number, level: (id: string) => number): Item | null {
	const o = toScreen(lens, 0, 0);
	const px = (sx - o.x) / lens.zoom;
	const py = (sy - o.y) / lens.zoom;
	const cell = toCell(lens, sx, sy);
	const under = gridOf(items).get(cellKey(Math.floor(cell.x), Math.floor(cell.y)));
	if (under && buildingOf(under.kind)) return under;
	for (const item of [...items].sort((a, b) => depth(b) - depth(a))) {
		if (item.kind === 'road') continue;
		const img = pic(buildingOf(item.kind) ? buildingArt(item.kind, level(item.kind)) : `deco-${item.kind}`);
		if (!img) continue;
		const box = boxOf(item, img);
		const slim = box.w * 0.14;
		if (px > box.x + slim && px < box.x + box.w - slim && py > box.y + box.h * 0.12 && py < box.y + box.h) return item;
	}
	return under ?? null;
}
const depth = (i: Item) => i.x + i.y + (spanOf(i.kind) - 1) * 1.01;

type Light = { x: number; y: number; r: number; color: string };
function lamps(ctx: CanvasRenderingContext2D, lights: Light[], strength: number) {
	ctx.globalCompositeOperation = 'lighter';
	ctx.globalAlpha = strength;
	for (const l of lights) ctx.drawImage(glowOf(l.color), l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
	ctx.globalAlpha = 1;
	ctx.globalCompositeOperation = 'source-over';
}

export function drawBase(ctx: CanvasRenderingContext2D, lens: Lens, scene: Scene, time: number) {
	const { dpr, zoom, size } = lens;
	const tint = tints[scene.hour];
	const o = toScreen(lens, 0, 0);
	const set = () => ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, o.x * dpr, o.y * dpr);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	const sky = pic('yard');
	if (sky) {
		const k = Math.max(lens.w / sky.width, lens.h / sky.height) * 1.08;
		const drift = Math.sin(time / 24) * lens.w * 0.02;
		ctx.drawImage(sky, (lens.w - sky.width * k) / 2 + drift + lens.panX * 0.05, (lens.h - sky.height * k) / 2, sky.width * k, sky.height * k);
	} else {
		ctx.fillStyle = '#a9dcf5';
		ctx.fillRect(0, 0, lens.w, lens.h);
	}
	if (tint.dim) {
		ctx.fillStyle = tint.veil;
		ctx.fillRect(0, 0, lens.w, lens.h);
	}
	set();
	const float = Math.sin(time * 0.7) * 2;
	ctx.translate(0, float);
	const plate = deckOf(size, scene.items, tint.deck);
	ctx.drawImage(plate, -plate.width / 4, -20, plate.width / 2, plate.height / 2);

	if (scene.grid) {
		ctx.strokeStyle = 'rgba(42,20,64,0.16)';
		ctx.lineWidth = 1;
		ctx.beginPath();
		for (let i = 1; i < size; i++) {
			const [a, b, c, d] = [iso(i, 0), iso(i, size), iso(0, i), iso(size, i)];
			ctx.moveTo(a.x, a.y);
			ctx.lineTo(b.x, b.y);
			ctx.moveTo(c.x, c.y);
			ctx.lineTo(d.x, d.y);
		}
		ctx.stroke();
	}
	const mark = scene.ghost?.item ?? scene.picked;
	if (mark) {
		const p = iso(mark.x, mark.y);
		diamond(ctx, p.x, p.y, spanOf(mark.kind));
		ctx.fillStyle = scene.ghost ? (scene.ghost.ok ? 'rgba(70,211,154,0.6)' : 'rgba(255,90,80,0.6)') : 'rgba(255,200,61,0.6)';
		ctx.fill();
		ctx.strokeStyle = INK;
		ctx.lineWidth = 2;
		ctx.stroke();
	}

	type Thing = { z: number; paint: () => void };
	const things: Thing[] = [];
	const lights: Light[] = [];
	for (const item of [...scene.items, ...(scene.ghost ? [scene.ghost.item] : [])]) {
		if (item.kind === 'road' && item !== scene.ghost?.item) continue;
		const b = buildingOf(item.kind);
		const lv = b ? scene.level(item.kind) : 1;
		const img = item.kind === 'road' ? undefined : pic(b ? buildingArt(item.kind, lv) : `deco-${item.kind}`);
		if (!img) continue;
		const box = boxOf(item, img);
		const ghost = item === scene.ghost?.item;
		things.push({
			z: depth(item),
			paint: () => {
				ctx.save();
				if (ghost) ctx.globalAlpha = 0.8;
				if (item.kind === 'balloon') ctx.translate(0, Math.sin(time * 1.3 + item.x) * 3 - 3);
				ctx.drawImage(img, box.x, box.y, box.w, box.h);
				ctx.restore();
				if (b && !ghost) {
					// the level, as studs on the front corner
					for (let i = 0; i < lv; i++) {
						ctx.beginPath();
						ctx.arc(box.x + box.w / 2 - (lv - 1) * 4 + i * 8, box.y + box.h - 5, 3, 0, 7);
						ctx.fillStyle = lv >= GRAND_AT ? '#ffc83d' : '#fff';
						ctx.fill();
						ctx.lineWidth = 1.5;
						ctx.strokeStyle = INK;
						ctx.stroke();
					}
					if (scene.badge(b.id)) bubble(ctx, box.x + box.w * 0.5, box.y - 4 + Math.sin(time * 3) * 2);
				}
			}
		});
		if (b) lights.push({ x: box.x + box.w / 2, y: box.y + box.h * 0.66, r: 62, color: '#ffcf7a' });
		else {
			const light = decorOf(item.kind)?.light;
			if (light) lights.push({ x: box.x + box.w / 2, y: box.y + box.h * 0.35, r: 40, color: light });
		}
	}
	for (const w of scene.walkers) {
		const img = pic(portArt(w.who));
		if (!img) continue;
		const p = iso(w.x + 0.5, w.y + 0.5);
		const h = 46;
		const k = h / img.height;
		const moving = w.rest <= 0;
		const hop = moving ? Math.abs(Math.sin(time * 9 + w.who)) * 3 : w.hop > 0 ? Math.abs(Math.sin(w.hop * 9)) * 9 : 0;
		things.push({
			z: w.x + w.y + 0.6,
			paint: () => {
				ctx.fillStyle = 'rgba(42,20,64,0.28)';
				ctx.beginPath();
				ctx.ellipse(p.x, p.y + 1, 11, 5, 0, 0, 7);
				ctx.fill();
				ctx.save();
				ctx.translate(p.x, p.y - hop);
				ctx.scale(w.left ? -1 : 1, 1);
				ctx.rotate(moving ? Math.sin(time * 9 + w.who) * 0.06 : 0);
				ctx.drawImage(img, (-img.width * k) / 2, -h, img.width * k, h);
				ctx.restore();
			}
		});
	}
	// dusk falls on the deck, not on what stands there: a veil over the crew made them look see-through
	if (tint.dim > 0) {
		ctx.globalAlpha = tint.dim * 0.42;
		diamond(ctx, 0, 0, size, 2);
		ctx.fillStyle = '#24125c';
		ctx.fill();
		ctx.globalAlpha = 1;
		lamps(ctx, lights, 0.6 * tint.dim);
	}
	things.sort((a, b) => a.z - b.z).forEach((t) => t.paint());
	if (tint.dim > 0) lamps(ctx, lights, 0.16 * tint.dim);

	const dock = scene.items.find((i) => i.kind === 'dock');
	if (dock) {
		const pad = iso(dock.x + 1, dock.y + 1);
		for (const f of scene.flights) {
			const img = pic(`ship-${f.who}`);
			if (!img) continue;
			const t = f.t * f.t;
			const x = pad.x + t * 560 + f.who * 8;
			const y = pad.y - 26 - t * 420 - Math.sin(f.t * 3.1) * 30;
			const s = 40 * (1 - f.t * 0.45);
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(f.home ? -2.2 + (1 - f.t) * 2.2 : 0.15 + f.t * 0.75);
			ctx.beginPath();
			ctx.moveTo(-6, s * 0.5);
			ctx.lineTo(0, s * (0.9 + Math.random() * 0.4));
			ctx.lineTo(6, s * 0.5);
			ctx.fillStyle = '#ffb347';
			ctx.fill();
			ctx.drawImage(img, -s / 2, (-s * img.height) / img.width / 2, s, (s * img.height) / img.width);
			ctx.restore();
		}
	}
	ctx.setTransform(1, 0, 0, 1, 0, 0);
}

const glows = new Map<string, HTMLCanvasElement>();
function glowOf(color: string): HTMLCanvasElement {
	let g = glows.get(color);
	if (!g) {
		g = canvasOf(96, 96, (ctx) => {
			const fade = ctx.createRadialGradient(48, 48, 2, 48, 48, 48);
			fade.addColorStop(0, color);
			fade.addColorStop(1, 'rgba(0,0,0,0)');
			ctx.fillStyle = fade;
			ctx.fillRect(0, 0, 96, 96);
		});
		glows.set(color, g);
	}
	return g;
}

function bubble(ctx: CanvasRenderingContext2D, x: number, y: number) {
	ctx.beginPath();
	ctx.arc(x, y, 11, 0, 7);
	ctx.fillStyle = '#fffdf8';
	ctx.fill();
	ctx.lineWidth = 2.5;
	ctx.strokeStyle = INK;
	ctx.stroke();
	ctx.fillStyle = '#ff7d5c';
	ctx.beginPath();
	ctx.arc(x, y + 4.5, 1.9, 0, 7);
	ctx.fill();
	ctx.fillRect(x - 1.7, y - 6.5, 3.4, 8);
}

export const nowHour = () => hourOf();
