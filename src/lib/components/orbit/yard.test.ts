// 星港建设 with 数字城区: the map, who walks where and uses what, 开荒, the wishes. And the rule that
// whatever can be put down can be used (AGENTS.md).
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { CityRows, OrbitSave } from '$lib/apis/hermes';

vi.mock('$lib/apis/hermes', () => ({}));

import { acts } from './acts';
import { arranged, buildings, decorOf, decors, fits, groundOf, incomeOf, type Item, linkedOf, readLayout, sizes, START, streetsOf, writeLayout } from './base-data';
import { buyPlot, grantWish, lots, lotsNow, openGifts, plotPrice, plotsOf, wishesOf, writeWishes } from './city-data';
import { doorsOf, Folk, type FolkEvent, spotsOf, stepper } from './folk';
import { CITY_X, cellKey, groundFor, isWay, lotAt, originOf, pathTo, plotOffers } from './ground';
import { heroes } from './heroes';
import { fleetOf } from './orbit';
import { seeded } from './rand';
import { CELLS, countStep, CRYSTAL, dayGoal, endRun, HAMMER, JELLY, keepRun, keepsake, NAMES, pieceArt, PIECES, type Run, runOf, SLIME, start, step, swap, undone, withTool } from './reclaim';
import { emptySave } from './save';
import { bookGoals, bookKinds, bookWaiting, didKey, fillWishes, nextWish, wishDone, wishTitle } from './wishes';
import { lookOf, petOut, skyOf } from './yard-look';

const art = (name: string) => existsSync(`static/static/port/${name}.webp`);
const saveWith = (n: Record<string, number>, more: Partial<OrbitSave> = {}): OrbitSave => ({ ...emptySave(), n, ...more });
const nobody = fleetOf([]);

describe('互动登记', () => {
	const kinds = [...buildings.map((b) => b.id), ...decors.map((d) => d.id), ...lots.map((l) => `city-${l.id}`)];
	it('has a way to use everything that can be put down, and nothing else', () => {
		expect(new Set(Object.keys(acts))).toEqual(new Set(kinds));
		expect(new Set(kinds).size).toBe(kinds.length);
		for (const [kind, act] of Object.entries(acts)) {
			expect(act.name, kind).toBeTruthy();
			expect(act.seats.length, kind).toBeGreaterThan(0);
			expect(act.says.length, kind).toBeGreaterThanOrEqual(3);
			expect(act.secs, kind).toBeGreaterThanOrEqual(5);
		}
	});
	it('has a picture of every thing, house and stance', () => {
		for (const d of decors) expect(art(`deco-${d.id}`), d.id).toBe(true);
		for (const l of lots) for (const tier of [1, 2, 3]) expect(art(`city-${l.id}-${tier}`), l.id).toBe(true);
		for (const h of heroes) for (const pose of ['sit', 'crouch', 'hands', 'sleep']) expect(art(`pose-${h.id}-${pose}`), `${h.id} ${pose}`).toBe(true);
		for (const part of ['wheel-stand', 'wheel-rim', 'wheel-cabin', 'swing-frame', 'swing-seat', 'windmill-tower', 'windmill-sails']) expect(art(`part-${part}`), part).toBe(true);
		for (let p = 1; p < PIECES.length; p++) expect(art(pieceArt(p)), NAMES[p]).toBe(true);
		for (const one of ['city-gift', 'city-sign', 'city-site']) expect(art(one)).toBe(true);
	});
});

