/** Draws the water of 星海垂钓. The painting fills the height; the view follows the float. */
import { canvasOf, INK, loadAll, loadArt, silhouette } from './art';
import { biteWindow, HIGH, hookY, lengthOf, PIER, WIDE, type Pond, type Shade } from './fishing-engine';
import { species, type Hour } from './fishing-data';

type Picture = HTMLImageElement | HTMLCanvasElement;

export interface Camera {
	x: number;
	k: number;
}
export interface FishingArt {
	sea: HTMLImageElement | null;
	pilot: HTMLImageElement | null;
	chest: HTMLImageElement | null;
	fish: Map<string, HTMLImageElement>;
	shade: Map<string, HTMLCanvasElement>;
}

/** A shadow with a little light behind it, or it would be lost in the deep. */
const rimmed = (img: HTMLImageElement, dark: string, rim: string) => {
	const [back, front] = [silhouette(img, rim, 160), silhouette(img, dark, 160)];
	return canvasOf(back.width + 8, back.height + 8, (ctx) => {
		ctx.globalAlpha = 0.5;
		for (const [x, y] of [[2, 1], [6, 1], [4, 0], [4, 6]]) ctx.drawImage(back, x, y);
		ctx.globalAlpha = 1;
		ctx.drawImage(front, 4, 4);
	});
};

export async function loadFishing(zone: number, pilot: number): Promise<FishingArt> {
	const base = await loadAll([`sea-${zone}`, `pilot-${pilot}`, 'icon-chest'] as const);
	const art: FishingArt = {
		sea: base[`sea-${zone}`],
		pilot: base[`pilot-${pilot}`],
		chest: base['icon-chest'],
		fish: new Map(),
		shade: new Map()
	};
	const [dark, rim] = [
		['#063a63', '#7fe3f2'],
		['#1a0b4c', '#c79bff'],
		['#040f3a', '#6fb4ff'],
		['#1d0424', '#ff9a5c'],
		['#0d0a45', '#5ff0ff'],
		['#1a0630', '#ffb25c'],
		['#8a1452', '#fff0c9'],
		['#04304a', '#a5ffe9']
	][zone];
	await Promise.all(
		species
			.filter((s) => s.zone === zone)
			.map(async (s) => {
				const img = await loadArt(`fish-${s.id}`);
				if (!img) return;
				art.fish.set(s.id, img);
				art.shade.set(s.id, rimmed(img, dark, rim));
			})
	);
	return art;
}

export const cameraFor = (w: number, h: number) => Math.max(h / HIGH, w / WIDE);

/** Where the view wants to be: the pier while idle, else between the angler and the float. */
export function aimCamera(cam: Camera, p: Pond, w: number, h: number, dt: number) {
	cam.k = cameraFor(w, h);
	const wide = w / cam.k;
	const free = p.phase === 'idle' || p.phase === 'charge';
	// on a narrow screen: less pier, more water to aim at
	const goal = free ? Math.max(0, Math.min(70, (900 - wide) * 0.25)) : p.float.x - wide * 0.6;
	const x = Math.max(0, Math.min(WIDE - wide, goal));
	cam.x += (x - cam.x) * Math.min(1, dt * (free ? 3 : 5));
}

function stroke(ctx: CanvasRenderingContext2D, color: string, width: number, path: () => void) {
	ctx.beginPath();
	path();
	ctx.lineCap = 'round';
	ctx.lineJoin = 'round';
	ctx.strokeStyle = INK;
	ctx.lineWidth = width + 5;
	ctx.stroke();
	ctx.strokeStyle = color;
	ctx.lineWidth = width;
	ctx.stroke();
}

function box(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, line = 4) {
	ctx.beginPath();
	ctx.roundRect(x, y, w, h, r);
	ctx.fillStyle = fill;
	ctx.fill();
	if (line) {
		ctx.strokeStyle = INK;
		ctx.lineWidth = line;
		ctx.stroke();
	}
}

