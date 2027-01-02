/** The rules of 星海垂钓, free of any drawing: the water with its fish, the cast, the bite and the fight. */
import { gearOf, hatch, zones, type Scene, type Swimmer, type Way } from './fishing-data';

export interface Fight {
	/** centre of the frame and of the fish on the line, 0 bottom … 1 top */
	frame: number;
	speed: number;
	/** height of the frame, as a share of the line */
	size: number;
	fish: number;
	fishSpeed: number;
	aim: number;
	aimIn: number;
	line: number;
	on: boolean;
	perfect: boolean;
	t: number;
	tough: number;
	way: Way;
	reel: number;
	chest: { at: number; got: number; from: number } | null;
	over: '' | 'caught' | 'lost';
}

const reach: Record<Way, [far: number, every: number, bias: number]> = {
	calm: [0.28, 1.5, 0],
	dart: [0.6, 0.9, 0],
	sink: [0.42, 1.1, -0.18],
	float: [0.42, 1.1, 0.18],
	wild: [0.8, 0.7, 0]
};

export const JIGGLE_CD = 1.2;
export const FEVER_COMBO = 3;

export function hook(one: Swimmer, gear: { rod: number; reel: number }, storm: boolean, rand = Math.random, fever = false): Fight {
	const tough = Math.min(1, [0.12, 0.34, 0.56, 0.78][one.species.rarity] + one.species.zone * 0.05 + one.size * 0.1 + (storm ? 0.07 : 0));
	return {
		frame: 0.2,
		speed: 0,
		size: 0.27 + gearOf(gear.rod) * 0.034,
		fish: 0.3,
		fishSpeed: 0,
		aim: 0.4,
		aimIn: 0.8,
		line: fever ? 0.38 : 0.32,
		on: true,
		perfect: true,
		t: 0,
		tough,
		way: one.species.way,
		reel: gearOf(gear.reel),
		chest: rand() < (fever ? 0.34 : 0.2) ? { at: 0.15 + rand() * 0.7, got: 0, from: 1.6 + rand() * 1.5 } : null,
		over: ''
	};
}

export function pull(f: Fight, dt: number, held: boolean, rand = Math.random) {
	if (f.over) return;
	f.t += dt;
	const half = f.size / 2;
	f.speed += (held ? 2.5 : -2.3) * dt;
	f.speed *= 1 - 1.1 * dt;
	f.frame += f.speed * dt;
	if (f.frame < half) {
		f.frame = half;
		f.speed = Math.abs(f.speed) > 0.35 ? -f.speed * 0.35 : 0;
	} else if (f.frame > 1 - half) {
		f.frame = 1 - half;
		f.speed = 0;
	}

	const [far, every, bias] = reach[f.way];
	f.aimIn -= dt;
	if (f.aimIn <= 0) {
		f.aimIn = every * (0.7 + rand() * 0.7) * (1.25 - f.tough * 0.5);
		f.aim = Math.max(0.05, Math.min(0.95, f.fish + (rand() * 2 - 1 + bias) * far * (0.55 + f.tough * 0.6)));
	}
	const top = 0.28 + f.tough * 0.85;
	const want = Math.max(-top, Math.min(top, (f.aim - f.fish) * 3.6));
	f.fishSpeed += (want - f.fishSpeed) * Math.min(1, dt * 7);
	f.fish = Math.max(0.03, Math.min(0.97, f.fish + f.fishSpeed * dt));

	f.on = Math.abs(f.fish - f.frame) <= half + 0.015;
	if (f.on) f.line += (0.175 + f.reel * 0.022) * (1 - f.tough * 0.35) * dt;
	else if (f.t > 0.9) {
		f.perfect = false;
		f.line -= (0.12 + f.tough * 0.13) * dt;
	}
	if (f.chest && f.t > f.chest.from && f.chest.got < 1 && Math.abs(f.chest.at - f.frame) <= half) f.chest.got = Math.min(1, f.chest.got + dt / 1.1);
	if (f.line >= 1) f.over = 'caught';
	else if (f.line <= 0) f.over = 'lost';
}