describe('甲板和数字城区', () => {
	it('is one map at every size of the deck: one walks from the dock to each house', () => {
		for (const size of sizes) {
			const g = groundFor(size);
			const step_ = stepper(START, g);
			const spots = spotsOf(START, g, true);
			for (const l of lots) {
				const house = spots.find((s) => s.lot === l.id)!;
				const doors = new Set(doorsOf(house, step_).map((c) => cellKey(c.x, c.y)));
				expect(pathTo(step_, { x: 5, y: 5 }, doors), `${size} ${l.id}`).not.toBeNull();
			}
		}
	});
	it('keeps houses and roads free, and lets one build on the land between', () => {
		const g = groundFor(8);
		const at = originOf('2-2');
		expect(fits(START, { kind: 'tree', ...at }, g)).toBe(true);
		expect(fits(START, { kind: 'tree', ...originOf('1-1') }, g)).toBe(false);
		expect(lotAt(g, originOf('1-1').x, originOf('1-1').y)).toBe('tower');
		expect(isWay(g, CITY_X + 4, 5)).toBe(true);
		expect(fits(START, { kind: 'tree', x: CITY_X + 4, y: 5 }, g)).toBe(false);
		// a 2 × 2 building has room in the city too
		expect(fits(START, { kind: 'lab', ...at }, g)).toBe(true);
	});
	it('reads back what was laid out on both sides, turned round or not', () => {
		const at = originOf('2-2');
		const text = `dock@3.3 tree@${at.x}.${at.y}f tree@1.1`;
		const s = saveWith({ 'deco.tree': 2 }, { doc: { base: { v: text, at: 1 } } });
		expect(writeLayout(readLayout(s))).toBe(text);
		// land that was never bought holds nothing
		const sea = originOf('0-0');
		const off = saveWith({ 'deco.tree': 1 }, { doc: { base: { v: `dock@3.3 tree@${sea.x}.${sea.y}`, at: 1 } } });
		expect(readLayout(off)).toHaveLength(1);
		expect(readLayout({ ...off, own: ['plot.0-0'] }), 'an island one cannot reach by land is still land').toHaveLength(2);
	});
	it('knows a road laid by hand in the city from one on the deck', () => {
		const items: Item[] = [{ kind: 'road', x: 5, y: 4 }, { kind: 'road', x: CITY_X + 9, y: 9 }, { kind: 'lamp', x: CITY_X + 10, y: 9 }];
		expect([...streetsOf(items)]).toEqual([cellKey(CITY_X + 9, 9)]);
	});
	it('counts the bridge and the streets as roads', () => {
		const road: Item[] = [5, 6, 7].map((x) => ({ kind: 'road', x, y: 4 }));
		const items: Item[] = [{ kind: 'dock', x: 3, y: 3 }, ...road];
		expect([...linkedOf(items, groundFor(8))].filter((id) => id.startsWith('city-'))).toHaveLength(8);
		expect([...linkedOf(items.slice(0, 2), groundFor(8))]).toEqual(['dock']);
	});
	it('sells land from the shore outwards, each piece dearer', () => {
		const s = saveWith({ 'coin.in': 1000 });
		const g = groundOf(s);
		expect(plotOffers(g)).not.toContain('0-0');
		expect(buyPlot(s, g, '0-0')).toBe(false);
		expect(buyPlot(s, g, '2-0')).toBe(true);
		expect(s.n['coin.out']).toBe(300);
		expect(plotsOf(s)).toEqual(['2-0']);
		expect(plotPrice(1)).toBe(550);
		expect(plotOffers(groundOf(s))).toContain('1-0');
	});
	it('pays for floors, for who lives there and for how it looks; a gift is opened once', () => {
		const rows: CityRows = { tower: [117, 40, 1, 30, 2], lab: [3, 1, 1, 0, 0] };
		const s = saveWith({ 'deco.cabin': 1 });
		const floors = lotsNow(rows, s).map((l) => l.floor);
		expect(floors[0]).toBe(10);
		const bare = incomeOf(s, START, nobody, rows).city;
		const at = originOf('2-2');
		const lived = incomeOf(s, [...START, { kind: 'cabin', ...at }], nobody, rows).city;
		expect(bare.rate).toBe((floors[0] + floors[1]) * 2);
		expect(lived.pop).toBe(decorOf('cabin')!.pop);
		expect(lived.rate).toBeGreaterThan(bare.rate + 1);
		expect(incomeOf(s, START, nobody).city.rate).toBe(0);
		expect(openGifts(s, lotsNow(rows, s))).toBe(120 * 30);
		expect(openGifts(s, lotsNow(rows, s))).toBe(0);
		expect(lotsNow(rows, s).every((l) => !l.fresh)).toBe(true);
	});
	it('puts the store about so that one still gets to everything', () => {
		const g = groundFor(12);
		const kinds = decors.filter((d) => d.coins).slice(0, 30).map((d) => d.id);
		for (const city of [false, true]) {
			const out = arranged(START, kinds, g, (x) => x >= CITY_X === city);
			expect(out.length).toBeGreaterThan(START.length + 4);
			expect(new Set(out.map((i) => cellKey(i.x, i.y))).size).toBe(out.length);
			const step_ = stepper(out, g);
			for (const spot of spotsOf(out, g, true)) expect(doorsOf(spot, step_).length, spot.key).toBeGreaterThan(0);
		}
	});
});

