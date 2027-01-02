/** Paints 星港建设: a deck of tiles in the sky, seen from the south-east corner, 数字城区 beside it, and
 * the people who use what stands there. */
import { type Act, acts, type Fx, type Stance } from './acts';
import { artUrl, canvasOf, INK, loadArt } from './art';
import { buildingOf, decorOf, GRAND_AT, gridOf, type Item, spanOf, streetsOf } from './base-data';
import type { LotNow } from './city-data';
import { hourOf, type Hour } from './fishing-data';
import { centreOf, type Folk, type Spot, spotKey, type Walker } from './folk';
import { cellKey, CITY_SIZE, CITY_X, cityTile, type Ground, isWay, LOT_AT, type LotId, lotAt, originOf } from './ground';
import { heroArt, heroAt, portArt } from './heroes';

export const TW = 64;
export const TH = 32;

export interface Lens {
	w: number;
	h: number;
	dpr: number;
	zoom: number;
	/** the point of the world in the middle of the canvas */
	cx: number;
	cy: number;
}
export const iso = (x: number, y: number) => ({ x: ((x - y) * TW) / 2, y: ((x + y) * TH) / 2 });
export function toScreen(lens: Lens, x: number, y: number) {
	const p = iso(x, y);
	return { x: lens.w / 2 + (p.x - lens.cx) * lens.zoom, y: lens.h / 2 + (p.y - lens.cy) * lens.zoom };
}
export function toCell(lens: Lens, sx: number, sy: number) {
	const px = (sx - lens.w / 2) / lens.zoom + lens.cx;
	const py = (sy - lens.h / 2) / lens.zoom + lens.cy;
	return { x: px / TW + py / TH, y: py / TH - px / TW };
}

export type Area = 'deck' | 'city' | 'all';
/** What an area takes up, with what stands on it, in points of the world. */
export function boundsOf(g: Ground, area: Area) {
	let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
	const take = (x: number, y: number, n: number) => {
		x0 = Math.min(x0, iso(x, y + n).x);
		x1 = Math.max(x1, iso(x + n, y).x);
		y0 = Math.min(y0, iso(x, y).y);
		y1 = Math.max(y1, iso(x + n, y + n).y);
	};
	if (area !== 'city') take(0, 0, g.size);
	if (area !== 'deck') for (const block of g.land) {
		const o = originOf(block);
		take(o.x - 1, o.y - 1, 5);
	}
	return { x0: x0 - 20, x1: x1 + 20, y0: y0 - 92, y1: y1 + 38 };
}
export function aim(g: Ground, area: Area, w: number, h: number) {
	const b = boundsOf(g, area);
	return { zoom: Math.min(w / (b.x1 - b.x0), h / (b.y1 - b.y0), 1.7), cx: (b.x0 + b.x1) / 2, cy: (b.y0 + b.y1) / 2 };
}

