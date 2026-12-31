/** Two ships of 造船厂 shooting it out. No DOM; the picture is ship-draw.ts. */
import { cellsOf, inspect, partOf, SHIELD_HOLD, SHIELD_REACH, techUp, type PartId, type Piece } from './ship-data';

export interface Unit {
	piece: Piece;
	x: number;
	y: number;
	hp: number;
	max: number;
	cd: number;
	works: boolean;
	dead: boolean;
	flash: number;
	/** a shield's own store */
	hold: number;
}
export interface Vessel {
	n: number;
	units: Unit[];
	dodge: number;
	mul: number;
	tech: (id: PartId) => number;
}
export interface Shot {
	/** 0 mine, 1 theirs */
	side: 0 | 1;
	kind: 'laser' | 'gatling' | 'missile' | 'drone';
	from: Unit;
	to: Unit;
	t: number;
	time: number;
	hurt: number;
	miss: boolean;
}
export interface Duel {
	ships: [Vessel, Vessel];
	t: number;
	over: 0 | 1 | 2;
	shots: Shot[];
	booms: Array<{ side: 0 | 1; x: number; y: number; life: number; big: boolean }>;
	words: Array<{ side: 0 | 1; x: number; y: number; text: string; life: number }>;
	rand: () => number;
	sounds: string[];
	/** a target ship does not shoot back and cannot be lost to */
	test: boolean;
	dealt: number;
}
export const DUEL_SECONDS = 70;

export function vessel(pieces: Piece[], n: number, mul = 1, tech: (id: PartId) => number = () => 0): Vessel {
	const report = inspect(pieces, tech);
	const units = pieces
		.filter((p) => report.trouble.get(p) !== 'loose')
		.map((piece) => {
			const cells = cellsOf(piece);
			const kind = partOf(piece.id)!;
			const hp = kind.hp * techUp(tech(piece.id)) * mul;
			return {
				piece,
				x: cells.reduce((s, c) => s + c.x + 0.5, 0) / cells.length,
				y: cells.reduce((s, c) => s + c.y + 0.5, 0) / cells.length,
				hp,
				max: hp,
				cd: 0.4 + (piece.x % 3) * 0.23,
				works: !report.trouble.has(piece),
				dead: false,
				flash: 0,
				hold: piece.id === 'shield' && !report.trouble.has(piece) ? SHIELD_HOLD * techUp(tech(piece.id)) * mul : 0
			};
		});
	return { n, units, dodge: report.dodge, mul, tech };
}
export const duel = (mine: Vessel, theirs: Vessel, rand: () => number, test = false): Duel => ({ ships: [mine, theirs], t: 0, over: 0, shots: [], booms: [], words: [], rand, sounds: [], test, dealt: 0 });

/** The first part met from the front in each column: what a straight shot can hit. */
function facing(ship: Vessel): Array<{ unit: Unit; x: number }> {
	const front = new Map<number, { unit: Unit; y: number }>();
	for (const unit of ship.units) {
		if (unit.dead) continue;
		for (const c of cellsOf(unit.piece)) {
			const old = front.get(c.x);
			if (!old || c.y < old.y) front.set(c.x, { unit, y: c.y });
		}
	}
	return [...front].map(([x, { unit }]) => ({ unit, x }));
}
function aim(d: Duel, side: 0 | 1, from: Unit): Unit | undefined {
	const foe = d.ships[1 - side];
	const alive = foe.units.filter((u) => !u.dead);
	if (from.piece.id === 'missile') return alive[Math.floor(d.rand() * alive.length)];
	if (from.piece.id === 'drone') {
		const guns = alive.filter((u) => partOf(u.piece.id)!.hurt);
		const from_ = guns.length ? guns : alive;
		return from_[Math.floor(d.rand() * from_.length)];
	}
	// seen across the gap, left and right change places
	const mine = d.ships[side].n / 2 - from.x;
	return facing(foe).sort((a, b) => Math.abs(a.x + 0.5 - foe.n / 2 - mine) - Math.abs(b.x + 0.5 - foe.n / 2 - mine))[0]?.unit;
}