const star = (ctx: CanvasRenderingContext2D, x: number, y: number, r: number) => {
	ctx.beginPath();
	for (let i = 0; i < 8; i++) {
		const a = (i * Math.PI) / 4;
		const d = i % 2 ? r * 0.28 : r;
		ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
	}
	ctx.fill();
};

function shadeOf(ctx: CanvasRenderingContext2D, art: FishingArt, s: Shade, time: number, clear: boolean) {
	const img: Picture | undefined = clear ? art.fish.get(s.one.species.id) : art.shade.get(s.one.species.id);
	if (!img) return;
	const len = lengthOf(s.one);
	const k = len / Math.max(img.width, img.height);
	ctx.save();
	ctx.translate(s.x, s.y + Math.sin(s.bob * 1.6) * 4);
	ctx.scale(-s.dir * (1 + Math.sin(s.bob * 5) * 0.025), 1);
	ctx.rotate(Math.sin(s.bob * 2.4) * 0.05);
	ctx.globalAlpha = Math.min(1, s.seen * 1.5) * (clear ? 1 : 0.74);
	ctx.drawImage(img, (-img.width * k) / 2, (-img.height * k) / 2, img.width * k, img.height * k);
	ctx.restore();
	if (s.one.species.rarity > 1 || s.one.shiny) {
		ctx.fillStyle = s.one.shiny ? '#ffb7f0' : s.one.species.rarity > 2 ? '#ffd24a' : '#e6c8ff';
		for (let i = 0; i < 3; i++) {
			const blink = Math.sin(time * 3 + i * 2.1 + s.x * 0.01);
			if (blink > 0) star(ctx, s.x + Math.cos(i * 2.3 + time * 0.4) * len * 0.45, s.y + Math.sin(i * 1.9 + time * 0.5) * len * 0.3, 9 * blink);
		}
	}
}

function pier(ctx: CanvasRenderingContext2D, y: number) {
	for (const x of [36, 128, 214]) {
		box(ctx, x, y + 8, 24, 190, 8, '#8a5a3c', 5);
		box(ctx, x + 4, y + 30, 6, 150, 3, '#a8734d', 0);
	}
	box(ctx, -20, y - 8, PIER + 14, 26, 9, '#d79a5f', 5);
	ctx.fillStyle = '#b67a47';
	for (let x = 22; x < PIER - 20; x += 44) ctx.fillRect(x, y - 5, 4, 20);
	ctx.fillStyle = 'rgba(255,240,200,.55)';
	ctx.fillRect(-14, y - 5, PIER - 2, 5);
}

const tints: Record<Hour, string> = {
	dawn: 'rgba(255,190,150,.16)',
	day: '',
	dusk: 'rgba(255,120,80,.18)',
	night: 'rgba(20,12,78,.46)'
};

/** The bay is painted with a sun: at night the moon stands in front of it, with a few stars. */
function moon(ctx: CanvasRenderingContext2D, time: number) {
	const [x, y] = [340, 68];
	const disc = (dx: number, dy: number, r: number, fill: string) => {
		ctx.beginPath();
		ctx.arc(x + dx, y + dy, r, 0, Math.PI * 2);
		ctx.fillStyle = fill;
		ctx.fill();
	};
	disc(0, 0, 84, 'rgba(255,240,190,.2)');
	disc(0, 0, 61, INK);
	disc(0, 0, 56, '#ffeeb8');
	disc(8, 6, 46, '#fff7d8');
	disc(-22, 14, 10, '#f3d68c');
	disc(16, -20, 13, '#f3d68c');
	disc(20, 24, 7, '#f3d68c');
	ctx.fillStyle = '#fff6cf';
	for (let i = 0; i < 9; i++) star(ctx, 470 + ((i * 331) % 880), 20 + ((i * 47) % 100), 7 + 4 * Math.sin(time * 1.5 + i * 2));
}