describe('小人', () => {
	const ground = groundFor(10);
	const items: Item[] = [...START, { kind: 'swing', x: 6, y: 5 }, { kind: 'lamp', x: 6, y: 3 }, { kind: 'tent', x: 1, y: 1 }];
	const world = { items, ground, city: true, night: false, life: 'busy' as const };
	const run = (folk: Folk, seconds: number, each?: () => void) => {
		for (let t = 0; t < seconds; t += 0.1) {
			folk.tick(0.1);
			each?.();
		}
	};
	it('finds things to do by itself, never two in one seat, never off the ground', () => {
		const seen: FolkEvent[] = [];
		const folk = new Folk((e) => seen.push(e), seeded(3));
		folk.set(world);
		folk.people([0, 1, 2, 5, 8]);
		const step_ = stepper(items, ground);
		run(folk, 240, () => {
			const seats = folk.walkers.filter((w) => w.use).map((w) => `${w.use!.spot.key} ${w.use!.seat}`);
			expect(new Set(seats).size).toBe(seats.length);
			for (const w of folk.walkers) expect(step_(Math.round(w.x), Math.round(w.y))).toBeGreaterThan(0);
		});
		expect(new Set(seen.filter((e) => e.type === 'use').map((e) => e.spot.kind)).size).toBeGreaterThan(3);
	});
	it('goes where it is sent, sits down, and gets up when the thing is put away', () => {
		const seen: FolkEvent[] = [];
		const folk = new Folk((e) => seen.push(e), seeded(5));
		folk.set({ ...world, life: 'calm' });
		folk.people([0, 1, 2]);
		const swing = folk.spots.find((s) => s.kind === 'swing')!;
		expect(folk.call(swing)).not.toBeNull();
		expect(folk.go(folk.walkers.find((w) => !w.use)!, swing, true)).toBe(true);
		// two sit on it: full for the third
		expect(folk.seatFor(swing)).toBe(-1);
		run(folk, 9);
		expect(seen.filter((e) => e.type === 'use' && e.sent && e.spot.kind === 'swing').length).toBeGreaterThan(0);
		folk.set({ ...world, items: START });
		expect(folk.walkers.some((w) => w.use?.spot.kind === 'swing')).toBe(false);
	});
	it('always arrives when called, wherever it stood', () => {
		for (let seed = 1; seed < 200; seed++) {
			let came = 0;
			const folk = new Folk((e) => void (e.type === 'use' && e.sent && came++), seeded(seed));
			const now = { ...world, night: seed % 2 > 0, life: 'usual' as const };
			folk.set(now);
			folk.people([0, 1, 2]);
			run(folk, (seed % 50) / 10);
			expect(folk.call(folk.spots.find((s) => s.kind === 'swing')!)).not.toBeNull();
			for (let i = 0; i < 600 && !came; i++) {
				folk.tick(0.1);
				// a save that changes meanwhile sets the same world again
				if (i % 7 === 0) folk.set({ ...now });
			}
			expect(came, `seed ${seed}`).toBe(1);
		}
	});
	it('makes room for one who is sent, not for one who just fancies it', () => {
		const folk = new Folk(undefined, seeded(2));
		folk.set({ ...world, life: 'calm' });
		folk.people([0, 1, 2]);
		const swing = folk.spots.find((s) => s.kind === 'swing')!;
		const [a, b, c] = folk.walkers;
		expect([folk.go(a, swing), folk.go(b, swing), folk.go(c, swing)]).toEqual([true, true, false]);
		expect(folk.room(swing)).toBe(true);
		expect(folk.call(swing)).toBe(c);
		expect(folk.walkers.filter((w) => w.use?.spot.key === swing.key)).toHaveLength(2);
		expect(folk.call(swing)).not.toBeNull();
		expect(folk.room(swing)).toBe(false);
		expect(folk.call(swing)).toBeNull();
		// alone: the one who sits there already does it for you
		folk.people([c.who]);
		c.use!.sent = false;
		expect(folk.call(swing)).toBe(c);
		expect(c.use!.sent).toBe(true);
	});
	it('comes home to the dock, and its pet keeps beside it', () => {
		const folk = new Folk(undefined, seeded(7));
		folk.set(world);
		folk.people([0, 1]);
		folk.people([1], folk.spots[0]);
		folk.people([0, 1], folk.spots[0]);
		const back = folk.walkers.find((w) => w.who === 0)!;
		expect(Math.hypot(back.x - 3.5, back.y - 3.5)).toBeLessThan(2.2);
		folk.own(0, true);
		run(folk, 60);
		const m = folk.walkers.find((w) => w.who === 0)!;
		expect(Math.hypot(folk.pet!.x - m.x, folk.pet!.y - m.y)).toBeLessThan(4);
	});
	it('stands nowhere when there is no room, and comes when there is', () => {
		const full: Item[] = Array.from({ length: 64 }, (_, i) => ({ kind: 'tree', x: i % 8, y: Math.floor(i / 8) }));
		const folk = new Folk(undefined, seeded(1));
		folk.set({ ...world, items: full, ground: groundFor(8), city: false });
		folk.people([0, 1]);
		expect(folk.walkers).toHaveLength(0);
		folk.set({ ...world, items: full.slice(1), ground: groundFor(8), city: false });
		folk.people([0, 1]);
		expect(folk.walkers).toHaveLength(2);
	});
});

