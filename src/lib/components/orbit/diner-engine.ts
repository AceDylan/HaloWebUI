/** One evening at 星海餐厅: guests sit down, order, wait; dishes cook, burn, are carried out. */
import { pickWeighted, seeded } from './rand';
import { chefSeconds, CREW_GUEST, dishOf, guests, skillOf, stoves, waiterSeconds, type Night, type Stove } from './diner-data';

export interface Setup {
	seed: number;
	menu: string[];
	seats: number;
	/** how many each stove holds */
	slots: [number, number, number, number];
	/** speeds: 1 is plain */
	fire: number;
	patience: number;
	chef: number;
	waiter: number;
	/** all the factors on a price that do not depend on the guest */
	price: number;
	mastery: Record<string, number>;
	crowd: Stove;
	tip: number;
	/** crew who finished real tasks today, by index */
	crew: number[];
	/** how this evening goes, how fast guests come, and how often the choosy ones */
	night?: Night;
	pace?: number;
	vip?: number;
}
export interface Sitting {
	id: number;
	guest: number;
	seat: number;
	order: Array<{ dish: string; done: boolean }>;
	left: number;
	patience: number;
	paid: number;
	/** leaving: seconds until the chair is free; happy or not */
	bye: number;
	happy: boolean;
}
export interface Pan {
	id: number;
	stove: Stove;
	dish: string;
	/** 0…1 while cooking; past 1 it is ready */
	done: number;
	/** seconds since ready */
	stood: number;
	burnt: boolean;
}
export type Note = { kind: 'serve' | 'pay' | 'leave' | 'burn'; seat: number; text: string; life: number };
export interface Evening {
	setup: Setup;
	t: number;
	over: boolean;
	next: number;
	sittings: Sitting[];
	pans: Pan[];
	coins: number;
	served: number;
	happy: number;
	lost: number;
	burnt: number;
	combo: number;
	bestCombo: number;
	comboLeft: number;
	/** 满堂红 Fever remaining seconds (triggered every FEVER_AT combo) */
	fever: number;
	fevers: number;
	/** Prompt-service thank-you tips from real-work crew guests (capped per evening) */
	crewTips: { shards: number; shrimp: number; count: number };
	plates: Record<string, number>;
	met: Record<number, number>;
	chefIn: number;
	waiterIn: number;
	notes: Note[];
	sounds: string[];
	rand: () => number;
	ids: number;
}
export const OPEN_SECONDS = 100;
export const BURN_AFTER = 9;
export const FEVER_AT = 6;
export const FEVER_SECONDS = 10;
export const CREW_TIP_CAP = 2;
const COMBO_SECONDS = 5;

export const start = (setup: Setup): Evening => ({
	setup,
	t: 0,
	over: false,
	next: 0.6,
	sittings: [],
	pans: [],
	coins: 0,
	served: 0,
	happy: 0,
	lost: 0,
	burnt: 0,
	combo: 0,
	bestCombo: 0,
	comboLeft: 0,
	fever: 0,
	fevers: 0,
	crewTips: { shards: 0, shrimp: 0, count: 0 },
	plates: {},
	met: {},
	chefIn: 3,
	waiterIn: 2,
	notes: [],
	sounds: [],
	rand: seeded(setup.seed),
	ids: 1
});

function sitDown(e: Evening) {
	const { setup, rand } = e;
	const taken = new Set(e.sittings.map((s) => s.seat));
	const free = Array.from({ length: setup.seats }, (_, i) => i).filter((i) => !taken.has(i));
	if (!free.length) return;
	const here = new Set(e.sittings.map((s) => s.guest));
	const crew = setup.crew.map((c) => CREW_GUEST + c).filter((c) => !e.met[c] && !here.has(c));
	let guest: number;
	if (crew.length && e.t > 12 && rand() < 0.3) guest = crew[0];
	else {
		const all = guests.map((_, i) => i).filter((i) => !here.has(i) && (!guests[i].needs || setup.menu.includes(guests[i].needs!)));
		guest = pickWeighted(all, (i) => (guests[i].needs ? 0.45 * (1 + (setup.vip ?? 0) * 0.12) : 1), rand);
	}
	const who = guests[guest];
	const n = guest >= CREW_GUEST ? 2 : who.needs ? 2 + (rand() < 0.4 ? 1 : 0) : rand() < 0.28 + e.t / 260 ? 2 : 1;
	const order = Array.from({ length: n }, (_, i) => {
		const dish = i === 0 && who?.needs ? who.needs : pickWeighted(setup.menu, (d) => (dishOf(d).stove === who?.likes ? 2.2 : 1), rand);
		return { dish, done: false };
	});
	const patience = (guest >= CREW_GUEST ? 40 : who.patience) * setup.patience * (1 - Math.min(0.25, e.t / 500)) + (n - 1) * 7;
	e.sittings.push({ id: e.ids++, guest, seat: free[Math.floor(rand() * free.length)], order, left: patience, patience, paid: 0, bye: 0, happy: true });
	e.met[guest] = (e.met[guest] ?? 0) + 1;
	e.sounds.push('nibble');
}