/** How long a fish is drawn, in the units of the scene. */
export const lengthOf = (one: Swimmer) => Math.min(250, 34 + Math.log2(one.cm) * 15 + one.size * 14);

// ---- the water. Units are those of the painting: 1400 × 788, the surface at zones[n].water ----
export const WIDE = 1400;
export const HIGH = 788;
export const PIER = 250;
const NEAR = 330;
const FAR = 1310;

export interface Shade {
	one: Swimmer;
	x: number;
	y: number;
	dir: 1 | -1;
	speed: number;
	bob: number;
	/** seconds until it swims off */
	stay: number;
	state: 'swim' | 'come' | 'flee';
	seen: number;
}

export type Phase = 'idle' | 'charge' | 'fly' | 'wait' | 'bite' | 'fight';
export type Outcome =
	| { kind: 'caught'; one: Swimmer; perfect: boolean; chest: boolean }
	| { kind: 'lost' | 'early' | 'missed'; one: Swimmer }
	| { kind: 'empty' };

export interface Pond {
	scene: Scene;
	gear: { rod: number; reel: number };
	surface: number;
	shades: Shade[];
	phase: Phase;
	clock: number;
	power: number;
	float: { x: number; y: number; from: number; to: number; dip: number };
	target: Shade | null;
	nibbles: number;
	next: number;
	fight: Fight | null;
	out: Outcome | null;
	sounds: string[];
	splash: number;
	/** cooldown in seconds before the player can actively jiggle the lure again */
	jiggleCd: number;
	/** active when the player has a >= 3 catch streak */
	fever: boolean;
}

export const openPond = (scene: Scene, gear: Pond['gear'], rand = Math.random): Pond => {
	const p: Pond = {
		scene,
		gear,
		surface: zones[scene.zone].water * HIGH,
		shades: [],
		phase: 'idle',
		clock: 0,
		power: 0,
		float: { x: 0, y: 0, from: 0, to: 0, dip: 0 },
		target: null,
		nibbles: 0,
		next: 0,
		fight: null,
		out: null,
		sounds: [],
		splash: 0,
		jiggleCd: 0,
		fever: false
	};
	for (let i = 0; i < SHOAL; i++) p.shades.push(spawn(p, rand, true));
	return p;
};

const SHOAL = 8;

function spawn(p: Pond, rand: () => number, anywhere = false): Shade {
	// no more than two of a kind at a time, or the water looks printed
	const scene: Scene = { ...p.scene, bait: 'worm' };
	const crowded = (o: Swimmer) => p.shades.filter((s) => s.one.species === o.species).length > 1;
	let one = hatch(scene, rand);
	for (let i = 0; i < 6 && crowded(one); i++) one = hatch(scene, rand);
	const dir = rand() < 0.5 ? 1 : -1;
	const deep = p.surface + 95 + (0.25 * rand() + 0.75 * rand() * (0.4 + one.species.rarity * 0.2)) * (HIGH - p.surface - 190);
	return {
		one,
		x: anywhere ? NEAR + rand() * (FAR - NEAR) : dir > 0 ? NEAR - 120 : FAR + 160,
		y: deep,
		dir,
		speed: 26 + rand() * 34,
		bob: rand() * 6,
		stay: one.species.rarity > 1 ? 26 + rand() * 20 : 40 + rand() * 50,
		state: 'swim',
		seen: 0
	};
}

export function press(p: Pond) {
	if (p.phase === 'idle') {
		p.phase = 'charge';
		p.clock = 0;
		p.power = 0;
	} else if (p.phase === 'bite' && p.target) {
		p.phase = 'fight';
		p.fight = hook(p.target.one, p.gear, p.scene.weather === 'storm', Math.random, p.fever);
		p.sounds.push('bite');
	} else if (p.phase === 'wait') {
		// too early: it lets go. With nothing at the hook this just brings the line back.
		const near = p.target && p.nibbles > 0 ? p.target : null;
		p.out = near ? { kind: 'early', one: near.one } : { kind: 'empty' };
		scare(p);
		back(p);
	}
}

