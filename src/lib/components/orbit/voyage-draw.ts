/** Draws a Run (voyage-engine.ts) on a canvas. */
import { canvasOf, INK, loadAll, seamless, silhouette } from './art';
import { orbsOf, type Foe, type Gem, type Run } from './voyage-engine';

const TAU = Math.PI * 2;
type Pic = HTMLImageElement | HTMLCanvasElement;

export interface Sprites {
	sky: CanvasPattern | null;
	ship: Pic | null;
	foes: Array<Pic | null>;
	white: Array<Pic | null>;
	boss: Array<Pic | null>;
	bossWhite: Array<Pic | null>;
	icons: Record<string, Pic | null>;
	gems: Pic[];
	bullets: Map<number, Pic>;
}

const SKY = 620;

export async function loadSprites(pilot: number, sky: string, skin = ''): Promise<Sprites> {
	const range = (n: number) => Array.from({ length: n }, (_, i) => i);
	// the treasure crab that runs away looks the same everywhere
	const foeName = (i: number) => (skin && i !== 11 ? `foe-${skin}-${i % 6}` : `foe-${i}`);
	const bossName = (i: number) => (skin ? `boss-${skin}-${i % 2}` : `boss-${i}`);
	const [foes, boss, other] = await Promise.all([
		loadAll(range(12).map(foeName)),
		loadAll(range(4).map(bossName)),
		loadAll([sky, `ship-${pilot}`, 'icon-petal', 'icon-star', 'icon-rocket', 'icon-orb', 'icon-comet', 'icon-coin', 'icon-heart', 'icon-magnet', 'icon-chest'])
	]);
	const all = other as Record<string, HTMLImageElement | null>;
	const painting = all[sky];
	const probe = document.createElement('canvas').getContext('2d');
	const gem = (fill: string, light: string, size: number) =>
		canvasOf(size, size, (ctx) => {
			const c = size / 2;
			ctx.beginPath();
			ctx.moveTo(c, 2);
			ctx.lineTo(size - 4, c);
			ctx.lineTo(c, size - 2);
			ctx.lineTo(4, c);
			ctx.closePath();
			ctx.fillStyle = fill;
			ctx.fill();
			ctx.beginPath();
			ctx.moveTo(c, 4);
			ctx.lineTo(size - 7, c);
			ctx.lineTo(c, c);
			ctx.closePath();
			ctx.fillStyle = light;
			ctx.fill();
			ctx.beginPath();
			ctx.moveTo(c, 2);
			ctx.lineTo(size - 4, c);
			ctx.lineTo(c, size - 2);
			ctx.lineTo(4, c);
			ctx.closePath();
			ctx.lineWidth = 3;
			ctx.strokeStyle = INK;
			ctx.lineJoin = 'round';
			ctx.stroke();
		});
	return {
		sky: painting && probe ? probe.createPattern(seamless(painting, SKY), 'repeat') : null,
		ship: all[`ship-${pilot}`],
		foes: range(12).map((i) => foes[foeName(i)]),
		white: range(12).map((i) => foes[foeName(i)]).map((img) => img && silhouette(img, '#fff', 100)),
		boss: range(4).map((i) => boss[bossName(i)]),
		bossWhite: range(4).map((i) => boss[bossName(i)]).map((img) => img && silhouette(img, '#fff', 220)),
		icons: Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith('icon-')).map(([k, v]) => [k.slice(5), v])),
		gems: [gem('#22d3ee', '#a5f3fc', 24), gem('#4ade80', '#bbf7d0', 30), gem('#f472b6', '#fbcfe8', 36)],
		bullets: new Map()
	};
}

function bulletPic(sprites: Sprites, hue: number): Pic {
	let pic = sprites.bullets.get(hue);
	if (!pic) {
		pic = canvasOf(40, 40, (ctx) => {
			const glow = ctx.createRadialGradient(20, 20, 6, 20, 20, 20);
			glow.addColorStop(0, `hsla(${hue},100%,70%,.75)`);
			glow.addColorStop(1, `hsla(${hue},100%,60%,0)`);
			ctx.fillStyle = glow;
			ctx.fillRect(0, 0, 40, 40);
			ctx.beginPath();
			ctx.arc(20, 20, 9, 0, TAU);
			ctx.fillStyle = `hsl(${hue},95%,62%)`;
			ctx.fill();
			ctx.lineWidth = 2.5;
			ctx.strokeStyle = '#fff';
			ctx.stroke();
		});
		sprites.bullets.set(hue, pic);
	}
	return pic;
}

export interface Lens {
	w: number;
	h: number;
	dpr: number;
	/** CSS pixels per world unit */
	zoom: number;
}