/** Put a dish on. False when its stove is full. */
export function cook(e: Evening, dish: string): boolean {
	const { stove } = dishOf(dish);
	if (e.over || e.pans.filter((p) => p.stove === stove).length >= e.setup.slots[stove]) return false;
	e.pans.push({ id: e.ids++, stove, dish, done: 0, stood: 0, burnt: false });
	e.sounds.push('tap');
	return true;
}
/** Who waits for this dish, the most impatient first. */
export const wantsOf = (e: Evening, dish: string) =>
	e.sittings.filter((s) => !s.bye && s.order.some((o) => o.dish === dish && !o.done)).sort((a, b) => a.left - b.left);

export function carry(e: Evening, pan: Pan): 'served' | 'none' | 'raw' | 'thrown' {
	if (pan.burnt) {
		e.pans = e.pans.filter((p) => p !== pan);
		e.sounds.push('no');
		return 'thrown';
	}
	if (pan.done < 1) return 'raw';
	const sitting = wantsOf(e, pan.dish)[0];
	if (!sitting) return 'none';
	e.pans = e.pans.filter((p) => p !== pan);
	serve(e, sitting, pan.dish);
	return 'served';
}
function serve(e: Evening, s: Sitting, dish: string) {
	const { setup } = e;
	const d = dishOf(dish);
	const line = s.order.find((o) => o.dish === dish && !o.done)!;
	line.done = true;
	e.combo = e.comboLeft > 0 ? e.combo + 1 : 1;
	e.comboLeft = setup.night?.combo ?? COMBO_SECONDS;
	e.bestCombo = Math.max(e.bestCombo, e.combo);
	if (e.combo > 0 && e.combo % FEVER_AT === 0) {
		e.fever = FEVER_SECONDS;
		e.fevers++;
		e.sounds.push('ult');
		e.notes.push({ kind: 'serve', seat: s.seat, text: '满堂红！', life: 1.4 });
	}
	const who = guests[s.guest];
	const taste = (d.stove === setup.crowd ? 1.5 : 1) * (who?.likes === d.stove ? 1.2 : 1);
	const cheer = 1 + (s.left / s.patience) * 0.4 * (who?.tip ?? 2) * setup.tip;
	const feverMul = e.fever > 0 ? 1.3 : 1;
	const coins = Math.round(d.price * setup.price * feverMul * (1 + skillOf(setup.mastery[dish] ?? 0)) * taste * cheer * (1 + Math.min(e.combo - 1, setup.night?.run ? 25 : 10) * (setup.night?.run ?? 0.04)) * (setup.night?.stove === d.stove ? 2.5 : 1) * (s.guest >= CREW_GUEST ? 1.6 : 1));
	s.paid += coins;
	e.coins += coins;
	e.served++;
	e.plates[dish] = (e.plates[dish] ?? 0) + 1;
	s.left = Math.min(s.patience, s.left + 4);
	e.notes.push({ kind: 'serve', seat: s.seat, text: `+${coins}`, life: 1.1 });
	e.sounds.push(e.combo > 2 ? 'gem' : 'coin');
	if (s.order.every((o) => o.done)) {
		s.bye = 1.1;
		e.happy++;
		if (s.guest >= CREW_GUEST && s.left >= s.patience * 0.45 && e.crewTips.count < CREW_TIP_CAP) {
			e.crewTips.count++;
			if (e.crewTips.count % 2 === 1) {
				e.crewTips.shards += 2;
				e.notes.push({ kind: 'pay', seat: s.seat, text: '谢礼 +2碎片', life: 1.5 });
			} else {
				e.crewTips.shrimp += 1;
				e.notes.push({ kind: 'pay', seat: s.seat, text: '谢礼 +1蓝虾', life: 1.5 });
			}
			e.sounds.push('chest');
		}
	}
}