export interface Flight {
	who: number;
	/** 0 at the dock … 1 out of sight */
	t: number;
	home: boolean;
}
/** what is chosen in 设置 */
export interface Look {
	people: number;
	things: number;
	deck: DeckTint;
	talk: boolean;
}
export type DeckTint = 'cream' | 'pink' | 'mint' | 'star';
export const deckTints: Record<DeckTint, { name: string; tile: string; grass: [string, string] }> = {
	cream: { name: '奶油', tile: '#fff8ea', grass: ['#93d86b', '#86cd60'] },
	pink: { name: '樱粉', tile: '#ffe9f1', grass: ['#b5dd8a', '#a6d37c'] },
	mint: { name: '薄荷', tile: '#e6fbf1', grass: ['#7fdcb4', '#70d0a7'] },
	star: { name: '星夜', tile: '#dcd6ff', grass: ['#8fb9f2', '#80abe8'] }
};
export interface Scene {
	items: Item[];
	ground: Ground;
	level: (id: string) => number;
	folk: Folk;
	/** static/port name of the pet that runs along */
	pet: string;
	flights: Flight[];
	/** the ship each flies, by pilot */
	ship: (who: number) => string;
	hour: Hour;
	/** build mode: the grid shows */
	grid: boolean;
	/** blocks that can be had, with what the next one costs */
	offers: { blocks: string[]; price: number; can: boolean } | null;
	picked: Item | null;
	lot: LotId | null;
	/** whom one is looking at */
	chosen: number;
	ghost: { item: Item; ok: boolean } | null;
	/** a badge over a building */
	badge: (id: string) => boolean;
	lots: LotNow[];
	look: Look;
	still: boolean;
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

const tints: Record<Hour, { veil: string; dim: number }> = {
	dawn: { veil: 'rgba(255,190,150,0.22)', dim: 0.1 },
	day: { veil: 'rgba(255,255,255,0)', dim: 0 },
	dusk: { veil: 'rgba(240,120,120,0.3)', dim: 0.35 },
	night: { veil: 'rgba(38,22,100,0.52)', dim: 1 }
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
	const roads = items.filter((i) => i.kind === 'road' && i.x < size && i.y < size);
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

/** The island of the city and the bridge to it, painted once for the land there is. */
let island: { key: string; canvas: HTMLCanvasElement; x: number; y: number; w: number; h: number; top: Path2D } | null = null;
function islandOf(g: Ground, tint: DeckTint, items: readonly Item[]) {
	const laid = streetsOf(items);
	const way = (x: number, y: number) => isWay(g, x, y) || laid.has(cellKey(x, y));
	const key = `${tint}.${g.bridge.from}.${g.bridge.to}.${[...g.land].sort().join()}.${[...laid].join()}`;
	if (island?.key === key) return island;
	const tiles: Array<[number, number]> = [];
	for (let y = 0; y < CITY_SIZE; y++) for (let x = CITY_X; x < CITY_X + CITY_SIZE; x++) if (cityTile(g.land, x, y)) tiles.push([x, y]);
	const over = (cells: Array<[number, number]>, grow: number, dy = 0) => {
		const path = new Path2D();
		for (const [x, y] of cells) {
			const p = iso(x, y);
			path.moveTo(p.x, p.y - grow / 2 + dy);
			path.lineTo(p.x + TW / 2 + grow, p.y + TH / 2 + dy);
			path.lineTo(p.x, p.y + TH + grow / 2 + dy);
			path.lineTo(p.x - TW / 2 - grow, p.y + TH / 2 + dy);
			path.closePath();
		}
		return path;
	};
	const planks: Array<[number, number]> = Array.from({ length: Math.max(0, g.bridge.to - g.bridge.from) }, (_, i) => [g.bridge.from + i, g.bridge.y]);
	const b = boundsOf(g, 'city');
	const start = iso(g.bridge.from, g.bridge.y);
	const x0 = Math.min(b.x0, start.x - TW) - 20;
	const y0 = Math.min(b.y0, start.y) - 20;
	const w = b.x1 + 20 - x0;
	const h = b.y1 + 40 - y0;
	const k = 1.5;
	const [grassA, grassB] = deckTints[tint].grass;
	const canvas = canvasOf(w * k, h * k, (ctx) => {
		ctx.scale(k, k);
		ctx.translate(-x0, -y0);
		ctx.lineJoin = 'round';
		const paint = (path: Path2D, fill: string, line = 0) => {
			if (line) {
				ctx.strokeStyle = INK;
				ctx.lineWidth = line;
				ctx.stroke(path);
			}
			ctx.fillStyle = fill;
			ctx.fill(path);
		};
		// the bridge first: its ends run in under the lawn and the deck
		paint(over(planks, 2, 9), '#a5683e', 4);
		paint(over(planks, 2), '#e3b077', 4);
		ctx.strokeStyle = 'rgba(122,72,38,0.55)';
		ctx.lineWidth = 2;
		ctx.beginPath();
		for (const [x, y] of planks)
			for (const t of [0, 0.25, 0.5, 0.75]) {
				const [from, to] = [iso(x + t, y), iso(x + t, y + 1)];
				ctx.moveTo(from.x, from.y);
				ctx.lineTo(to.x, to.y);
			}
		ctx.stroke();
		for (let d = SIDE_H; d >= 1; d -= 2) paint(over(tiles, 3, d), d > SIDE_H - 8 ? '#a585dd' : '#c7a7ee', d === SIDE_H ? 5 : 0);
		paint(over(tiles, 3), grassA, 5);
		for (const [x, y] of tiles) {
			const road = way(x, y);
			paint(over([[x, y]], road ? 0.8 : 0.5), road ? ((x + y) % 2 ? '#f7e6c6' : '#f1dcb6') : (x + y) % 2 ? grassA : grassB);
			if (road) continue;
			const p = iso(x, y);
			const seed = (x * 131 + y * 17) % 29;
			if (seed % 3) continue;
			ctx.fillStyle = seed % 2 ? '#fff7d6' : '#ffc6dc';
			ctx.beginPath();
			ctx.arc(p.x + (seed % 7) * 4 - 12, p.y + 12 + (seed % 5) * 2, 2.1, 0, 7);
			ctx.fill();
		}
		ctx.strokeStyle = 'rgba(148,98,58,0.5)';
		ctx.lineWidth = 2;
		ctx.beginPath();
		for (const [x, y] of tiles) {
			if (!way(x, y)) continue;
			for (const [dx, dy, ax, ay, bx, by] of [[1, 0, 1, 0, 1, 1], [0, 1, 1, 1, 0, 1], [-1, 0, 0, 1, 0, 0], [0, -1, 0, 0, 1, 0]]) {
				if (!cityTile(g.land, x + dx, y + dy) || way(x + dx, y + dy)) continue;
				const [from, to] = [iso(x + ax, y + ay), iso(x + bx, y + by)];
				ctx.moveTo(from.x, from.y);
				ctx.lineTo(to.x, to.y);
			}
		}
		ctx.stroke();
	});
	island = { key, canvas, x: x0, y: y0, w, h, top: over(tiles, 3) };
	return island;
}

/** how wide each is drawn, in cells; the rest a little under one */
const WIDTHS: Record<string, number> = {
	tree: 0.9, lamp: 0.7, wheel: 1.72, balloon: 1.4, arch: 1.3, sakura: 1.15, star: 0.95, swing: 1.4, pond: 1.24, snack: 1.16, bench: 1.14, tent: 1.3, arcade: 0.98, piano: 1.2, rocketride: 1.2, tower: 1.34,
	gate: 1.4, ferris: 1.6, dragon: 1.3, carousel: 1.56, windmill: 1.4, lighthouse: 1.22, mushroom: 1.14, books: 1.02, icecream: 1.04, palm: 1.1, patch: 1.1, cabin: 1.2, cottage: 1.26, villa: 1.36, clock: 1.44, castle: 1.56, sky: 1.64
};
interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}
/** Where a picture stands: its feet at the southern corner of its cells. */
function boxOf(item: Item, img: HTMLImageElement, things: number): Box {
	const n = spanOf(item.kind);
	const foot = iso(item.x + n, item.y + n);
	if (n === 2) {
		const w = TW * 2 * 1.04;
		const h = (img.height / img.width) * w;
		return { x: foot.x - w / 2, y: foot.y - h + 2, w, h };
	}
	const w = TW * (WIDTHS[item.kind] ?? 0.88) * things * (img.height > img.width * 1.25 && !WIDTHS[item.kind] ? 0.82 : 1);
	const h = (img.height / img.width) * w;
	return { x: foot.x - w / 2, y: foot.y - TH * 0.22 - h, w, h };
}
const LOT_W = 196;
function lotBox(row: LotNow, img: HTMLImageElement | undefined): Box {
	const o = originOf(row.lot.block);
	const foot = iso(o.x + 3, o.y + 3);
	const h = img ? (img.height / img.width) * LOT_W : 150;
	return { x: foot.x - LOT_W / 2, y: foot.y - h + 7, w: LOT_W, h };
}

export type Hit = { item?: Item; lot?: LotId };
/** What is under a finger: the frontmost picture hit, else the cell. */
export function hitThing(lens: Lens, scene: Pick<Scene, 'items' | 'ground' | 'lots' | 'level' | 'look'>, sx: number, sy: number): Hit {
	const o = toScreen(lens, 0, 0);
	const px = (sx - o.x) / lens.zoom;
	const py = (sy - o.y) / lens.zoom;
	const cell = toCell(lens, sx, sy);
	const [x, y] = [Math.floor(cell.x), Math.floor(cell.y)];
	const under = gridOf(scene.items).get(cellKey(x, y));
	if (under && buildingOf(under.kind)) return { item: under };
	const lot = lotAt(scene.ground, x, y);
	if (lot && !under) return { lot };
	for (const item of [...scene.items].sort((a, b) => depth(b) - depth(a))) {
		if (item.kind === 'road') continue;
		const img = pic(buildingOf(item.kind) ? buildingArt(item.kind, scene.level(item.kind)) : `deco-${item.kind}`);
		if (!img) continue;
		const box = boxOf(item, img, scene.look.things);
		const slim = box.w * 0.14;
		if (px > box.x + slim && px < box.x + box.w - slim && py > box.y + box.h * 0.12 && py < box.y + box.h) return { item };
	}
	if (under) return { item: under };
	for (const row of [...scene.lots].reverse()) {
		const box = lotBox(row, pic(`city-${row.lot.id}-${row.tier}`));
		if (px > box.x + 38 && px < box.x + box.w - 38 && py > box.y + 10 && py < box.y + box.h - 40) return { lot: row.lot.id };
	}
	return {};
}
const depth = (i: Item) => i.x + i.y + (spanOf(i.kind) - 1) * 1.01;

// ---- people ----
const TALL = 46;
/** drawn facing left in their sheet */
const MIRRORED = new Set(['image.crouch', 'image.hands']);
function person(ctx: CanvasRenderingContext2D, who: number, stance: Stance, x: number, y: number, k: number, left: boolean, time: number) {
	if (stance === 'in') return;
	const hero = heroAt(who).id;
	const drawn = stance === 'sit' || stance === 'crouch' || stance === 'hands' || stance === 'sleep';
	const img = pic(drawn ? `pose-${hero}-${stance}` : stance === 'cheer' ? heroArt(hero, 2) : stance === 'strike' ? heroArt(hero, 1) : portArt(who)) ?? pic(portArt(who));
	if (!img) return;
	const unit = drawn && img.height !== img.width ? (TALL / 300) * k : (TALL * k) / img.height;
	const [w, h] = [img.width * unit, img.height * unit];
	const beat = time * 3 + who;
	const up = stance === 'cheer' ? Math.abs(Math.sin(beat * 1.6)) * 5 * k : stance === 'hands' ? Math.abs(Math.sin(beat)) * 1.2 : 0;
	ctx.save();
	ctx.translate(x, y - up);
	if (left !== MIRRORED.has(`${hero}.${stance}`)) ctx.scale(-1, 1);
	if (stance === 'strike') ctx.translate(Math.max(0, Math.sin(beat * 2)) * 4, 0);
	if (stance === 'sit') ctx.rotate(Math.sin(beat * 0.7) * 0.03);
	if (stance === 'crouch') ctx.rotate(Math.sin(beat) * 0.025);
	if (stance === 'sleep') ctx.scale(1, 1 + Math.sin(beat * 0.5) * 0.025);
	ctx.drawImage(img, -w / 2, -h, w, h);
	ctx.restore();
}
function shade(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
	ctx.fillStyle = 'rgba(42,20,64,0.28)';
	ctx.beginPath();
	ctx.ellipse(x, y + 1, r, r * 0.45, 0, 0, 7);
	ctx.fill();
}
/** how far one has got on (and, towards the end, off again): 0 on the ground … 1 in the seat */
const seated = (w: Walker) => Math.min(1, w.use!.t / 0.4, Math.max(0, w.use!.secs - w.use!.t) / 0.4);

// ---- what flies about while something is used ----
const FX: Record<Fx, { shape: 'dot' | 'star' | 'heart' | 'note' | 'petal' | 'z' | 'card' | 'ring' | 'fish'; colors: string[]; n: number; r: number; rise: number; wide: number; fall?: boolean }> = {
	notes: { shape: 'note', colors: ['#7a4be0', '#ff7d5c', '#1fa7b8'], n: 4, r: 5, rise: 46, wide: 26 },
	petals: { shape: 'petal', colors: ['#ffb3d1', '#ff9ac0', '#ffd6e6'], n: 7, r: 3.4, rise: 42, wide: 36, fall: true },
	drops: { shape: 'dot', colors: ['#8fe0ff', '#c9f2ff'], n: 7, r: 2.4, rise: 26, wide: 22 },
	steam: { shape: 'dot', colors: ['rgba(255,255,255,0.8)'], n: 4, r: 5, rise: 36, wide: 12 },
	stars: { shape: 'star', colors: ['#ffd25e', '#fff1a8', '#bfe4ff'], n: 5, r: 5, rise: 34, wide: 32 },
	sparks: { shape: 'dot', colors: ['#ffb347', '#ffe27a', '#ff7d5c'], n: 8, r: 2, rise: 30, wide: 26 },
	hearts: { shape: 'heart', colors: ['#ff7d9c', '#ffb3c7'], n: 3, r: 5, rise: 38, wide: 18 },
	bubbles: { shape: 'ring', colors: ['#7fe7ff', '#c79bff', '#8ff0c0'], n: 5, r: 4.5, rise: 38, wide: 22 },
	zzz: { shape: 'z', colors: ['#7a6bd0'], n: 3, r: 6, rise: 36, wide: 14 },
	cards: { shape: 'card', colors: ['#fff', '#ffd25e', '#ff9ac0'], n: 4, r: 5, rise: 34, wide: 30 },
	confetti: { shape: 'petal', colors: ['#ff7d5c', '#ffd25e', '#46d39a', '#4aa8ff', '#c79bff'], n: 12, r: 3, rise: 54, wide: 46, fall: true },
	crumbs: { shape: 'dot', colors: ['#c98f4e', '#e9c48a'], n: 5, r: 2.2, rise: 16, wide: 20 },
	snow: { shape: 'dot', colors: ['#fff', '#dff3ff'], n: 7, r: 2.4, rise: 34, wide: 34, fall: true },
	waves: { shape: 'ring', colors: ['#4aa8ff', '#8fd0ff'], n: 3, r: 11, rise: 20, wide: 4 },
	fish: { shape: 'fish', colors: ['#ff8a4a', '#fff', '#ffb347'], n: 3, r: 5, rise: 18, wide: 26 },
	bees: { shape: 'dot', colors: ['#ffc83d', '#2a1440'], n: 5, r: 2.4, rise: 12, wide: 30 },
	light: { shape: 'star', colors: ['#fff6c9', '#ffe28a'], n: 4, r: 4, rise: 18, wide: 26 }
};
function star(ctx: CanvasRenderingContext2D, r: number) {
	ctx.beginPath();
	for (let i = 0; i < 8; i++) {
		const a = (i * Math.PI) / 4;
		const d = i % 2 ? r * 0.38 : r;
		ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
	}
	ctx.closePath();
	ctx.fill();
}
function flurry(ctx: CanvasRenderingContext2D, fx: Fx, x: number, y: number, time: number) {
	const f = FX[fx];
	for (let i = 0; i < f.n; i++) {
		const t = (time * 0.55 + i / f.n + (i % 3) * 0.07) % 1;
		const side = Math.sin(i * 2.4 + Math.floor(time * 0.55 + i / f.n) * 1.7);
		const px = x + side * f.wide + Math.sin(t * 5 + i) * 4;
		const jump = f.shape === 'fish' ? Math.sin(t * Math.PI) * f.rise : f.fall ? f.rise * (1 - t) : f.rise * t;
		ctx.save();
		ctx.translate(px, y - jump);
		ctx.globalAlpha = Math.min(1, t * 6, (1 - t) * 2.4);
		ctx.fillStyle = ctx.strokeStyle = f.colors[i % f.colors.length];
		if (f.shape === 'dot') {
			ctx.beginPath();
			ctx.arc(0, 0, f.r, 0, 7);
			ctx.fill();
		} else if (f.shape === 'star') star(ctx, f.r * (0.7 + 0.3 * Math.sin(time * 6 + i)));
		else if (f.shape === 'ring') {
			ctx.lineWidth = 1.8;
			ctx.beginPath();
			ctx.arc(0, 0, f.r * (fx === 'waves' ? 0.4 + t : 0.8), 0, 7);
			ctx.stroke();
		} else if (f.shape === 'petal') {
			ctx.rotate(time * 2 + i);
			ctx.beginPath();
			ctx.ellipse(0, 0, f.r, f.r * 0.55, 0, 0, 7);
			ctx.fill();
		} else if (f.shape === 'heart') {
			ctx.beginPath();
			ctx.moveTo(0, f.r * 0.9);
			ctx.bezierCurveTo(-f.r * 1.5, -f.r * 0.2, -f.r * 0.6, -f.r * 1.2, 0, -f.r * 0.35);
			ctx.bezierCurveTo(f.r * 0.6, -f.r * 1.2, f.r * 1.5, -f.r * 0.2, 0, f.r * 0.9);
			ctx.fill();
		} else if (f.shape === 'note') {
			ctx.beginPath();
			ctx.ellipse(0, 0, 3, 2.3, -0.4, 0, 7);
			ctx.fill();
			ctx.lineWidth = 1.6;
			ctx.beginPath();
			ctx.moveTo(2.6, -0.6);
			ctx.lineTo(2.6, -10);
			ctx.lineTo(6.4, -8);
			ctx.stroke();
		} else if (f.shape === 'z') {
			ctx.lineWidth = 2;
			const r = f.r * (0.5 + t * 0.6);
			ctx.beginPath();
			ctx.moveTo(-r / 2, -r / 2);
			ctx.lineTo(r / 2, -r / 2);
			ctx.lineTo(-r / 2, r / 2);
			ctx.lineTo(r / 2, r / 2);
			ctx.stroke();
		} else if (f.shape === 'card') {
			ctx.rotate(Math.sin(time * 3 + i) * 0.6);
			ctx.fillRect(-3.4, -4.8, 6.8, 9.6);
			ctx.lineWidth = 1;
			ctx.strokeStyle = INK;
			ctx.strokeRect(-3.4, -4.8, 6.8, 9.6);
		} else {
			ctx.rotate((t - 0.5) * 2.2);
			ctx.beginPath();
			ctx.ellipse(0, 0, f.r, f.r * 0.5, 0, 0, 7);
			ctx.moveTo(-f.r * 0.8, 0);
			ctx.lineTo(-f.r * 1.7, -f.r * 0.5);
			ctx.lineTo(-f.r * 1.7, f.r * 0.5);
			ctx.fill();
		}
		ctx.restore();
	}
}

/** One thing with those who sit on it. What has parts moves them; what was drawn in one piece rocks,
 * rises or is danced round. */
function thing(ctx: CanvasRenderingContext2D, kind: string, img: HTMLImageElement, box: Box, riders: Walker[], act: Act | undefined, time: number, still: boolean) {
	const busy = riders.length > 0;
	const t = still ? 0 : time;
	const { x, y, w, h } = box;
	const mid = x + w / 2;
	const sitter = (r: Walker, px: number, py: number, k: number, left = false) => person(ctx, r.who, act!.seats[r.use!.seat].stance ?? act!.stance, px, py, k, left, t);
	const whole = () => ctx.drawImage(img, x, y, w, h);
	const seats = (back: boolean, lift = 0) => {
		for (const r of riders) {
			const s = act!.seats[r.use!.seat];
			if (!s.at || !!s.back !== back) continue;
			sitter(r, x + s.at[0] * w, y + s.at[1] * h - lift + (1 - seated(r)) * 8, s.k ?? 1, s.left);
		}
	};
	if (act?.move === 'wheel') {
		const [stand, rim, cabin] = [pic('part-wheel-stand'), pic('part-wheel-rim'), pic('part-wheel-cabin')];
		if (stand && rim && cabin) {
			const d = w * 0.9;
			const cy = y + h * 0.46;
			const a = t * (busy ? 0.42 : 0.1);
			const sw = w * 0.82;
			const sh = (stand.height / stand.width) * sw;
			ctx.drawImage(stand, mid - sw / 2, y + h - sh, sw, sh);
			ctx.save();
			ctx.translate(mid, cy);
			ctx.rotate(a);
			ctx.drawImage(rim, -d / 2, -d / 2, d, d);
			ctx.restore();
			const c = d * 0.25;
			const ch = (cabin.height / cabin.width) * c;
			for (let i = 0; i < 8; i++) {
				const at = a + (i * Math.PI) / 4;
				const px = mid + Math.cos(at) * d * 0.44;
				const py = cy + Math.sin(at) * d * 0.44;
				ctx.drawImage(cabin, px - c / 2, py - ch * 0.4, c, ch);
				const r = i % 2 ? undefined : riders.find((one) => one.use!.seat === i / 2);
				if (!r) continue;
				sitter(r, px, py + ch * 0.56, 0.42);
				// in it up to the waist
				ctx.drawImage(cabin, 0, cabin.height * 0.56, cabin.width, cabin.height * 0.44, px - c / 2, py - ch * 0.4 + ch * 0.56, c, ch * 0.44);
			}
			return;
		}
	}
	if (act?.move === 'swing') {
		const [frame, seat] = [pic('part-swing-frame'), pic('part-swing-seat')];
		if (frame && seat) {
			const s = Math.sin(t * (busy ? 2.3 : 0.8)) * (busy ? 1 : 0.18);
			const sw = w * 0.56 * (1 + s * 0.1);
			const sh = (seat.height / seat.width) * sw;
			const top = y + h * 0.12;
			const bench = () => {
				ctx.save();
				ctx.translate(mid, top);
				ctx.rotate(s * 0.05);
				ctx.drawImage(seat, -sw / 2, 0, sw, sh);
				ctx.restore();
				for (const r of riders) sitter(r, mid + (act.seats[r.use!.seat].at![0] - 0.5) * w * (1 + s * 0.1), top + sh * 1.1 + (1 - seated(r)) * 8, act.seats[r.use!.seat].k! * (1 + s * 0.1), act.seats[r.use!.seat].left);
			};
			if (s < 0) bench();
			ctx.drawImage(frame, x, y, w, h);
			if (s >= 0) bench();
			return;
		}
	}
	if (act?.move === 'sails') {
		const [tower, sails] = [pic('part-windmill-tower'), pic('part-windmill-sails')];
		if (tower && sails) {
			const tw = w * 0.92;
			const th = (tower.height / tower.width) * tw;
			ctx.drawImage(tower, mid - tw / 2, y + h - th, tw, th);
			ctx.save();
			ctx.translate(mid, y + h - th * 0.66);
			ctx.rotate(t * 0.9);
			ctx.drawImage(sails, -w * 0.46, -w * 0.46, w * 0.92, w * 0.92);
			ctx.restore();
			return;
		}
	}
	if (act?.move === 'round') {
		const at = (r: Walker) => t * 0.8 + (r.use!.seat * Math.PI) / 2;
		const ride = (r: Walker) => {
			const a = at(r);
			sitter(r, mid + Math.cos(a) * w * 0.33, y + h * (0.86 + Math.sin(a) * 0.05) - Math.abs(Math.sin(t * 2.4 + r.use!.seat)) * 4, 0.56 + Math.sin(a) * 0.05, Math.sin(a) < 0);
		};
		for (const r of riders) if (Math.sin(at(r)) < 0) ride(r);
		whole();
		for (const r of riders) if (Math.sin(at(r)) >= 0) ride(r);
		return;
	}
	ctx.save();
	let lift = 0;
	if (act?.move === 'lift') {
		const use = riders[0]?.use;
		// up, a while in the wind, and down before one gets off
		const high = use ? Math.min(1, Math.max(0, use.t - 0.5) / 3, Math.max(0, use.secs - use.t - 0.5) / 3) : 0;
		lift = high * high * (3 - 2 * high) * 58 + Math.sin(t * 1.3 + x) * 3;
		ctx.translate(Math.sin(t * 0.6) * high * 8, 0);
	} else if (act?.move === 'rock' && busy) {
		ctx.translate(mid, y + h);
		ctx.rotate(Math.sin(t * 4) * 0.09);
		ctx.translate(-mid, -y - h);
	} else if (act?.move === 'hop' && busy) {
		ctx.translate(mid, y + h);
		ctx.scale(1 - Math.sin(t * 6) * 0.03, 1 + Math.sin(t * 6) * 0.04);
		ctx.translate(-mid, -y - h);
	}
	seats(true, lift);
	ctx.drawImage(img, x, y - lift, w, h);
	seats(false, lift);
	ctx.restore();
}

type Light = { x: number; y: number; r: number; color: string };
function lamps(ctx: CanvasRenderingContext2D, lights: Light[], strength: number) {
	ctx.globalCompositeOperation = 'lighter';
	ctx.globalAlpha = strength;
	for (const l of lights) ctx.drawImage(glowOf(l.color), l.x - l.r, l.y - l.r, l.r * 2, l.r * 2);
	ctx.globalAlpha = 1;
	ctx.globalCompositeOperation = 'source-over';
}
function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill = '#fff8e6', size = 12) {
	ctx.font = `800 ${size}px system-ui, 'PingFang SC', 'Microsoft YaHei', sans-serif`;
	const w = ctx.measureText(text).width + size * 1.1;
	const h = size * 1.6;
	ctx.beginPath();
	ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
	ctx.fillStyle = fill;
	ctx.fill();
	ctx.lineWidth = 2.2;
	ctx.strokeStyle = INK;
	ctx.stroke();
	ctx.fillStyle = INK;
	ctx.textAlign = 'center';
	ctx.textBaseline = 'middle';
	ctx.fillText(text, x, y + 0.5);
}