function sky(ctx: CanvasRenderingContext2D, p: Pond, time: number) {
	const tint = tints[p.scene.hour];
	if (tint && p.scene.zone !== 2) {
		ctx.fillStyle = tint;
		ctx.fillRect(0, 0, WIDE, HIGH);
	}
	if (p.scene.zone === 0 && p.scene.hour === 'night') moon(ctx, time);
	const weather = p.scene.weather;
	if (weather === 'meteor') {
		for (let i = 0; i < 5; i++) {
			const t = (time * 0.32 + i * 0.37) % 1.6;
			if (t > 1) continue;
			const x = 260 + i * 260 + t * -260;
			const y = -20 + t * p.surface * 0.95;
			const g = ctx.createLinearGradient(x, y, x + 110, y - 86);
			g.addColorStop(0, `rgba(255,250,214,${1 - t})`);
			g.addColorStop(1, 'rgba(255,250,214,0)');
			ctx.strokeStyle = g;
			ctx.lineWidth = 6;
			ctx.lineCap = 'round';
			ctx.beginPath();
			ctx.moveTo(x, y);
			ctx.lineTo(x + 110, y - 86);
			ctx.stroke();
			ctx.fillStyle = `rgba(255,250,214,${1 - t})`;
			star(ctx, x, y, 15);
		}
	} else if (weather === 'aurora') {
		for (let i = 0; i < 3; i++) {
			ctx.beginPath();
			for (let x = -20; x <= WIDE + 20; x += 40) ctx.lineTo(x, 34 + i * 34 + Math.sin(x * 0.006 + time * 0.4 + i) * 24);
			ctx.strokeStyle = ['rgba(110,255,196,.34)', 'rgba(130,220,255,.3)', 'rgba(222,150,255,.32)'][i];
			ctx.lineWidth = 34;
			ctx.stroke();
		}
	} else if (weather === 'storm') {
		ctx.fillStyle = 'rgba(30,16,66,.3)';
		ctx.fillRect(0, 0, WIDE, p.surface);
		const beat = time % 4.6;
		if (beat < 0.22) {
			const x = 300 + ((Math.floor(time / 4.6) * 397) % 900);
			stroke(ctx, '#ffe75a', 7, () => {
				ctx.moveTo(x, -10);
				ctx.lineTo(x - 34, p.surface * 0.36);
				ctx.lineTo(x + 14, p.surface * 0.4);
				ctx.lineTo(x - 30, p.surface * 0.86);
			});
		}
	}
}