export const lensFor = (w: number, h: number, dpr: number): Lens => ({
	w,
	h,
	dpr,
	zoom: Math.max(0.72, Math.min(1.5, Math.min(w, h) / 520 + Math.max(w, h) / 2600))
});

export function draw(ctx: CanvasRenderingContext2D, run: Run, sprites: Sprites, lens: Lens, clock: number) {
	const { w, h, dpr, zoom } = lens;
	const jolt = run.shake > 0 ? run.shake * 0.45 : 0;
	const jx = jolt ? (Math.random() - 0.5) * jolt : 0;
	const jy = jolt ? (Math.random() - 0.5) * jolt : 0;
	const flat = () => ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

	flat();
	if (sprites.sky) {
		const s = zoom * 0.9;
		sprites.sky.setTransform(new DOMMatrix([s, 0, 0, s, w / 2 - run.x * zoom * 0.45, h / 2 - run.y * zoom * 0.45]));
		ctx.fillStyle = sprites.sky;
	} else ctx.fillStyle = '#1b1040';
	ctx.fillRect(0, 0, w, h);
	// near dust: the only thing that tells speed when nobody is around
	ctx.fillStyle = 'rgba(255,255,255,.55)';
	for (let i = 0; i < 34; i++) {
		const x = ((((i * 97.3 - run.x * zoom * 0.8) % (w + 40)) + w + 40) % (w + 40)) - 20;
		const y = ((((i * 61.7 * (1 + (i % 3)) - run.y * zoom * 0.8) % (h + 40)) + h + 40) % (h + 40)) - 20;
		ctx.fillRect(x, y, 1.6 + (i % 3) * 0.6, 1.6 + (i % 3) * 0.6);
	}

	const world = () => ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, dpr * (w / 2 - run.x * zoom + jx), dpr * (h / 2 - run.y * zoom + jy));
	world();
	const halfW = w / 2 / zoom + 80;
	const halfH = h / 2 / zoom + 80;
	const seen = (o: { x: number; y: number }) => Math.abs(o.x - run.x) < halfW && Math.abs(o.y - run.y) < halfH;
	const sprite = (pic: Pic | null | undefined, x: number, y: number, size: number, turn = 0, sx = 1, sy = 1) => {
		if (!pic) return;
		const k = size / Math.max(pic.width, pic.height);
		if (!turn && sx === 1 && sy === 1) {
			ctx.drawImage(pic, x - (pic.width * k) / 2, y - (pic.height * k) / 2, pic.width * k, pic.height * k);
			return;
		}
		ctx.save();
		ctx.translate(x, y);
		if (turn) ctx.rotate(turn);
		ctx.scale(sx, sy);
		ctx.drawImage(pic, (-pic.width * k) / 2, (-pic.height * k) / 2, pic.width * k, pic.height * k);
		ctx.restore();
	};
	const circle = (x: number, y: number, r: number) => {
		ctx.beginPath();
		ctx.arc(x, y, Math.max(0, r), 0, TAU);
	};

	for (const pool of run.pools) {
		ctx.globalAlpha = Math.min(0.55, pool.life);
		circle(pool.x, pool.y, pool.r * (1 + Math.sin(clock * 5) * 0.03));
		ctx.fillStyle = '#65d72f';
		ctx.fill();
		ctx.lineWidth = 4;
		ctx.strokeStyle = '#d9f99d';
		ctx.stroke();
		ctx.globalAlpha = 1;
	}
	for (const fall of run.falls) {
		const near = Math.max(0, Math.min(1, 1 - fall.t / 0.6));
		ctx.globalAlpha = 0.25 + near * 0.35;
		circle(fall.x, fall.y, fall.r * near);
		ctx.fillStyle = '#fb923c';
		ctx.fill();
		ctx.globalAlpha = 1;
		sprite(sprites.icons.comet, fall.x + (1 - near) * 190, fall.y - (1 - near) * 330, 62, 0);
	}

	const gemSize = (g: Gem) => (g.kind === 'xp' ? (g.v >= 4 ? 2 : g.v >= 2 ? 1 : 0) : -1);
	for (const gem of run.gems) {
		if (!seen(gem)) continue;
		const at = gemSize(gem);
		if (at >= 0) {
			const pic = sprites.gems[at];
			ctx.drawImage(pic, gem.x - pic.width / 3, gem.y - pic.height / 3, pic.width / 1.5, pic.height / 1.5);
		} else sprite(sprites.icons[gem.kind], gem.x, gem.y + Math.sin(clock * 4 + gem.x) * 3, gem.kind === 'chest' ? 46 : gem.kind === 'coin' ? 24 : 32);
	}

	ctx.fillStyle = 'rgba(20,8,40,.28)';
	for (const foe of run.foes) {
		if (!seen(foe)) continue;
		ctx.beginPath();
		ctx.ellipse(foe.x, foe.y + foe.r * 0.95, foe.r * 0.75, foe.r * 0.24, 0, 0, TAU);
		ctx.fill();
	}
	for (const foe of run.foes) if (seen(foe)) drawFoe(foe);

	function drawFoe(foe: Foe) {
		const left = run.x < foe.x ? -1 : 1;
		const beat = run.freeze > 0 ? 0 : Math.sin(foe.age * 9 + foe.phase) * 0.06;
		const big = foe.boss >= 0;
		const pic = big ? sprites.boss[foe.boss] : sprites.foes[foe.k];
		const size = foe.r * (big ? 3 : 2.5);
		if (foe.elite) {
			circle(foe.x, foe.y, foe.r * 1.35 + Math.sin(clock * 6) * 3);
			ctx.fillStyle = 'rgba(253,224,71,.3)';
			ctx.fill();
			ctx.lineWidth = 3;
			ctx.strokeStyle = '#fde047';
			ctx.stroke();
		}
		if (big && foe.boss === 0 && foe.cd < 0.7 && foe.dash <= 0) {
			// where the queen is about to charge
			ctx.save();
			ctx.translate(foe.x, foe.y);
			ctx.rotate(foe.phase);
			ctx.fillStyle = 'rgba(248,113,113,.35)';
			ctx.fillRect(0, -foe.r * 0.7, 380, foe.r * 1.4);
			ctx.restore();
		}
		sprite(pic, foe.x, foe.y, size, foe.k === 2 && !big ? foe.age * 5 : 0, (1 + beat) * (big ? 1 : left), 1 - beat);
		if (foe.flash > 0) {
			ctx.globalAlpha = big ? 0.45 : 0.8;
			sprite(big ? sprites.bossWhite[foe.boss] : sprites.white[foe.k], foe.x, foe.y, size, 0, (1 + beat) * (big ? 1 : left), 1 - beat);
			ctx.globalAlpha = 1;
		}
		if (run.freeze > 0 || foe.stun > 0) {
			ctx.globalAlpha = 0.4;
			circle(foe.x, foe.y, foe.r * 1.15);
			ctx.fillStyle = foe.stun > 0 ? '#d8b4fe' : '#a5f3fc';
			ctx.fill();
			ctx.globalAlpha = 1;
		}
		if (foe.elite) {
			ctx.fillStyle = INK;
			ctx.fillRect(foe.x - 28, foe.y - foe.r - 16, 56, 8);
			ctx.fillStyle = '#fb7185';
			ctx.fillRect(foe.x - 26, foe.y - foe.r - 14, 52 * Math.max(0, foe.hp / foe.max), 4);
		}
	}

	for (const shot of run.shots) {
		if (!seen(shot)) continue;
		const along = Math.atan2(shot.vy, shot.vx);
		if (shot.w === 'rocket') sprite(sprites.icons.rocket, shot.x, shot.y, shot.big ? 40 : 34, along + Math.PI / 4);
		else if (shot.w === 'star') sprite(sprites.icons.star, shot.x, shot.y, shot.big ? 54 : 32, clock * 16);
		else sprite(sprites.icons.petal, shot.x, shot.y, shot.big ? 34 : 28, along + Math.PI / 4);
	}

	// the ship leans into its way
	const heading = Math.atan2(run.ay, run.ax) + Math.PI / 2;
	const blink = run.inv > 0 && run.shield <= 0 && Math.floor(clock * 14) % 2 === 0;
	const speed = Math.hypot(run.vx, run.vy);
	if (run.state !== 'dead') {
		if (speed > 25) {
			ctx.save();
			ctx.translate(run.x, run.y);
			ctx.rotate(heading);
			for (const [x, long] of [
				[-7, 16],
				[7, 16]
			]) {
				ctx.beginPath();
				ctx.moveTo(x - 4, 22);
				ctx.quadraticCurveTo(x, 26 + long + Math.random() * 12, x + 4, 22);
				ctx.fillStyle = '#fde68a';
				ctx.fill();
				ctx.lineWidth = 2;
				ctx.strokeStyle = '#fb923c';
				ctx.stroke();
			}
			ctx.restore();
		}
		ctx.globalAlpha = blink ? 0.45 : 1;
		sprite(sprites.ship, run.x, run.y, 60, heading);
		ctx.globalAlpha = 1;
	}
	const orbs = orbsOf(run);
	if (orbs) {
		for (let i = 0; i < orbs.n; i++) {
			const a = run.orbAngle + (i / orbs.n) * TAU;
			sprite(sprites.icons.orb, run.x + Math.cos(a) * orbs.r, run.y + Math.sin(a) * orbs.r, orbs.size * 2.5);
		}
	}
	if (run.shield > 0) {
		ctx.globalAlpha = 0.35 + Math.sin(clock * 12) * 0.08;
		circle(run.x, run.y, 78);
		ctx.fillStyle = '#c4b5fd';
		ctx.fill();
		ctx.globalAlpha = 1;
		ctx.lineWidth = 4;
		ctx.strokeStyle = '#ede9fe';
		ctx.stroke();
	}

	for (const beam of run.beams) {
		const k = beam.life / 0.3;
		ctx.lineCap = 'round';
		for (const [width, color] of [
			[beam.w * 2 * k, 'rgba(56,189,248,.45)'],
			[beam.w * 1.1 * k, '#bae6fd'],
			[beam.w * 0.45 * k, '#fff']
		] as Array<[number, string]>) {
			ctx.beginPath();
			ctx.moveTo(beam.x + beam.ax * 20, beam.y + beam.ay * 20);
			ctx.lineTo(beam.x + beam.ax * beam.len, beam.y + beam.ay * beam.len);
			ctx.lineWidth = Math.max(0.5, width);
			ctx.strokeStyle = color;
			ctx.stroke();
		}
	}
	for (const zap of run.zaps) {
		const k = zap.life / 0.22;
		ctx.globalAlpha = k * 0.5;
		circle(zap.x, zap.y, zap.r);
		ctx.fillStyle = '#c4b5fd';
		ctx.fill();
		ctx.globalAlpha = 1;
		ctx.beginPath();
		ctx.moveTo(zap.x + (zap.bend - 0.5) * 70, zap.y - 260);
		for (let i = 1; i < 5; i++) ctx.lineTo(zap.x + (((zap.bend * 7919 * i) % 1) - 0.5) * 46, zap.y - 260 + i * 52);
		ctx.lineTo(zap.x, zap.y);
		ctx.lineJoin = 'round';
		ctx.lineWidth = 11 * k;
		ctx.strokeStyle = '#a78bfa';
		ctx.stroke();
		ctx.lineWidth = 4.5 * k;
		ctx.strokeStyle = '#fff';
		ctx.stroke();
	}
	for (const b of run.bullets) if (seen(b)) ctx.drawImage(bulletPic(sprites, b.hue), b.x - 16, b.y - 16, 32, 32);
	for (const s of run.sparks) {
		ctx.globalAlpha = s.life / s.max;
		circle(s.x, s.y, s.r);
		ctx.fillStyle = s.color;
		ctx.fill();
	}
	for (const r of run.rings) {
		ctx.globalAlpha = r.life / r.max;
		circle(r.x, r.y, r.r);
		ctx.lineWidth = 7 * (r.life / r.max) + 1;
		ctx.strokeStyle = r.color;
		ctx.stroke();
	}
	ctx.globalAlpha = 1;
	ctx.textAlign = 'center';
	ctx.lineJoin = 'round';
	ctx.strokeStyle = INK;
	for (const l of run.labels) {
		ctx.font = l.big ? '900 21px system-ui, sans-serif' : '800 14px system-ui, sans-serif';
		ctx.globalAlpha = Math.min(1, l.life * 3);
		ctx.lineWidth = l.big ? 5 : 3.5;
		ctx.strokeText(l.text, l.x, l.y);
		ctx.fillStyle = l.color;
		ctx.fillText(l.text, l.x, l.y);
	}
	ctx.globalAlpha = 1;

	// what is worth a detour, at the edge of the screen
	flat();
	const point = (o: { x: number; y: number }, pic: Pic | null | undefined, color: string) => {
		const dx = (o.x - run.x) * zoom;
		const dy = (o.y - run.y) * zoom;
		if (Math.abs(dx) < w / 2 && Math.abs(dy) < h / 2) return;
		const k = Math.min((w / 2 - 30) / Math.abs(dx || 1), (h / 2 - 74) / Math.abs(dy || 1));
		const x = w / 2 + dx * k;
		const y = h / 2 + dy * k;
		ctx.beginPath();
		ctx.arc(x, y, 19, 0, TAU);
		ctx.fillStyle = color;
		ctx.fill();
		ctx.lineWidth = 3;
		ctx.strokeStyle = INK;
		ctx.stroke();
		if (pic) ctx.drawImage(pic, x - 14, y - 14, 28, 28);
	};
	for (const gem of run.gems) if (gem.kind === 'chest') point(gem, sprites.icons.chest, '#fde68a');
	if (run.boss) point(run.boss, sprites.boss[run.boss.boss], '#fecaca');
	if (run.flash) {
		ctx.fillStyle = run.flash > 0 ? `rgba(255,250,220,${run.flash})` : `rgba(239,68,68,${-run.flash * 1.4})`;
		ctx.fillRect(0, 0, w, h);
	}
}
