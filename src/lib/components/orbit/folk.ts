/**
 * The people of 星港建设: who is about strolls, goes to use what stands there (acts.ts), meets others,
 * sleeps at night, and goes where one sends them. All reckoned here, second by second, with no model
 * asked and no DOM; base-draw.ts paints what this says.
 */
import { acts, type Act, type Seat } from './acts';
import { cellsOf, gridOf, type Item } from './base-data';
import { canBuild, type Cell, cellKey, CITY_SIZE, CITY_X, type Ground, isWay, LOT_AT, type LotId, originOf, pathTo, SIDES } from './ground';

/** something that can be used: an item of one's own, or a house of the city */
export interface Spot {
	key: string;
	kind: string;
	cells: Cell[];
	item?: Item;
	lot?: LotId;
}
export const lotKind = (id: LotId) => `city-${id}`;
export const actOf = (kind: string): Act | undefined => acts[kind];
export const spotKey = (item: Item) => `${item.kind}@${item.x}.${item.y}`;

/** Everything usable on the ground, in the order it was put there. */
export function spotsOf(items: readonly Item[], g: Ground, city: boolean): Spot[] {
	const own = items.filter((i) => i.kind !== 'road' && actOf(i.kind)).map((item) => ({ key: spotKey(item), kind: item.kind, cells: cellsOf(item), item }));
	if (!city) return own;
	const houses = Object.entries(LOT_AT).filter(([block]) => g.land.has(block)).map(([block, lot]) => {
		const o = originOf(block);
		return { key: lotKind(lot), kind: lotKind(lot), lot, cells: Array.from({ length: 9 }, (_, i) => ({ x: o.x + (i % 3), y: o.y + Math.floor(i / 3) })) };
	});
	return [...own, ...houses];
}

/** What it costs to step on a cell: 0 cannot, 1 on a road, 2 elsewhere. */
export function stepper(items: readonly Item[], g: Ground) {
	const grid = gridOf(items);
	return (x: number, y: number): number => {
		const item = grid.get(cellKey(x, y));
		if (item) return item.kind === 'road' ? 1 : acts[item.kind]?.through ? 2 : 0;
		return isWay(g, x, y) ? 1 : canBuild(g, x, y) ? 2 : 0;
	};
}

/** The cells one may stand on to use a spot. */
export function doorsOf(spot: Spot, step: (x: number, y: number) => number): Cell[] {
	const mine = new Set(spot.cells.map((c) => cellKey(c.x, c.y)));
	const out = new Map<number, Cell>();
	for (const c of spot.cells) {
		if (acts[spot.kind]?.through) out.set(cellKey(c.x, c.y), c);
		for (const [dx, dy] of SIDES) {
			const key = cellKey(c.x + dx, c.y + dy);
			if (c.x + dx >= 0 && c.y + dy >= 0 && !mine.has(key) && step(c.x + dx, c.y + dy)) out.set(key, { x: c.x + dx, y: c.y + dy });
		}
	}
	return [...out.values()];
}

export interface Walker {
	who: number;
	x: number;
	y: number;
	/** the cells still to walk */
	path: Cell[];
	left: boolean;
	/** seconds of standing about */
	rest: number;
	hop: number;
	/** on the way there (`on` false) or using it */
	use: { spot: Spot; seat: number; on: boolean; t: number; secs: number; sent: boolean } | null;
	/** talking with another */
	talk: { who: number; t: number } | null;
	/** a little sign over the head */
	mood: { sign: string; left: number } | null;
	/** the last things used: something else comes next */
	past: string[];
}
export interface Pet {
	x: number;
	y: number;
	left: boolean;
	moving: boolean;
	hop: number;
}

/** how lively they are: seconds of rest, and how often one goes to use something */
export const LIVES = { calm: { rest: 2.2, use: 0.3 }, usual: { rest: 1, use: 0.55 }, busy: { rest: 0.4, use: 0.8 } } as const;
export type Life = keyof typeof LIVES;

export interface World {
	items: readonly Item[];
	ground: Ground;
	/** whether the city is there to walk to */
	city: boolean;
	night: boolean;
	life: Life;
	/** active project buildings (`city-<lot>`) with recent work or open suggestions draw extra visits */
	hotLots?: ReadonlySet<string>;
}
export type FolkEvent = { type: 'use' | 'done'; who: number; spot: Spot; sent: boolean };

const SPEED = 1.15;
const SIGNS = ['♪', '♥', '…', '!', '★'];