/** The bar of the fight, in CSS pixels: at the right, tall enough for a thumb's timing. */
function fightBar(ctx: CanvasRenderingContext2D, p: Pond, art: FishingArt, w: number, h: number, time: number) {
	const f = p.fight;
	if (!f || !p.target) return;
	const high = Math.min(380, h - 150);
	const x = Math.min(w - 104, w / 2 + 190);
	const y = (h - high) / 2 - 8;
	box(ctx, x - 12, y - 12, 100, high + 24, 24, '#fff1d9', 4);
	box(ctx, x, y, 44, high, 15, '#8fd6ff', 3);
	ctx.save();
	ctx.beginPath();
	ctx.roundRect(x + 1.5, y + 1.5, 41, high - 3, 14);
	ctx.clip();
	ctx.fillStyle = '#4aa9ee';
	ctx.fillRect(x, y + high * 0.55, 44, high * 0.45);
	const top = y + high * (1 - f.frame - f.size / 2);
	box(ctx, x + 3, top, 38, high * f.size, 12, f.on ? '#5fe07f' : '#d8f0c0', 3);
	ctx.fillStyle = 'rgba(255,255,255,.55)';
	ctx.fillRect(x + 9, top + 7, 5, Math.max(0, high * f.size - 14));
	ctx.restore();
	if (f.chest && f.t > f.chest.from && f.chest.got < 1 && art.chest) {
		const cy = y + high * (1 - f.chest.at);
		ctx.drawImage(art.chest, x + 6, cy - 16, 32, 32);
		ctx.strokeStyle = '#ffc83d';
		ctx.lineWidth = 4;
		ctx.beginPath();
		ctx.arc(x + 22, cy, 20, -Math.PI / 2, -Math.PI / 2 + f.chest.got * Math.PI * 2);
		ctx.stroke();
	}
	const img = art.shade.get(p.target.one.species.id);
	const fy = y + high * (1 - f.fish) + (f.on ? 0 : Math.sin(time * 40) * 2);
	ctx.beginPath();
	ctx.arc(x + 22, fy, 17, 0, Math.PI * 2);
	ctx.fillStyle = '#fffdf8';
	ctx.fill();
	ctx.strokeStyle = INK;
	ctx.lineWidth = 3;
	ctx.stroke();
	if (img) {
		const k = 26 / Math.max(img.width, img.height);
		ctx.drawImage(img, x + 22 - (img.width * k) / 2, fy - (img.height * k) / 2, img.width * k, img.height * k);
	}
	// how far the line is in
	box(ctx, x + 54, y, 20, high, 10, '#e6d6f2', 3);
	const line = Math.max(0, Math.min(1, f.line));
	ctx.save();
	ctx.beginPath();
	ctx.roundRect(x + 55.5, y + 1.5, 17, high - 3, 9);
	ctx.clip();
	ctx.fillStyle = line > 0.66 ? '#46d39a' : line > 0.3 ? '#ffc83d' : '#ff7d5c';
	ctx.fillRect(x + 54, y + high * (1 - line), 20, high * line);
	ctx.restore();
	if (f.perfect && f.t > 1) {
		ctx.font = '900 13px system-ui, sans-serif';
		ctx.textAlign = 'center';
		ctx.lineWidth = 4;
		ctx.strokeStyle = INK;
		ctx.fillStyle = '#ffe36b';
		ctx.strokeText('完美中', x + 38, y - 22);
		ctx.fillText('完美中', x + 38, y - 22);
	}
}

const bubbles = Array.from({ length: 16 }, (_, i) => ({ x: (i * 397) % WIDE, s: 4 + ((i * 7) % 9), v: 24 + ((i * 13) % 26), o: i * 53 }));
let ripple: HTMLCanvasElement | null = null;