export function release(p: Pond) {
	if (p.phase !== 'charge') return;
	p.phase = 'fly';
	p.clock = 0;
	p.float.from = PIER + 60;
	p.float.to = NEAR + 30 + p.power * (FAR - NEAR - 60);
	p.sounds.push('cast');
}

/** Puts the line away, whatever was going on. */
export function back(p: Pond) {
	p.phase = 'idle';
	p.fight = null;
	p.target = null;
	p.nibbles = 0;
	p.clock = 0;
}

function scare(p: Pond) {
	if (!p.target) return;
	p.target.state = 'flee';
	p.target.dir = p.target.x > p.float.x ? 1 : -1;
}

/** Gently jiggle the bobber while waiting to attract nearby fish faster without scaring nibblers. */
export function jiggle(p: Pond, rand = Math.random): 'lured' | 'nibbling' | 'cooling' | 'idle' {
	if (p.phase !== 'wait') return 'idle';
	if (p.nibbles > 0) return 'nibbling';
	if (p.jiggleCd > 0) return 'cooling';
	p.jiggleCd = JIGGLE_CD;
	p.float.dip = 0.55;
	p.splash = 0.45;
	p.sounds.push('tap');
	if (!p.target) {
		const free = p.shades
			.filter((s) => s.state === 'swim' && Math.abs(s.x - p.float.x) < 420)
			.sort(
				(a, b) =>
					Math.hypot(a.x - p.float.x, (a.y - p.surface) * 0.25) -
					Math.hypot(b.x - p.float.x, (b.y - p.surface) * 0.25)
			);
		if (free[0]) {
			p.target = free[0];
			p.target.state = 'come';
			p.nibbles = 0;
		}
	}
	if (p.target) {
		p.target.x += (p.float.x - p.target.x) * 0.35;
		p.target.y += (hookY(p) - p.target.y) * 0.35;
	}
	p.next = Math.min(p.next, p.clock + 0.18 + rand() * 0.15);
	return 'lured';
}

export function tick(p: Pond, dt: number, held: boolean, rand = Math.random) {
	p.clock += dt;
	p.jiggleCd = Math.max(0, p.jiggleCd - dt);
	p.float.dip = Math.max(0, p.float.dip - dt * 3.2);
	p.splash = Math.max(0, p.splash - dt);
	for (const s of p.shades) swim(p, s, dt);
	p.shades = p.shades.filter((s) => s === p.target || (s.x > NEAR - 260 && s.x < FAR + 260));
	while (p.shades.length < SHOAL) p.shades.push(spawn(p, rand));

	if (p.phase === 'charge') {
		const turn = (p.clock / 0.95) % 2;
		p.power = turn < 1 ? turn : 2 - turn;
	} else if (p.phase === 'fly') {
		const k = Math.min(1, p.clock / 0.62);
		p.float.x = p.float.from + (p.float.to - p.float.from) * k;
		p.float.y = p.surface - 130 * (1 - k) - Math.sin(k * Math.PI) * 120;
		if (k >= 1) {
			p.phase = 'wait';
			p.clock = 0;
			p.next = 0.5;
			p.float.y = p.surface;
			p.splash = 0.5;
			p.sounds.push('splash');
		}
	} else if (p.phase === 'wait') wait(p, rand);
	else if (p.phase === 'bite') {
		if (p.target) p.target.bob += dt * 9;
		if (p.clock > biteWindow(p)) {
			p.out = p.target ? { kind: 'missed', one: p.target.one } : { kind: 'empty' };
			scare(p);
			back(p);
		}
	} else if (p.phase === 'fight' && p.fight && p.target) {
		pull(p.fight, dt, held, rand);
		const s = p.target;
		const goal = PIER + 90 + (p.float.to - PIER - 90) * (1 - Math.max(0, p.fight.line)) + Math.sin(p.fight.t * 5) * 14;
		s.dir = goal > s.x ? 1 : -1;
		s.x += (goal - s.x) * Math.min(1, dt * 4);
		s.y = p.surface + 40 + (1 - p.fight.fish) * 170;
		p.float.x = s.x;
		if (!p.fight.on && p.splash <= 0) p.splash = 0.4;
		if (p.fight.over) {
			const { over, perfect, chest } = p.fight;
			p.out = over === 'caught' ? { kind: 'caught', one: s.one, perfect, chest: !!chest && chest.got >= 1 } : { kind: 'lost', one: s.one };
			if (over === 'caught') p.shades = p.shades.filter((x) => x !== s);
			else scare(p);
			back(p);
		}
	}
}