export class Folk {
	walkers: Walker[] = [];
	spots: Spot[] = [];
	pet: Pet | null = null;
	/** whose pet it is */
	master = -1;
	private world: World = { items: [], ground: { size: 0, land: new Set(), bridge: { y: 0, from: 0, to: 0 } }, city: false, night: false, life: 'usual' };
	private step: (x: number, y: number) => number = () => 0;
	constructor(
		private tell: (e: FolkEvent) => void = () => {},
		private rand: () => number = Math.random
	) {}

	set(world: World) {
		this.world = world;
		this.step = stepper(world.items, world.ground);
		this.spots = spotsOf(world.items, world.ground, world.city);
		const there = new Map(this.spots.map((s) => [s.key, s]));
		for (const w of this.walkers) {
			if (w.use) {
				const spot = there.get(w.use.spot.key);
				// what one used was moved or put away: up, and on with something else
				if (spot) w.use.spot = spot;
				else this.leave(w, 1);
			}
			if (!this.can(w)) this.place(w);
			else if (w.path.some((c) => !this.step(c.x, c.y))) {
				w.path = [];
				if (w.use && !w.use.on) this.leave(w, 1);
			}
		}
	}
	private can = (c: Cell) => this.step(Math.round(c.x), Math.round(c.y)) > 0;
	/** where one may turn up: on a road if there is any, of the deck or of the city */
	private free(city = false): Cell[] {
		const { size } = this.world.ground;
		const cells: Cell[] = [];
		const roads: Cell[] = [];
		const [from, to, tall] = city ? [CITY_X, CITY_X + CITY_SIZE, CITY_SIZE] : [0, size, size];
		for (let y = 0; y < tall; y++)
			for (let x = from; x < to; x++) {
				const cost = this.step(x, y);
				if (cost) (cost === 1 ? roads : cells).push({ x, y });
			}
		return roads.length ? roads : cells;
	}
	private place(w: Walker, by?: Spot) {
		const doors = by ? doorsOf(by, this.step) : [];
		const spots = doors.length ? doors : this.free(this.world.city && this.rand() < 0.4);
		const at = spots[Math.floor(this.rand() * spots.length)];
		if (at) Object.assign(w, at);
		w.path = [];
		w.use = w.talk = null;
	}
	/** Who is about now. Those who come stand on a road, or beside `by` (the dock they landed on);
	 * those who go are gone (their ship flies). */
	people(list: readonly number[], by?: Spot) {
		const old = new Map(this.walkers.map((w) => [w.who, w]));
		const open = this.free().length > 0;
		this.walkers = open
			? list.map((who) => {
					const had = old.get(who);
					if (had) return had;
					const w: Walker = { who, x: 0, y: 0, path: [], left: false, rest: 0.6 + (who % 5) * 0.9, hop: 0, use: null, talk: null, mood: null, past: [] };
					this.place(w, by);
					return w;
				})
			: [];
		for (const w of this.walkers) if (w.talk && !this.walkers.some((o) => o.who === w.talk!.who)) w.talk = null;
	}
	own(master: number, has: boolean) {
		this.master = master;
		if (!has) this.pet = null;
		else if (!this.pet) {
			const w = this.walkers.find((o) => o.who === master) ?? this.walkers[0];
			if (w) this.pet = { x: w.x, y: w.y, left: false, moving: false, hop: 0 };
		}
	}