describe('开荒', () => {
	const bare = (b: Record<number, number>, cur = 1): Run => ({ ...start(1), b: Array.from({ length: CELLS }, (_, c) => b[c] ?? 0), cur, hold: 0 });
	it('starts with nothing merged, the same for the same day', () => {
		const goal = dayGoal('2027-01-02');
		expect(start(goal.seed, '2027-01-02')).toEqual(start(goal.seed, '2027-01-02'));
		expect(goal.piece).toBeGreaterThanOrEqual(5);
	});
	it('grows three into the next, and on while it can', () => {
		const done = step(bare({ 1: 1, 2: 1, 6: 2, 12: 2 }), 0)!;
		expect(done.events.filter((e) => e.type === 'merge')).toHaveLength(2);
		expect(done.run.b[0]).toBe(3);
		expect(done.run.coins).toBe(4);
		// a cell that is taken takes nothing
		expect(step(bare({ 0: 1 }), 0)).toBeNull();
	});
	it('makes of a crystal what fits best, a rock where nothing does; traps slimes', () => {
		expect(step(bare({ 1: 1, 2: 1, 6: 4, 12: 4 }, CRYSTAL), 0)!.run.b[0]).toBe(5);
		expect(step(bare({}, CRYSTAL), 0)!.run.b[0]).toBe(16);
		const caught = step(bare({ 0: SLIME, 1: 2 }, 3), 6)!;
		expect(caught.run.b[0]).toBe(JELLY);
		expect(step(bare({ 3: 5 }, HAMMER), 3)!.run.b[3]).toBe(0);
	});
	it('steps back with the same luck, and swaps with the saucer', () => {
		const one = start(9);
		const two = step(one, one.b.indexOf(0))!.run;
		const again = undone(two, one);
		expect(step(again, one.b.indexOf(0))!.run.b).toEqual(two.b);
		expect(swap(one)!.hold).toBe(one.cur);
		expect(withTool(one, 'hammer').cur).toBe(HAMMER);
	});
	it('is kept whole, pays once, and its finest house moves to the city', () => {
		const s = emptySave();
		const next = step(bare({ 1: 3, 2: 3, 20: 5 }, 3), 0)!;
		expect(countStep(s, next.run, next.events)).toBe(false);
		expect(runOf(s)).toEqual(next.run);
		expect(s.n['rc.made.cabin']).toBe(1);
		expect(NAMES[keepsake(next.run)]).toBe('红顶小楼');
		expect(endRun(s)).toBe('cottage');
		expect(s.n['deco.cottage']).toBe(1);
		expect(runOf(s)).toBeNull();
		expect(endRun(s)).toBe('');
		expect(s.n['rc.games']).toBe(1);
		for (const bad of ['{', '{"b":[1]}', JSON.stringify({ ...next.run, cur: 99 })]) {
			s.doc.reclaim = { v: bad, at: 9 };
			expect(runOf(s)).toBeNull();
		}
	});
	it('plays to the end: every board stops', () => {
		const rand = seeded(4);
		for (let seed = 0; seed < 12; seed++) {
			let run = start(seed);
			let turns = 0;
			while (!run.over && turns < 4000) {
				const cells = run.b.flatMap((p, c) => ((run.cur === HAMMER ? p : !p) || p === 14 || p === 15 ? [c] : []));
				const next = cells.length ? step(run, cells[Math.floor(rand() * cells.length)]) : null;
				run = next?.run ?? swap(run)!;
				turns++;
			}
			expect(run.over).toBe(true);
			const s = emptySave();
			keepRun(s, run);
			expect(s.doc.reclaim.v.length).toBeLessThan(6000);
		}
	});
});