export function drawBase(ctx: CanvasRenderingContext2D, lens: Lens, scene: Scene, time: number) {
	const { dpr, zoom } = lens;
	const { ground, folk, look } = scene;
	const size = ground.size;
	const tint = tints[scene.hour];
	const o = toScreen(lens, 0, 0);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	const sky = pic('yard');
	if (sky) {
		const k = Math.max(lens.w / sky.width, lens.h / sky.height) * 1.08;
		const drift = Math.sin(time / 24) * lens.w * 0.02 - Math.max(-1, Math.min(1, lens.cx / 1400)) * lens.w * 0.02;
		ctx.drawImage(sky, (lens.w - sky.width * k) / 2 + drift, (lens.h - sky.height * k) / 2, sky.width * k, sky.height * k);
	} else {
		ctx.fillStyle = '#a9dcf5';
		ctx.fillRect(0, 0, lens.w, lens.h);
	}
	if (tint.dim) {
		ctx.fillStyle = tint.veil;
		ctx.fillRect(0, 0, lens.w, lens.h);
	}
	ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, o.x * dpr, o.y * dpr);
	ctx.translate(0, scene.still ? 0 : Math.sin(time * 0.7) * 2);
	/** in view, give or take what sticks out */
	const [vx0, vx1, vy0, vy1] = [(-o.x) / zoom - 110, (lens.w - o.x) / zoom + 110, (-o.y) / zoom - 30, (lens.h - o.y) / zoom + 210];
	const seen = (x: number, y: number) => x > vx0 && x < vx1 && y > vy0 && y < vy1;

	const land = islandOf(ground, look.deck, scene.items);
	ctx.drawImage(land.canvas, land.x, land.y, land.w, land.h);
	const plate = deckOf(size, scene.items, deckTints[look.deck].tile);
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
	for (const block of scene.offers?.blocks ?? []) {
		const at = originOf(block);
		const p = iso(at.x, at.y);
		diamond(ctx, p.x, p.y, 3);
		ctx.fillStyle = 'rgba(255,255,255,0.3)';
		ctx.fill();
		ctx.setLineDash([9, 8]);
		ctx.lineWidth = 3;
		ctx.strokeStyle = '#fff';
		ctx.stroke();
		ctx.setLineDash([]);
		const sign = pic('city-sign');
		const c = iso(at.x + 1.5, at.y + 1.5);
		if (sign) ctx.drawImage(sign, c.x - 24, c.y - 46, 48, (48 * sign.height) / sign.width);
		pill(ctx, `${scene.offers!.price} 星币`, c.x, c.y + 14, scene.offers!.can ? '#fff1a8' : '#ece4f2', 13);
	}
	const mark = scene.ghost?.item ?? scene.picked;
	const ring = (x: number, y: number, n: number, fill: string) => {
		const p = iso(x, y);
		diamond(ctx, p.x, p.y, n);
		ctx.fillStyle = fill;
		ctx.fill();
		ctx.strokeStyle = INK;
		ctx.lineWidth = 2;
		ctx.stroke();
	};
	if (mark) ring(mark.x, mark.y, spanOf(mark.kind), scene.ghost ? (scene.ghost.ok ? 'rgba(70,211,154,0.6)' : 'rgba(255,90,80,0.6)') : 'rgba(255,200,61,0.6)');
	if (scene.lot) {
		const block = Object.keys(LOT_AT).find((b) => LOT_AT[b] === scene.lot)!;
		const at = originOf(block);
		ring(at.x, at.y, 3, 'rgba(255,200,61,0.6)');
	}

	type Thing = { z: number; paint: () => void };
	const things: Thing[] = [];
	const lights: Light[] = [];
	const after: Array<() => void> = [];
	const names: Array<() => void> = [];
	/** who is in, on or at each spot */
	const users = new Map<string, Walker[]>();
	for (const w of folk.walkers) if (w.use?.on) users.set(w.use.spot.key, [...(users.get(w.use.spot.key) ?? []), w]);
	const bustle = (key: string, kind: string, box: Box) => {
		const act = acts[kind];
		if (!act?.fx || !users.has(key)) return;
		after.push(() => flurry(ctx, act.fx!, box.x + box.w / 2, box.y + box.h * 0.42, time));
	};

	for (const item of [...scene.items, ...(scene.ghost ? [scene.ghost.item] : [])]) {
		const ghost = item === scene.ghost?.item;
		if (item.kind === 'road' && !ghost) continue;
		const b = buildingOf(item.kind);
		const lv = b ? scene.level(item.kind) : 1;
		const img = item.kind === 'road' ? undefined : pic(b ? buildingArt(item.kind, lv) : `deco-${item.kind}`);
		if (!img) continue;
		const box = boxOf(item, img, look.things);
		if (!seen(box.x + box.w / 2, box.y + box.h)) continue;
		const key = spotKey(item);
		const act = acts[item.kind];
		const riders = ghost ? [] : (users.get(key) ?? []).filter((w) => act?.seats[w.use!.seat].at || act?.move === 'wheel' || act?.move === 'round');
		things.push({
			z: depth(item),
			paint: () => {
				ctx.save();
				if (ghost) ctx.globalAlpha = 0.8;
				if (item.flip) {
					const mid = box.x + box.w / 2;
					ctx.translate(mid, 0);
					ctx.scale(-1, 1);
					ctx.translate(-mid, 0);
				}
				thing(ctx, item.kind, img, box, riders, act, time, scene.still);
				ctx.restore();
				if (b && !ghost) {
					// the level: studs on the front corner while they can be counted
					if (lv > 8) pill(ctx, `${lv}`, box.x + box.w / 2, box.y + box.h - 7, '#ffc83d', 10);
					else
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
		if (!ghost) bustle(key, item.kind, box);
		const light = b ? '#ffcf7a' : decorOf(item.kind)?.light;
		if (light) lights.push({ x: box.x + box.w / 2, y: box.y + box.h * (b ? 0.66 : 0.35), r: b ? 62 : acts[item.kind]?.move === 'pulse' && users.has(key) ? 62 : 40, color: light });
	}
	for (const row of scene.lots) {
		const at = originOf(row.lot.block);
		const img = pic(`city-${row.lot.id}-${row.tier}`);
		const box = lotBox(row, img);
		if (!seen(box.x + box.w / 2, box.y + box.h)) continue;
		things.push({ z: at.x + at.y + 2.02, paint: () => img && ctx.drawImage(img, box.x, box.y, box.w, box.h) });
		lights.push({ x: box.x + box.w / 2, y: box.y + box.h * 0.55, r: 118, color: '#ffcf7a' });
		bustle(`city-${row.lot.id}`, `city-${row.lot.id}`, { ...box, y: box.y + 20 });
		after.push(() => {
			const mid = box.x + box.w / 2;
			const foot = box.y + box.h;
			if (row.open) {
				const site = pic('city-site');
				if (site) ctx.drawImage(site, mid - 83, foot - 83, 42, (42 * site.height) / site.width);
				pill(ctx, `${row.open}`, mid - 45, foot - 79, '#ff8fa0', 12);
			}
			if (row.fresh) {
				const gift = pic('city-gift');
				const gy = Math.max(box.y + 20, foot - 170) + Math.sin(time * 2.4 + at.x) * 4;
				if (gift) ctx.drawImage(gift, mid + 24, gy - 20, 40, (40 * gift.height) / gift.width);
				if (row.fresh > 1) pill(ctx, `×${row.fresh}`, mid + 64, gy + 16, '#ffd9e6', 11);
			}
		});
		if (zoom > 0.42) names.push(() => pill(ctx, `${row.lot.name} ${row.floor} 层`, box.x + box.w / 2, box.y + box.h - 12));
	}

	const tall = look.people;
	for (const w of folk.walkers) {
		const act = w.use ? acts[w.use.spot.kind] : undefined;
		const seat = w.use?.on ? act?.seats[w.use.seat] : undefined;
		const stance: Stance = seat ? (seat.stance ?? act!.stance) : w.talk ? 'stand' : 'stand';
		const aboard = !!seat && (!!seat.at || act!.move === 'wheel' || act!.move === 'round');
		if (aboard || stance === 'in') {
			if (stance === 'in' && seated(w) >= 1) continue;
			if (aboard) continue;
		}
		const p = iso(w.x + 0.5, w.y + 0.5);
		if (seat) {
			// half a step nearer to what is used
			const c = centreOf(w.use!.spot);
			const q = iso(c.x, c.y);
			const near = 0.2 / Math.max(1, Math.hypot(c.x - w.x - 0.5, c.y - w.y - 0.5) * 0.9);
			p.x += (q.x - p.x) * near * seated(w);
			p.y += (q.y - p.y) * near * seated(w);
		}
		if (!seen(p.x, p.y)) continue;
		const moving = w.path.length > 0;
		const hop = moving ? Math.abs(Math.sin(time * 9 + w.who)) * 3 : w.hop > 0 ? Math.abs(Math.sin(w.hop * 9)) * 9 : 0;
		things.push({
			z: w.x + w.y + 0.6,
			paint: () => {
				if (scene.chosen === w.who) {
					ctx.strokeStyle = '#ffc83d';
					ctx.lineWidth = 3;
					ctx.beginPath();
					ctx.ellipse(p.x, p.y + 1, 17 * tall, 8 * tall, 0, 0, 7);
					ctx.stroke();
				}
				shade(ctx, p.x, p.y, (stance === 'sleep' ? 17 : 11) * tall);
				ctx.save();
				ctx.translate(p.x, p.y - hop);
				if (moving) ctx.rotate(Math.sin(time * 9 + w.who) * 0.06);
				if (stance === 'in') ctx.globalAlpha = 1 - seated(w);
				person(ctx, w.who, stance === 'in' ? 'stand' : stance, 0, 0, tall, w.left, scene.still ? 0 : time);
				ctx.restore();
			}
		});
		const sign = w.mood?.sign ?? (w.talk ? '…' : '');
		if (sign && look.talk)
			after.push(() => {
				const y = p.y - TALL * tall - 9 - Math.sin(time * 4) * 1.5;
				ctx.beginPath();
				ctx.ellipse(p.x + 13, y, 11, 9.5, 0, 0, 7);
				ctx.fillStyle = '#fffdf8';
				ctx.fill();
				ctx.lineWidth = 2;
				ctx.strokeStyle = INK;
				ctx.stroke();
				ctx.fillStyle = sign === '♥' ? '#ff5d73' : INK;
				ctx.font = '800 12px system-ui, sans-serif';
				ctx.textAlign = 'center';
				ctx.textBaseline = 'middle';
				ctx.fillText(sign, p.x + 13, y + 1);
			});
	}
	const pet = scene.pet ? folk.pet : null;
	const petArt = pet ? pic(scene.pet) : undefined;
	if (pet && petArt) {
		const p = iso(pet.x + 0.5, pet.y + 0.72);
		const h = 24 * tall;
		const w = (petArt.width / petArt.height) * h;
		const hop = pet.hop > 0 ? Math.abs(Math.sin(pet.hop * 9)) * 10 : pet.moving ? Math.abs(Math.sin(time * 11)) * 4 : Math.abs(Math.sin(time * 1.6)) * 0.8;
		things.push({
			z: pet.x + pet.y + 0.8,
			paint: () => {
				shade(ctx, p.x, p.y, 8 * tall);
				ctx.save();
				ctx.translate(p.x, p.y - hop);
				if (pet.left) ctx.scale(-1, 1);
				ctx.drawImage(petArt, -w / 2, -h, w, h);
				ctx.restore();
			}
		});
	}

	// dusk falls on the ground, not on what stands there: a veil over the crew made them look see-through
	if (tint.dim > 0) {
		ctx.globalAlpha = tint.dim * 0.42;
		ctx.fillStyle = '#24125c';
		diamond(ctx, 0, 0, size, 2);
		ctx.fill();
		ctx.fill(land.top);
		ctx.globalAlpha = 1;
		lamps(ctx, lights, 0.6 * tint.dim);
	}
	things.sort((a, b) => a.z - b.z).forEach((t) => t.paint());
	if (tint.dim > 0) lamps(ctx, lights, 0.16 * tint.dim);
	for (const paint of [...after, ...names]) paint();

	const dock = scene.items.find((i) => i.kind === 'dock');
	if (dock) {
		const pad = iso(dock.x + 1, dock.y + 1);
		for (const f of scene.flights) {
			const img = pic(scene.ship(f.who)) ?? pic(`ship-${Math.min(2, f.who)}`);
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
/** Where somebody is on the canvas: for a bubble, for the view that follows. */
export function placeOf(w: Walker): { x: number; y: number } {
	return iso(w.x + 0.5, w.y + 0.5);
}
export type { Spot };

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