export const biteWindow = (p: Pond) => 1.05 - (p.target?.one.species.rarity ?? 0) * 0.08;

function wait(p: Pond, rand: () => number) {
	const haste = p.scene.weather === 'storm' || p.scene.tide === 'storm' ? 0.6 : 1;
	if (!p.target) {
		if (p.clock < p.next) return;
		// the one closest to the float comes; the far ones take longer to notice
		const free = p.shades.filter((s) => s.state === 'swim' && Math.abs(s.x - p.float.x) < 130 + p.clock * 110);
		free.sort((a, b) => Math.hypot(a.x - p.float.x, (a.y - p.surface) * 0.25) - Math.hypot(b.x - p.float.x, (b.y - p.surface) * 0.25));
		// a better bait calls someone of its own, unless what is here is the rarer one
		if (p.scene.bait !== 'worm') {
			const called = spawn(p, rand);
			called.one = hatch(p.scene, rand);
			if (!free.length || called.one.species.rarity > free[0].one.species.rarity || called.one.shiny) {
				called.x = p.float.x + (rand() < 0.5 ? -340 : 340);
				p.shades.push(called);
				free.unshift(called);
			}
		}
		if (!free.length) return;
		p.target = free[0];
		p.target.state = 'come';
		p.nibbles = 0;
		return;
	}
	if (Math.hypot(p.target.x - p.float.x, p.target.y - hookY(p)) > 26) {
		p.next = p.clock + (0.35 + rand() * 0.5) * haste;
		return;
	}
	if (p.clock < p.next) return;
	p.nibbles++;
	if (p.nibbles > 1 && rand() < 0.3 + p.nibbles * 0.18) {
		p.phase = 'bite';
		p.clock = 0;
		p.float.dip = 1;
		p.splash = 0.6;
		p.sounds.push('bite');
	} else {
		p.float.dip = 0.45;
		p.next = p.clock + (0.45 + rand() * 0.75) * haste;
		p.sounds.push('nibble');
	}
}

export const hookY = (p: Pond) => p.surface + 105;

function swim(p: Pond, s: Shade, dt: number) {
	s.seen += dt;
	s.bob += dt;
	if (s.state === 'come') {
		const dx = p.float.x - s.x;
		const dy = hookY(p) - s.y;
		const d = Math.hypot(dx, dy) || 1;
		const v = Math.min(260, 70 + d * 1.4);
		if (Math.abs(dx) > 20) s.dir = dx > 0 ? 1 : -1;
		if (d > 14) {
			s.x += (dx / d) * v * dt;
			s.y += (dy / d) * v * dt;
		}
		return;
	}
	if (s.state === 'flee') {
		s.x += s.dir * 420 * dt;
		s.y += 60 * dt;
		return;
	}
	s.stay -= dt;
	s.x += s.dir * s.speed * dt * (s.stay < 0 ? 3 : 1);
	s.y += Math.sin(s.bob * 0.9) * 7 * dt;
	if (s.stay > 0) {
		if (s.x < NEAR) s.dir = 1;
		else if (s.x > FAR) s.dir = -1;
	}
}