export function step(e: Evening, dt: number) {
	if (e.over) return;
	const { setup } = e;
	e.t += dt;
	e.comboLeft = Math.max(0, e.comboLeft - dt);
	if (!e.comboLeft) e.combo = 0;
	e.fever = Math.max(0, e.fever - dt);
	for (const n of e.notes) n.life -= dt;
	e.notes = e.notes.filter((n) => n.life > 0);

	e.next -= dt;
	if (e.next <= 0 && e.t < OPEN_SECONDS) {
		sitDown(e);
		e.next = Math.max(2.4, 6.2 - e.t / 32 - setup.seats * 0.25) * (0.75 + e.rand() * 0.5) / (setup.pace ?? 1);
	}
	for (const s of e.sittings) {
		if (s.bye) {
			s.bye = Math.max(0.0001, s.bye - dt);
			continue;
		}
		s.left -= dt;
		if (s.left <= 0) {
			s.bye = 0.9;
			s.happy = false;
			e.lost++;
			e.combo = 0;
			e.notes.push({ kind: 'leave', seat: s.seat, text: '走了', life: 1 });
			e.sounds.push('no');
		}
	}
	e.sittings = e.sittings.filter((s) => !s.bye || s.bye > 0.001);

	const fireRate = setup.fire * (e.fever > 0 ? 1.35 : 1);
	for (const p of e.pans) {
		if (p.done < 1) {
			p.done += (dt * fireRate) / dishOf(p.dish).seconds;
			if (p.done >= 1) e.sounds.push('bite');
		} else if (stoves[p.stove].burns && !p.burnt && e.fever <= 0) {
			p.stood += dt;
			if (p.stood >= BURN_AFTER) {
				p.burnt = true;
				e.burnt++;
				e.sounds.push('hurt');
			}
		}
	}

	if (setup.chef) {
		e.chefIn -= dt;
		if (e.chefIn <= 0) {
			e.chefIn = setup.chef > 5 ? 0.15 : 0.4;
			const lines = e.sittings.filter((s) => !s.bye).sort((a, b) => a.left - b.left).flatMap((s) => s.order.filter((o) => !o.done).map((o) => o.dish));
			const stock: Record<string, number> = {};
			for (const p of e.pans) if (!p.burnt) stock[p.dish] = (stock[p.dish] ?? 0) + 1;
			for (const dish of lines) {
				if ((stock[dish] ?? 0) > 0) {
					stock[dish]--;
					continue;
				}
				if (cook(e, dish)) {
					e.chefIn = chefSeconds(setup.chef);
					break;
				}
			}
		}
	}
	if (setup.waiter) {
		e.waiterIn -= dt;
		if (e.waiterIn <= 0) {
			const pan = e.pans.find((p) => p.burnt || (p.done >= 1 && wantsOf(e, p.dish).length));
			if (pan) carry(e, pan);
			e.waiterIn = pan ? waiterSeconds(setup.waiter) : 0.3;
		}
	}
	if (e.t >= OPEN_SECONDS && !e.sittings.length) {
		e.over = true;
		e.sounds.push('win');
	}
}

export function settle(e: Evening) {
	const all = e.happy + e.lost;
	const part = all ? e.happy / all : 0;
	const stars = part >= 0.95 && e.burnt <= 1 ? 3 : part >= 0.75 ? 2 : part >= 0.4 ? 1 : 0;
	const coins = Math.round(e.coins * 0.55 * (1 + stars * 0.1));
	return { stars, coins, happy: e.happy, lost: e.lost };
}

/** Dishes still needed by guests whose patience has dropped below 35%. */
export function urgentDishesOf(e: Evening): Set<string> {
	const out = new Set<string>();
	for (const s of e.sittings) {
		if (s.bye || s.left >= s.patience * 0.35) continue;
		for (const o of s.order) if (!o.done) out.add(o.dish);
	}
	return out;
}

/** How many pans can be immediately carried out (ready & wanted) or cleared (burnt). */
export function readyCarryCount(e: Evening): number {
	return e.pans.filter((p) => p.burnt || (p.done >= 1 && wantsOf(e, p.dish).length > 0)).length;
}

/** One-tap rush helper: serves every ready wanted dish (most impatient guest first) and clears burnt pans. */
export function serveAllReady(e: Evening): { served: number; thrown: number } {
	let served = 0;
	let thrown = 0;
	const ready = e.pans
		.filter((p) => !p.burnt && p.done >= 1)
		.sort((a, b) => (wantsOf(e, a.dish)[0]?.left ?? Infinity) - (wantsOf(e, b.dish)[0]?.left ?? Infinity));
	for (const pan of ready) {
		if (!e.pans.includes(pan)) continue;
		if (carry(e, pan) === 'served') served++;
	}
	for (const pan of [...e.pans]) {
		if (pan.burnt && carry(e, pan) === 'thrown') thrown++;
	}
	return { served, thrown };
}