function wound(d: Duel, side: 0 | 1, unit: Unit, hurt: number, breaks = 1) {
	const ship = d.ships[side];
	if (unit.dead) return;
	const cover = ship.units.find((u) => !u.dead && u.works && u.hold > 0 && Math.hypot(u.x - unit.x, u.y - unit.y) <= SHIELD_REACH);
	if (cover) {
		const eats = Math.min(cover.hold, hurt * breaks);
		cover.hold -= eats;
		hurt -= eats / breaks;
	}
	if (side === 1) d.dealt += Math.min(hurt, unit.hp);
	unit.hp -= hurt;
	unit.flash = 0.1;
	if (unit.hp > 0) return;
	unit.dead = true;
	d.booms.push({ side, x: unit.x, y: unit.y, life: 0.5, big: unit.piece.id === 'core' || unit.piece.id === 'cockpit' });
	d.sounds.push('boom');
	if (unit.piece.id === 'core') for (const o of ship.units) if (!o.dead && Math.hypot(o.x - unit.x, o.y - unit.y) < 2) wound(d, side, o, 26 * ship.mul);
	// what hung on it falls off, what it fed goes dark
	const left = ship.units.filter((u) => !u.dead);
	const report = inspect(left.map((u) => u.piece), ship.tech);
	ship.dodge = report.dodge;
	for (const u of left) {
		const what = report.trouble.get(u.piece);
		u.works = !what;
		if (what === 'loose' && unit.piece.id !== 'cockpit') {
			u.dead = true;
			d.booms.push({ side, x: u.x, y: u.y, life: 0.4, big: false });
		}
	}
}

export function step(d: Duel, dt: number) {
	if (d.over) return;
	d.t += dt;
	for (const b of d.booms) b.life -= dt;
	for (const w of d.words) w.life -= dt;
	d.booms = d.booms.filter((b) => b.life > 0);
	d.words = d.words.filter((w) => w.life > 0);
	// nobody hides for ever
	const heat = 1 + Math.max(0, d.t - 40) * 0.06;
	for (const side of [0, 1] as const) {
		const ship = d.ships[side];
		for (const u of ship.units) {
			u.flash = Math.max(0, u.flash - dt);
			if (u.dead || !u.works) continue;
			const up = techUp(ship.tech(u.piece.id)) * ship.mul;
			if (u.piece.id === 'shield') u.hold = Math.min(SHIELD_HOLD * up, u.hold + 4.5 * up * dt);
			if (u.piece.id === 'repair') {
				const hurt = ship.units.filter((o) => !o.dead && o.hp < o.max).sort((a, b) => a.hp / a.max - b.hp / b.max)[0];
				if (hurt) hurt.hp = Math.min(hurt.max, hurt.hp + 6 * up * dt);
			}
			const kind = partOf(u.piece.id)!;
			if (!kind.hurt || (d.test && side === 1)) continue;
			u.cd -= dt;
			if (u.cd > 0) continue;
			const to = aim(d, side, u);
			if (!to) continue;
			u.cd = kind.every!;
			const id = u.piece.id as Shot['kind'];
			const miss = d.rand() < d.ships[1 - side].dodge * (id === 'missile' ? 0.6 : 1);
			d.shots.push({ side, kind: id, from: u, to, t: 0, time: id === 'laser' ? 0.12 : id === 'missile' ? 0.95 : id === 'drone' ? 0.6 : 0.28, hurt: kind.hurt * up * heat, miss });
			d.sounds.push(id === 'laser' ? 'zap' : 'shoot');
		}
	}
	for (const s of d.shots) {
		s.t += dt;
		if (s.t < s.time) continue;
		const foe = (1 - s.side) as 0 | 1;
		if (s.miss) {
			if (s.kind !== 'gatling') d.words.push({ side: foe, x: s.to.x, y: s.to.y, text: '躲开', life: 0.7 });
			continue;
		}
		wound(d, foe, s.to, s.hurt, s.kind === 'gatling' ? 1.8 : 1);
		if (s.kind === 'missile') for (const o of d.ships[foe].units) if (o !== s.to && !o.dead && Math.hypot(o.x - s.to.x, o.y - s.to.y) < 1.6) wound(d, foe, o, s.hurt * 0.4);
	}
	d.shots = d.shots.filter((s) => s.t < s.time);
	const down = (ship: Vessel) => ship.units.every((u) => u.piece.id !== 'cockpit' || u.dead);
	if (down(d.ships[1])) d.over = 1;
	else if (down(d.ships[0])) d.over = 2;
	else if (d.t >= (d.test ? 15 : DUEL_SECONDS)) d.over = d.test || partLeft(d.ships[0]) > partLeft(d.ships[1]) ? 1 : 2;
	if (d.over) {
		d.booms.push({ side: d.over === 1 ? 1 : 0, x: d.ships[d.over === 1 ? 1 : 0].n / 2, y: d.ships[d.over === 1 ? 1 : 0].n / 2, life: 0.8, big: true });
		d.sounds.push(d.over === 1 ? 'win' : 'lose');
	}
}
export const partLeft = (ship: Vessel) => ship.units.reduce((s, u) => s + Math.max(0, u.hp), 0) / ship.units.reduce((s, u) => s + u.max, 0);