	// ---- what can be used, and by whom ----
	taken = (key: string, but = -1) => new Set(this.walkers.filter((w) => w.use?.spot.key === key && w.who !== but).map((w) => w.use!.seat));
	/** the first seat that is free, -1 when all are taken */
	seatFor(spot: Spot, who = -1): number {
		const taken = this.taken(spot.key, who);
		return (actOf(spot.kind)?.seats ?? []).findIndex((_, i) => !taken.has(i));
	}
	private leave(w: Walker, rest: number) {
		w.use = null;
		w.rest = rest;
	}
	/** Whether one who is sent finds a seat: those who went by themselves make room. */
	room = (spot: Spot, who = -1) => this.seatFor(spot, who) >= 0 || this.walkers.some((w) => w.use?.spot.key === spot.key && !w.use.sent);
	/** Sets out to use a spot. False when it is full, or no way leads there. */
	go(w: Walker, spot: Spot, sent = false): boolean {
		const act = actOf(spot.kind);
		let seat = this.seatFor(spot, w.who);
		const guest = seat < 0 && sent ? this.walkers.find((o) => o.use?.spot.key === spot.key && !o.use.sent) : undefined;
		if (guest) seat = guest.use!.seat;
		if (!act || seat < 0) return false;
		// the ground beside it is shared out: nobody stands in another
		const used = new Set(this.walkers.filter((o) => o !== w && o.use?.spot.key === spot.key).map((o) => cellKey(Math.round(o.path.at(-1)?.x ?? o.x), Math.round(o.path.at(-1)?.y ?? o.y))));
		const doors = doorsOf(spot, this.step);
		const open = doors.filter((c) => !used.has(cellKey(c.x, c.y)));
		const path = pathTo(this.step, { x: Math.round(w.x), y: Math.round(w.y) }, new Set((open.length ? open : doors).map((c) => cellKey(c.x, c.y))));
		if (!path) return false;
		if (guest) {
			guest.path = [];
			this.leave(guest, 1);
		}
		this.hush(w);
		w.path = path;
		w.rest = 0;
		w.use = { spot, seat, on: false, t: 0, secs: act.secs * (0.8 + this.rand() * 0.5), sent };
		return true;
	}
	/** The one who is nearest and has nothing better to do comes over; null when nobody can. */
	call(spot: Spot): Walker | null {
		const near = (w: Walker) => Math.hypot(w.x - spot.cells[0].x, w.y - spot.cells[0].y) + (w.use?.sent ? 1000 : w.use ? 20 : 0);
		for (const w of [...this.walkers].sort((a, b) => near(a) - near(b))) {
			if (w.use?.spot.key === spot.key) continue;
			if (this.go(w, spot, true)) return w;
		}
		// nobody else is about: then it is for the one who is there
		const there = this.walkers.find((w) => w.use?.spot.key === spot.key && !w.use.sent);
		if (!there?.use) return null;
		there.use.sent = true;
		if (there.use.on) this.tell({ type: 'use', who: there.who, spot, sent: true });
		return there;
	}
	private hush(w: Walker) {
		const other = w.talk && this.walkers.find((o) => o.who === w.talk!.who);
		if (other) other.talk = null;
		w.talk = null;
	}
	cheer(who: number, sign = '♥') {
		const w = this.walkers.find((o) => o.who === who);
		if (!w) return;
		w.hop = 0.7;
		w.mood = { sign, left: 1.6 };
	}

	// ---- what comes next ----
	private plan(w: Walker) {
		const { night, life } = this.world;
		if (this.rand() < LIVES[life].use && this.pick(w)) return;
		// somebody stands close by with nothing to do: a word
		const other = this.walkers.find((o) => o !== w && !o.use && !o.talk && !o.path.length && Math.hypot(o.x - w.x, o.y - w.y) < 2.3);
		if (other && this.rand() < 0.6) {
			w.talk = { who: other.who, t: 0 };
			other.talk = { who: w.who, t: 0 };
			w.left = other.x - w.x - (other.y - w.y) < 0;
			other.left = !w.left;
			return;
		}
		const reach = night ? 3 : 6;
		for (let tries = 0; tries < 8; tries++) {
			const to = { x: Math.round(w.x + (this.rand() - 0.5) * 2 * reach), y: Math.round(w.y + (this.rand() - 0.5) * 2 * reach) };
			const cost = to.x >= 0 && to.y >= 0 ? this.step(to.x, to.y) : 0;
			// roads are there to be walked on
			if (!cost || (cost === 2 && this.rand() < 0.65)) continue;
			const path = pathTo(this.step, { x: Math.round(w.x), y: Math.round(w.y) }, new Set([cellKey(to.x, to.y)]));
			if (!path?.length || path.length > reach * 3) continue;
			w.path = path;
			return;
		}
		w.rest = 1 + this.rand() * 2;
	}
	private pick(w: Walker): boolean {
		const { night } = this.world;
		const rows = this.spots
			.map((spot) => {
				const act = actOf(spot.kind)!;
				const far = Math.hypot(w.x - spot.cells[0].x, w.y - spot.cells[0].y);
				// each has things of its own that it likes better
				const liking = 0.6 + (((w.who + 3) * 37 + spot.kind.length * 11 + spot.kind.charCodeAt(0)) % 10) / 9;
				// one that plays draws others, and twenty lamps are not twenty times the fun of a swing
				const draw = act.seats.length > 2 && this.taken(spot.key).size ? 1.8 : 1;
				const hot = this.world.hotLots?.has(spot.kind) ? 1.75 : 1;
				const dull = act.secs < 8 ? 0.35 : 1;
				return { spot, w: w.past.includes(spot.kind) ? 0 : ((liking * draw * hot * dull * (night ? (act.night ?? 0.8) : 1)) / (3 + far)) };
			})
			.filter((r) => r.w > 0);
		for (let tries = 0; tries < 3 && rows.length; tries++) {
			let at = this.rand() * rows.reduce((sum, r) => sum + r.w, 0);
			const i = Math.max(0, rows.findIndex((r) => (at -= r.w) < 0));
			if (this.go(w, rows[i].spot)) return true;
			rows.splice(i, 1);
		}
		return false;
	}