export function drawFishing(ctx: CanvasRenderingContext2D, p: Pond, art: FishingArt, cam: Camera, w: number, h: number, dpr: number, time: number) {
	const k = cam.k * dpr;
	ctx.setTransform(k, 0, 0, k, -cam.x * k, (h * dpr - HIGH * k) / 2);
	if (art.sea) ctx.drawImage(art.sea, 0, 0, WIDE, HIGH);
	else {
		ctx.fillStyle = '#2b6fb8';
		ctx.fillRect(0, 0, WIDE, HIGH);
	}
	sky(ctx, p, time);

	ctx.strokeStyle = 'rgba(255,255,255,.6)';
	ctx.lineWidth = 2;
	for (const b of bubbles) {
		const y = HIGH - ((time * b.v + b.o * 7) % (HIGH - p.surface - 10));
		ctx.beginPath();
		ctx.arc(b.x + Math.sin(time + b.o) * 9, y, b.s, 0, Math.PI * 2);
		ctx.stroke();
	}
	for (const s of p.shades) if (s !== p.target) shadeOf(ctx, art, s, time, false);
	if (p.target) shadeOf(ctx, art, p.target, time, false);

	// the surface moves a little in front of what swims
	ripple ??= canvasOf(280, 26, (c) => {
		c.strokeStyle = 'rgba(255,255,255,.75)';
		c.lineWidth = 4;
		c.lineCap = 'round';
		c.beginPath();
		c.moveTo(20, 13);
		c.quadraticCurveTo(70, 2, 120, 13);
		c.moveTo(160, 18);
		c.quadraticCurveTo(200, 8, 240, 18);
		c.stroke();
	});
	for (let i = 0; i < 6; i++) ctx.drawImage(ripple, ((i * 280 + time * 12) % (WIDE + 280)) - 280, p.surface - 10 + Math.sin(time * 1.4 + i) * 4);

	const deck = p.surface - 26;
	pier(ctx, deck);
	const fighting = p.phase === 'fight' && p.fight;
	const lean = fighting ? -0.09 + Math.sin(time * 18) * 0.012 : p.phase === 'charge' ? -0.06 * p.power - 0.03 : 0;
	const hand = { x: 196, y: deck - 74 };
	if (art.pilot) {
		const high = 172;
		const wide = (art.pilot.width / art.pilot.height) * high;
		ctx.save();
		ctx.translate(152, deck - 4);
		ctx.rotate(lean);
		ctx.scale(1, 1 + Math.sin(time * 2.2) * 0.008);
		ctx.drawImage(art.pilot, -wide / 2, -high, wide, high);
		ctx.restore();
	}
	// the rod bends with what is on it
	const bend = fighting ? 26 + (p.fight?.on ? 6 : 20) : p.phase === 'bite' ? 16 : 0;
	const swing = p.phase === 'charge' ? -120 * p.power - 20 : p.phase === 'fly' ? Math.min(26, p.clock * 160) : 0;
	const tip = { x: hand.x + 116 + swing + bend * 0.4, y: hand.y - 86 + bend - Math.min(0, swing) * -0.14 };
	stroke(ctx, '#e9a04e', 6, () => {
		ctx.moveTo(hand.x - 16, hand.y + 14);
		ctx.quadraticCurveTo(hand.x + 60 + swing * 0.4, hand.y - 66, tip.x, tip.y);
	});
	box(ctx, hand.x - 24, hand.y - 2, 22, 22, 8, '#6d4a86', 4);

	const out = p.phase !== 'idle' && p.phase !== 'charge';
	const fx = out ? p.float.x : tip.x + 2;
	const sink = p.phase === 'bite' ? 26 + Math.sin(time * 30) * 4 : p.float.dip * 18;
	const fy = out ? (fighting ? p.surface + 10 : p.float.y + sink + (p.phase === 'wait' ? Math.sin(time * 2.6) * 3 : 0)) : tip.y + 52;
	ctx.strokeStyle = 'rgba(255,255,255,.92)';
	ctx.lineWidth = 2.4;
	ctx.beginPath();
	ctx.moveTo(tip.x, tip.y);
	const slack = fighting || !out ? 0 : 46;
	ctx.quadraticCurveTo((tip.x + fx) / 2, (tip.y + fy) / 2 + slack, fx, fy);
	if (fighting && p.target) ctx.lineTo(p.target.x, p.target.y);
	else if (p.phase === 'wait' || p.phase === 'bite') ctx.lineTo(fx, hookY(p) - 12);
	ctx.stroke();
	if (!fighting) {
		ctx.beginPath();
		ctx.arc(fx, fy, 13, 0, Math.PI * 2);
		ctx.fillStyle = '#fffdf8';
		ctx.fill();
		ctx.beginPath();
		ctx.arc(fx, fy, 13, Math.PI, 0);
		ctx.fillStyle = '#ff5d4a';
		ctx.fill();
		ctx.beginPath();
		ctx.arc(fx, fy, 13, 0, Math.PI * 2);
		ctx.strokeStyle = INK;
		ctx.lineWidth = 4;
		ctx.stroke();
	}
	if (p.splash > 0 && out) {
		const t = 1 - p.splash / 0.6;
		ctx.fillStyle = `rgba(255,255,255,${0.9 * (1 - t)})`;
		for (let i = -3; i <= 3; i++) {
			ctx.beginPath();
			ctx.arc(p.float.x + i * 15 * (0.5 + t), p.surface - Math.sin(Math.min(1, t + 0.15) * Math.PI) * (44 - Math.abs(i) * 9), 7 - t * 3, 0, Math.PI * 2);
			ctx.fill();
		}
	}
	if (p.phase === 'bite') {
		const s = 1 + Math.sin(time * 22) * 0.08;
		ctx.save();
		ctx.translate(p.float.x, p.surface - 82);
		ctx.scale(s, s);
		ctx.beginPath();
		ctx.arc(0, 0, 40, 0, Math.PI * 2);
		ctx.fillStyle = '#ff5d4a';
		ctx.fill();
		ctx.strokeStyle = INK;
		ctx.lineWidth = 6;
		ctx.stroke();
		ctx.fillStyle = '#fff';
		ctx.font = '900 58px system-ui, sans-serif';
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText('!', 0, 3);
		ctx.beginPath();
		ctx.arc(0, 0, 49, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - p.clock / biteWindow(p)));
		ctx.strokeStyle = '#ffe36b';
		ctx.lineWidth = 7;
		ctx.stroke();
		ctx.restore();
		ctx.textBaseline = 'alphabetic';
	}
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	if (p.phase === 'charge') {
		const wide = Math.min(300, w - 60);
		const [x, y] = [(w - wide) / 2, h * 0.5];
		box(ctx, x, y, wide, 34, 17, '#fffdf8', 4);
		box(ctx, x + 6, y + 6, Math.max(22, (wide - 12) * p.power), 22, 11, p.power > 0.92 ? '#ff5d4a' : p.power > 0.55 ? '#ffc83d' : '#46d39a', 0);
	}
	fightBar(ctx, p, art, w, h, time);
}