describe('心愿、图鉴和设置', () => {
	it('wishes for three things that are not there yet, and pays once each', () => {
		const s = emptySave();
		const rand = seeded(11);
		const items: Item[] = [...START, { kind: 'swing', x: 1, y: 1 }];
		expect(fillWishes(s, items, [0, 1, 2], rand)).toBe(true);
		expect(fillWishes(s, items, [0, 1, 2], rand)).toBe(false);
		expect(wishesOf(s)).toHaveLength(3);
		for (const w of wishesOf(s)) {
			expect(wishDone(s, items, w)).toBe(false);
			expect(wishTitle(w)).not.toContain('undefined');
		}
		for (let i = 0; i < 60; i++) {
			const next = nextWish(s, items, [0, 4], rand);
			writeWishes(s, [next]);
			expect(wishesOf(s)).toEqual([next]);
		}
		const before = s.n['coin.in'] ?? 0;
		for (let i = 0; i < 5; i++) expect(grantWish(s, 0, nextWish(s, items, [0], rand), ['tree'], rand)!.gift).toBe(i === 4 ? 'tree' : '');
		expect(s.n['coin.in']).toBeGreaterThan(before);
		expect(grantWish(s, 2, nextWish(s, items, [0], rand), [])).toBeNull();
	});
	it('knows a wish that came true', () => {
		const s = saveWith({ 'rc.made.cabin': 3 });
		const wish = { a: 'lamp', b: 'bench', need: 1, base: 0, who: 0 };
		const items: Item[] = [{ kind: 'lamp', x: 1, y: 1 }, { kind: 'bench', x: 2, y: 2 }];
		expect(wishDone(s, items, { ...wish, kind: 'near' })).toBe(true);
		expect(wishDone(s, [items[0]], { ...wish, kind: 'near' })).toBe(false);
		expect(wishDone(s, items, { ...wish, kind: 'count', need: 2 })).toBe(false);
		expect(wishDone(s, items, { ...wish, kind: 'piece', a: 'cabin', base: 2 })).toBe(true);
		expect(wishDone(s, items, { ...wish, kind: 'use', base: 1 })).toBe(true);
	});
	it('gives the prizes of the book once', () => {
		const s = saveWith(Object.fromEntries(bookKinds.slice(0, 12).map((k) => [didKey(k), 1])));
		expect(bookWaiting(s)).toEqual([bookGoals[0]]);
		expect(bookWaiting({ ...s, own: ['play.10'] })).toEqual([]);
	});
	it('takes no setting it does not know', () => {
		const s = emptySave();
		expect(lookOf(s)).toEqual({ people: 1, things: 1, deck: 'cream', talk: true });
		s.pref = { 'yard.people': 'xl', 'yard.deck': 'mud', 'yard.pet': 'off', 'yard.hour': 'night', 'yard.talk': 'off' };
		expect(lookOf(s)).toEqual({ people: 1.55, things: 1, deck: 'cream', talk: false });
		expect([petOut(s), skyOf(s)]).toEqual([false, 'night']);
	});
});