	tick(dt: number) {
		const { life } = this.world;
		for (const w of this.walkers) {
			w.hop = Math.max(0, w.hop - dt);
			if (w.mood && (w.mood.left -= dt) <= 0) w.mood = null;
			// one who stands at the door already has no way to go, and arrives all the same
			if (w.path.length || (w.use && !w.use.on)) {
				this.walk(w, dt * (w.use?.sent ? 1.9 : 1));
				if (!w.path.length) this.arrive(w);
				continue;
			}
			if (w.use?.on) {
				w.use.t += dt;
				if (w.use.t < w.use.secs) continue;
				const { spot, sent } = w.use;
				w.past = [spot.kind, ...w.past].slice(0, 3);
				this.leave(w, (1 + this.rand() * 2) * LIVES[life].rest);
				w.mood = { sign: '♥', left: 1.4 };
				this.tell({ type: 'done', who: w.who, spot, sent });
				continue;
			}
			if (w.talk) {
				w.talk.t += dt;
				if (!w.mood && this.rand() < dt * 0.9) w.mood = { sign: SIGNS[Math.floor(this.rand() * SIGNS.length)], left: 1.3 };
				if (w.talk.t > 6) {
					this.hush(w);
					w.rest = 0.4;
				}
				continue;
			}
			w.rest -= dt;
			if (w.rest <= 0) this.plan(w);
		}
		this.follow(dt);
	}
	private walk(w: { x: number; y: number; path: Cell[]; left: boolean }, dt: number) {
		let go = SPEED * dt;
		while (go > 0 && w.path.length) {
			const to = w.path[0];
			const dx = to.x - w.x;
			const dy = to.y - w.y;
			const d = Math.hypot(dx, dy);
			if (Math.abs(dx - dy) > 0.01) w.left = dx - dy < 0;
			if (d <= go) {
				w.x = to.x;
				w.y = to.y;
				w.path.shift();
				go -= d;
			} else {
				w.x += (dx / d) * go;
				w.y += (dy / d) * go;
				go = 0;
			}
		}
	}
	private arrive(w: Walker) {
		if (!w.use) {
			w.rest = (this.world.night ? 4 : 1.2) * (0.5 + this.rand()) * LIVES[this.world.life].rest;
			return;
		}
		w.use.on = true;
		w.use.t = 0;
		const c = centreOf(w.use.spot);
		w.left = c.x - w.x - 0.5 - (c.y - w.y - 0.5) < 0;
		this.tell({ type: 'use', who: w.who, spot: w.use.spot, sent: w.use.sent });
	}
	/** The pet keeps a step behind its master, and waits beside what the master uses. */
	private follow(dt: number) {
		const pet = this.pet;
		const m = this.walkers.find((w) => w.who === this.master) ?? this.walkers[0];
		if (!pet || !m) return;
		pet.hop = Math.max(0, pet.hop - dt);
		const dx = m.x - pet.x;
		const dy = m.y - pet.y;
		const d = Math.hypot(dx, dy);
		pet.moving = d > 0.75;
		if (!pet.moving) return;
		// a master who flew in from elsewhere is not run after across the sky
		if (d > 9) return void Object.assign(pet, { x: m.x, y: m.y });
		const go = Math.min(d - 0.7, SPEED * (d > 2 ? 2.4 : 1.3) * dt);
		pet.x += (dx / d) * go;
		pet.y += (dy / d) * go;
		if (Math.abs(dx - dy) > 0.05) pet.left = dx - dy < 0;
	}
}

export function centreOf(spot: Spot): Cell {
	const n = Math.round(Math.sqrt(spot.cells.length));
	return { x: spot.cells[0].x + n / 2, y: spot.cells[0].y + n / 2 };
}
export const seatOf = (w: Walker): Seat | undefined => (w.use ? actOf(w.use.spot.kind)?.seats[w.use.seat] : undefined);