// ---- the aquarium ----
export interface Resident {
	id: string;
	x: number;
	y: number;
	dir: 1 | -1;
	speed: number;
	len: number;
	at: number;
}

export function drawTank(
	ctx: CanvasRenderingContext2D,
	sea: HTMLImageElement | null,
	pictures: Map<string, HTMLImageElement>,
	all: Resident[],
	w: number,
	h: number,
	dpr: number,
	time: number,
	picked: string,
	feed: { x: number; y: number; left: number } | null = null
) {
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	// only what is under water
	if (sea) {
		const from = sea.height * 0.36;
		const cut = sea.height - from;
		const k = Math.max(w / sea.width, h / cut);
		ctx.drawImage(sea, (sea.width - w / k) / 2, from + (cut - h / k), w / k, h / k, 0, 0, w, h);
	}
	if (feed && feed.left > 0) {
		const fx = feed.x * w;
		const fy = feed.y * h;
		const pulse = 1 - feed.left / 4;
		ctx.save();
		ctx.strokeStyle = `rgba(255, 226, 138, ${Math.min(0.85, feed.left * 0.3)})`;
		ctx.lineWidth = 2.5;
		ctx.beginPath();
		ctx.arc(fx, fy, 12 + pulse * 48, 0, Math.PI * 2);
		ctx.stroke();
		ctx.fillStyle = '#ffe28a';
		for (let i = 0; i < 6; i++) {
			const ang = i * 1.05 + time * 1.2;
			const r = 6 + (i % 3) * 5;
			ctx.beginPath();
			ctx.arc(fx + Math.cos(ang) * r, fy + Math.sin(ang) * r * 0.65, 3, 0, Math.PI * 2);
			ctx.fill();
		}
		ctx.restore();
	}
	for (const r of all) {
		const img = pictures.get(r.id);
		if (!img) continue;
		const k = (r.len / Math.max(img.width, img.height)) * (picked === r.id ? 1.25 : 1);
		ctx.save();
		ctx.translate(r.x * w, r.y * h + Math.sin(time * 1.3 + r.at) * 6);
		ctx.scale(-r.dir, 1);
		ctx.rotate(Math.sin(time * 1.8 + r.at) * 0.05);
		ctx.drawImage(img, (-img.width * k) / 2, (-img.height * k) / 2, img.width * k, img.height * k);
		ctx.restore();
	}
}
