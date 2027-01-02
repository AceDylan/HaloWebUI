// The rules behind the new games of 星港, played by simple hands: each can be won, none is free,
// and what a real task brings is counted once.
import { describe, expect, it, vi } from 'vitest';
import type { HermesJob, OrbitSave, RunnerVoyage } from '$lib/apis/hermes';

vi.mock('$lib/apis/hermes', () => ({}));

import { artUrl } from './art';
import { bookOf, bookText, brew, brewable, cards, draw, kinds, meets, pictureOf, rowKey, secrets, STARTERS, themeOf, verdictsOf } from './alchemy-data';
import { charmAt, decors, fits, forgeOf, incomeOf, linkedOf, readLayout, START, waitingOf, writeLayout, type Item } from './base-data';
import { firstMark, houseRoutes, lanesOf, powerOf, roomOf, routesOf, sectorsOf, waitingAt, worthOf, wayOf } from './cargo-data';
import { dishes, menuOf, nightsOf, rushOf, upgradeCost, upgrades, worthOf as skilled } from './diner-data';
import * as diner from './diner-engine';
import { groundFor } from './ground';
import { fleetOf } from './orbit';
import { boardOf, litOf, solved, starsFor, turned } from './pipes';
import { seeded } from './rand';
import { emptySave } from './save';
import { LEVEL_MAX, members, ROUNDS, ROWS } from './squad-data';
import * as squad from './squad-engine';
import { COLS as FIELD, maps, towers } from './tower-data';
import * as tower from './tower-engine';

const saveWith = (n: Record<string, number>, more: Partial<OrbitSave> = {}): OrbitSave => ({ ...emptySave(), n, ...more });
const nobody = fleetOf([]);

describe('星港建设', () => {
	it('keeps a layout as text and drops what cannot stand there', () => {
		expect(readLayout(emptySave())).toEqual(START);
		const s = saveWith({ 'lv.aqua': 1, 'deco.tree': 1 }, { doc: { base: { v: 'dock@0.0 aqua@2.0 aqua@4.0 tree@1.1 tree@6.6 lab@4.4 tree@9.9 what@1.1', at: 1 } } });
		expect(writeLayout(readLayout(s))).toBe('dock@0.0 aqua@2.0 tree@6.6');
		expect(fits(START, { kind: 'aqua', x: 3, y: 3 }, groundFor(8))).toBe(false);
		// a dock is always there, whatever the text says
		expect(readLayout(saveWith({}, { doc: { base: { v: 'road@1.1', at: 1 } } })).some((i) => i.kind === 'dock')).toBe(true);
	});
	it('pays more by a road and among decorations, and no longer than half a day', () => {
		const s = saveWith({ 'lv.aqua': 2, 'base.at': 1000 });
		const alone: Item[] = [{ kind: 'dock', x: 0, y: 0 }, { kind: 'aqua', x: 4, y: 0 }];
		const joined = [...alone, { kind: 'road', x: 2, y: 0 }, { kind: 'road', x: 3, y: 0 }];
		expect([...linkedOf(alone)]).toEqual(['dock']);
		expect(linkedOf(joined).has('aqua')).toBe(true);
		expect(incomeOf(s, joined, nobody).rate).toBeGreaterThan(incomeOf(s, alone, nobody).rate);
		const home = alone[1];
		const [one, two] = [1, 2].map((n) => charmAt([...alone, ...Array.from({ length: n }, (_, i) => ({ kind: decors[0].id, x: 6, y: i }))], home));
		expect(two - one).toBeLessThan(one);
		expect(waitingOf(s, 10, 1000_000 + 100 * 3600_000)).toBe(120);
	});
	it('makes alloy of real tasks done since the last time only', () => {
		const trips = [10, 20, 30].map((at) => ({ id: `r${at}`, agent: 'codex', at }) as RunnerVoyage);
		expect(forgeOf(saveWith({ 'lv.forge': 3, 'forge.at': 15 }), trips)).toEqual({ tasks: 2, alloy: 6 });
		expect(forgeOf(saveWith({ 'forge.at': 15 }), trips).alloy).toBe(0);
	});
});

/** Puts towers by the road wherever there is energy, and joins equal ones. */
function defend(map: number, waves: number, seed: number, idle = false) {
	const setup: tower.Setup = { mode: 'campaign', map, seed, pilot: 1, pilotLevel: 8, waves, energy: 120, research: {} };
	const r = tower.start(setup);
	const road = tower.roadCells(map);
	const spots = Array.from({ length: FIELD * FIELD }, (_, i) => ({ x: i % FIELD, y: Math.floor(i / FIELD) }))
		.filter((c) => tower.canStand(r, c.x, c.y))
		.map((c) => ({ ...c, near: [...Array(25).keys()].filter((i) => { const [x, y] = [c.x + (i % 5) - 2, c.y + Math.floor(i / 5) - 2]; return x >= 0 && y >= 0 && x < FIELD && y < FIELD && [...road].includes(y * FIELD + x); }).length }))
		.sort((a, b) => b.near - a.near);
	const wish = ['cannon', 'laser', 'frost', 'cannon', 'rocket', 'laser', 'tesla', 'cannon'] as const;
	let n = 0;
	for (let i = 0; i < 60 * 60 * 12 && r.state === 'play'; i++) {
		if (!idle && i % 20 === 0) {
			const kind = wish[n % wish.length];
			const spot = spots.find((c) => tower.canStand(r, c.x, c.y));
			if (spot && r.energy >= towers.find((t) => t.id === kind)!.cost && r.towers.length < 26 && tower.place(r, kind, spot.x, spot.y)) n++;
			for (const a of r.towers) {
				const b = r.towers.find((t) => tower.canMerge(a, t));
				if (b) { tower.merge(r, a, b); break; }
			}
			if (r.charge >= 1) tower.skill(r);
		}
		if (r.offer) tower.choose(r, r.offer[0]);
		tower.step(r, 1 / 30);
	}
	return r;
}
describe('星际塔防', () => {
	it('is lost by looking on and held by building', () => {
		expect(defend(0, 8, 3, true).state).toBe('lost');
		const held = [1, 2, 3].map((seed) => defend(0, 8, seed));
		expect(held.filter((r) => r.state === 'won').length).toBeGreaterThanOrEqual(2);
		expect(tower.settle(held.find((r) => r.state === 'won')!).coins).toBeGreaterThan(100);
	}, 60_000);
	it('goes on from its text as if nothing had happened', () => {
		const r = tower.start({ mode: 'quick', map: 1, seed: 9, pilot: 0, pilotLevel: 1, waves: 8, energy: 200, research: {} });
		for (let y = 0, put = 0; y < FIELD && put < 3; y++) for (let x = 0; x < FIELD && put < 3; x++) if (tower.place(r, 'cannon', x, y)) put++;
		tower.callWave(r);
		for (let i = 0; i < 200; i++) tower.step(r, 1 / 30);
		const again: tower.Round = JSON.parse(JSON.stringify(r));
		for (let i = 0; i < 600; i++) for (const one of [r, again]) tower.step(one, 1 / 30);
		expect(again.foes.map((f) => [f.id, f.hp])).toEqual(r.foes.map((f) => [f.id, f.hp]));
		expect(again.energy).toBe(r.energy);
	});
	it('meets a sturdier swarm for every nest, until it is gone', () => {
		const first = (nests: number) => {
			const r = tower.start({ mode: 'quick', map: 1, seed: 9, pilot: 0, pilotLevel: 1, waves: 8, energy: 200, research: {}, nests });
			tower.callWave(r);
			for (let i = 0; i < 200 && !r.foes.length; i++) tower.step(r, 1 / 30);
			return r.foes[0].max;
		};
		expect(first(2) / first(0)).toBeCloseTo(1 + 2 * tower.NEST_HP, 5);
	});
	it('has a way through every map', () => {
		for (const [i, m] of maps.entries()) {
			expect(m.name).toBeTruthy();
			expect(tower.roadLength(i, 0)).toBeGreaterThan(6);
			expect(m.rocks.filter(([x, y]) => tower.roadCells(i).has(y * FIELD + x)), m.name).toEqual([]);
		}
	});
	it('counts mergeable tower pairs and merges highest-level pair in one tap', () => {
		const r = tower.start({ mode: 'quick', map: 0, seed: 3, pilot: 0, pilotLevel: 1, waves: 8, energy: 999, research: {} });
		const spots: Array<[number, number]> = [];
		for (let y = 0; y < FIELD && spots.length < 4; y++) {
			for (let x = 0; x < FIELD && spots.length < 4; x++) {
				if (tower.canStand(r, x, y)) spots.push([x, y]);
			}
		}
		const a = tower.place(r, 'cannon', spots[0][0], spots[0][1])!;
		const b = tower.place(r, 'cannon', spots[1][0], spots[1][1])!;
		const c = tower.place(r, 'laser', spots[2][0], spots[2][1])!;
		const d = tower.place(r, 'laser', spots[3][0], spots[3][1])!;
		c.lv = 2;
		d.lv = 2;
		expect(tower.mergePartnerOf(r, a)).toBe(b);
		expect(tower.mergePairsCount(r)).toBe(2);
		// mergeBestPair upgrades the higher-level Lv.2 laser pair first -> Lv.3
		const first = tower.mergeBestPair(r);
		expect(first?.k).toBe('laser');
		expect(first?.lv).toBe(3);
		expect(tower.mergePairsCount(r)).toBe(1);
		const second = tower.mergeBestPair(r);
		expect(second?.k).toBe('cannon');
		expect(second?.lv).toBe(2);
		expect(tower.mergeBestPair(r)).toBeNull();
	});
});

describe('星海餐厅', () => {
	const setup = (more: Partial<diner.Setup> = {}): diner.Setup => ({ seed: 5, menu: menuOf(emptySave()), seats: 4, slots: [2, 1, 1, 1], fire: 1, patience: 1, chef: 0, waiter: 0, price: 1, mastery: {}, crowd: 0, tip: 0, crew: [], ...more });
	function evening(e: diner.Evening, works: boolean) {
		for (let i = 0; i < 30 * 400 && !e.over; i++) {
			if (works && i % 10 === 0) {
				for (const s of e.sittings) if (!s.bye) for (const o of s.order) if (!o.done && !e.pans.some((p) => p.dish === o.dish)) diner.cook(e, o.dish);
				for (const p of [...e.pans]) if (p.done >= 1) diner.carry(e, p);
			}
			diner.step(e, 1 / 30);
		}
		return e;
	}
	it('opens with a menu that needs no fish, and pays those who cook', () => {
		expect(menuOf(emptySave()).length).toBeGreaterThanOrEqual(2);
		const busy = evening(diner.start(setup()), true);
		const lazy = evening(diner.start(setup()), false);
		expect(busy.over && lazy.over).toBe(true);
		expect(busy.served).toBeGreaterThan(8);
		expect(busy.coins).toBeGreaterThan(60);
		expect(lazy.coins).toBe(0);
	});
	it('gives the night market room to grow: a full kitchen is easy at first and hard at the end', () => {
		const at = (level: number, staff: number, seed: number) => {
			const hard = rushOf(level);
			const e = evening(diner.start(setup({ seed, menu: dishes.slice(0, 6).map((d) => d.id), seats: 4 + Math.min(4, staff / 3), slots: [3, 3, 3, 3], chef: staff, waiter: staff, fire: 1 + skilled(staff) * 0.08, patience: (1 + skilled(staff) * 0.08) * hard.patience, pace: hard.pace, price: hard.pay })), true);
			return diner.settle(e).stars;
		};
		const mean = (level: number, staff: number) => [1, 2, 3, 4, 5].reduce((n, seed) => n + at(level, staff, seed), 0) / 5;
		expect(mean(0, 5)).toBeGreaterThanOrEqual(2);
		expect(mean(20, 5)).toBeLessThan(mean(0, 5) + 0.01);
		expect(new Set(nightsOf('2027-01-02', 3).map((n) => n.id)).size).toBe(3);
		for (const u of upgrades) for (let n = 1; n < u.max; n++) expect(upgradeCost(u, n), u.id).toBeGreaterThan(upgradeCost(u, n - 1));
	});
	it('names a fish for each dish that needs one', async () => {
		const { species } = await import('./fishing-data');
		for (const d of dishes) if (d.fish) expect(species.some((s) => s.id === d.fish), d.name).toBe(true);
	});
	it('identifies urgent dishes and serves all ready pans + clears burnt pans in one tap', () => {
		const e = diner.start(setup());
		const [d0, d1] = e.setup.menu;
		e.sittings = [
			{ id: 1, guest: 0, seat: 0, order: [{ dish: d0, done: false }], left: 20, patience: 30, paid: 0, bye: 0, happy: true },
			{ id: 2, guest: 1, seat: 1, order: [{ dish: d1, done: false }], left: 5, patience: 30, paid: 0, bye: 0, happy: true }
		];
		expect([...diner.urgentDishesOf(e)]).toEqual([d1]);
		e.pans = [
			{ id: 10, stove: 0, dish: d0, done: 1, stood: 0, burnt: false },
			{ id: 11, stove: 0, dish: d1, done: 1, stood: 0, burnt: false },
			{ id: 12, stove: 0, dish: d0, done: 1, stood: 10, burnt: true },
			{ id: 13, stove: 0, dish: d0, done: 0.4, stood: 0, burnt: false }
		];
		expect(diner.readyCarryCount(e)).toBe(3);
		const res = diner.serveAllReady(e);
		expect(res).toEqual({ served: 2, thrown: 1 });
		expect(e.served).toBe(2);
		expect(e.pans).toHaveLength(1);
		expect(e.pans[0].id).toBe(13);
	});
});

/** Buys pairs first, then the dearest; levels with what is over. */
function tour(seed: number, careless = false) {
	const g = squad.newGame(seed);
	while (!g.over) {
		for (let again = 0; again < (careless ? 1 : 4); again++) {
			const own = (who: number) => g.units.filter((u) => u.who === who).length;
			const order = g.shop.map((who, i) => ({ who, i })).filter((o) => o.who >= 0).sort((a, b) => own(b.who) - own(a.who) || members[b.who].cost - members[a.who].cost);
			for (const o of order) if (careless ? again === 0 && g.units.length < 3 : own(o.who) || g.units.length < g.level + 2) squad.hire(g, o.i);
			if (careless) break;
			if (g.gold >= 8 && g.level < LEVEL_MAX && g.round > 2) squad.study(g);
			else if (g.gold > 6) squad.reroll(g);
		}
		for (const u of squad.onBoard(g)) squad.put(g, u, [...Array(8).keys()].find((x) => !squad.at(g, x, -1)) ?? u.x, squad.benchOf(g).length < 8 ? -1 : u.y);
		if (g.offer) squad.takeRune(g, g.offer[0]);
		squad.fill(g);
		const f = squad.startFight(squad.onBoard(g), squad.enemiesOf(g.round, g.seed), g.seed + g.round);
		for (let i = 0; i < 30 * 60 && !f.over; i++) squad.stepFight(f, 1 / 30);
		expect(f.over).not.toBe(0);
		squad.advance(g, f.over === 1);
	}
	return g;
}
describe('小队演武', () => {
	it('makes one of three, keeps the board to the level, and counts a member once in a bond', () => {
		const g = squad.newGame(7);
		g.gold = 99;
		for (let i = 0; i < 3; i++) {
			g.shop[0] = 1;
			squad.hire(g, 0);
		}
		expect(g.units).toHaveLength(1);
		expect(g.units[0].star).toBe(2);
		expect(squad.worth(g.units[0])).toBe(3);
		for (const who of [2, 4, 10, 1, 1]) {
			g.shop[0] = who;
			squad.hire(g, 0);
		}
		squad.fill(g);
		expect(squad.onBoard(g)).toHaveLength(3);
		expect(squad.onBoard(g).every((u) => u.y < ROWS)).toBe(true);
		const twice = squad.bondsOf([1, 1, 10].map((who, i) => ({ id: i, who, star: 1, x: i, y: 0 })));
		expect(twice.find((b) => b.id === 'dev')).toMatchObject({ count: 2, on: 1 });
	});
	it('can be won by building a team and not by leaving it at three', () => {
		const good = [11, 12, 13, 14, 15, 16, 17, 18].map((s) => tour(s).wins);
		const poor = [11, 12, 13, 14].map((s) => tour(s, true).wins);
		console.info('小队演武 wins', good, poor);
		expect(Math.max(...good)).toBeGreaterThanOrEqual(12);
		expect(Math.max(...poor)).toBeLessThan(ROUNDS);
		expect(good.reduce((a, b) => a + b) / good.length).toBeGreaterThan(poor.reduce((a, b) => a + b) / poor.length + 1);
	}, 60_000);
	it('is the same game after being put away', () => {
		const g = squad.newGame(3);
		const again: squad.Game = JSON.parse(JSON.stringify(g));
		squad.reroll(g);
		squad.reroll(again);
		expect(again.shop).toEqual(g.shop);
	});
	it('highlights 2★/3★ merges and bond activations in shop, and computes post-fight MVP stats', () => {
		const g = squad.newGame(7);
		g.gold = 99;
		// Place one dev (who=1, job=dev, pal=0) on board -> buying another distinct dev (who=10, job=dev) activates 2-dev bond!
		g.units = [{ id: 1, who: 1, star: 1, x: 0, y: 0 }];
		expect(squad.shopHintOf(g, 1)).toMatchObject({ starUp: 0, pair: true, badge: '成对' });
		expect(squad.shopHintOf(g, 10)).toMatchObject({ starUp: 0, bondLabel: '亮开发', badge: '亮开发' });

		// Two 1★ -> buying 3rd triggers 2★
		g.units.push({ id: 2, who: 1, star: 1, x: 0, y: -1 });
		expect(squad.shopHintOf(g, 1)).toMatchObject({ starUp: 2, badge: '升2★' });

		// Two 2★ + two 1★ -> buying 3rd triggers 3★
		g.units.push({ id: 3, who: 1, star: 2, x: 1, y: -1 }, { id: 4, who: 1, star: 2, x: 2, y: -1 });
		expect(squad.shopHintOf(g, 1)).toMatchObject({ starUp: 3, badge: '升3★!' });

		// Fight report tracks dealt / taken / healed and flags top ally as MVP
		const f = squad.startFight(
			[
				{ id: 11, who: 1, star: 2, x: 1, y: 0 },
				{ id: 12, who: 4, star: 2, x: 2, y: 1 }
			],
			squad.enemiesOf(1, 7),
			77
		);
		for (let i = 0; i < 30 * 40 && !f.over; i++) squad.stepFight(f, 1 / 30);
		const report = squad.fightReportOf(f);
		expect(report).toHaveLength(2);
		expect(report[0].mvp).toBe(true);
		expect(report[0].dealt).toBeGreaterThan(0);
		expect(report.some((r) => r.taken > 0)).toBe(true);
		expect(report.reduce((sum, r) => sum + r.sharePct, 0)).toBeGreaterThanOrEqual(99);
	});
});

describe('灵感炼金', () => {
	it('has six kinds of twelve, a picture for each, and secrets that can be made', () => {
		expect(kinds.map((k) => cards.filter((c) => c.kind === k.id).length)).toEqual([12, 12, 12, 12, 12, 12]);
		expect(artUrl(`card-${cards[0].id}`)).toContain('card-who-0');
		for (const s of secrets) {
			const filler = kinds.map((k) => cards.find((c) => c.kind === k.id)!).filter((c) => !s.need.some((id) => id.startsWith(`${c.kind}-`)));
			const all = [...s.need, ...filler.map((c) => c.id)];
			expect(brewable(all), s.name).toBe(true);
			expect(brew(all).found.map((f) => f.id)).toContain(s.id);
		}
	});
	it('asks for three cards with a person or a place, and writes a prompt of all of them', () => {
		expect(brewable(['style-1', 'light-1', 'color-1'])).toBe(false);
		expect(brewable(['who-0', 'place-4'])).toBe(false);
		const b = brew(['light-10', 'who-0', 'place-4']);
		expect(b.name).toBe('狐狸嫁女');
		expect(b.prompt).toMatch(/白色狐耳.*竹林.*灯笼/);
		expect(b.shared[0]).toEqual({ tag: '古风', n: 3 });
	});
	it('sets a theme that can be met, and draws rarely what is rare', () => {
		for (let d = 1; d < 40; d++) {
			const t = themeOf(`2027-02-${d}`);
			const fit = kinds.map((k) => cards.find((c) => c.kind === k.id && c.tags.includes(t.tag)) ?? cards.find((c) => c.kind === k.id)!);
			expect(meets(brew(fit.map((c) => c.id)), t), t.text).toBe(true);
		}
		const rand = seeded(4);
		const got = Array.from({ length: 2000 }, () => draw(rand).rare);
		expect(got.filter((r) => r === 2).length).toBeLessThan(160);
		expect(got.filter((r) => r === 2).length).toBeGreaterThan(50);
		expect(draw(rand, true).rare).toBeGreaterThan(0);
	});
	it('keeps with a recipe how its picture turned out, and finds that picture by the words', () => {
		const book = [['who-1', 'place-3', 'style-2'], ['who-2', 'style-1', 'light-3']];
		const said = new Map([[rowKey(book[1]), '-' as const]]);
		const kept = saveWith({}, { doc: { recipes: { v: bookText(book, said), at: 1 } } });
		expect(bookOf(kept)).toEqual(book);
		expect([...verdictsOf(kept)]).toEqual([['who-2,style-1,light-3', '-']]);
		const b = brew(book[0]);
		const one = (id: string, prompt: string, createdAt: number) => ({ id, prompt, createdAt });
		expect(pictureOf(b, [one('a', b.prompt, 1), one('b', `横版，${b.prompt} 色调再暖一点`, 2), one('c', brew(book[1]).prompt, 3)])?.id).toBe('b');
		expect(pictureOf(b, [one('c', brew(book[1]).prompt, 3)])).toBeNull();
	});
	it('keeps recipes as text', () => {
		const book = [STARTERS.slice(0, 1).concat('style-1', 'light-1'), ['place-4', 'style-0', 'magic-0']];
		expect(bookOf(saveWith({}, { doc: { recipes: { v: `${bookText(book)}|who-99,x`, at: 1 } } }))).toEqual(book);
		expect(bookText(Array(99).fill(kinds.map((k) => `${k.id}-11`))).length).toBeLessThan(6000);
	});
});

describe('星际物流', () => {
	const now = Date.parse('2027-01-01T04:00:00+08:00');
	const job = (id: string, completed: number, more: Partial<HermesJob> = {}) =>
		({ id, name: `任务 ${id}`, repeat: { times: null, completed }, enabled: true, state: 'scheduled', created_at: '2026-12-02T04:00:00+08:00', last_run_at: '2027-01-01T02:00:00+08:00', next_run_at: '2027-01-01T06:00:00+08:00', last_status: 'ok', schedule_display: '0 4 * * *', ...more }) as HermesJob;

	it('makes a planet of each task and a ship of each run, counted once', () => {
		const [often, daily] = [routesOf([job('a1', 2160)], now)[0], routesOf([job('b2', 30)], now)[0]];
		expect(often.hours).toBeCloseTo(1 / 3, 1);
		expect(daily.hours).toBeCloseTo(24, 0);
		const many = routesOf([...Array(20).keys()].map((i) => job(`job${i}`, 5)), now);
		expect(new Set(many.map((r) => r.slot)).size).toBe(16);
		expect(many.slice(0, 12).every((r) => r.slot < 12)).toBe(true);
		const s = saveWith({ [`ship.${daily.id}`]: 28 });
		expect(waitingAt(s, daily)).toBe(2);
		expect(waitingAt(saveWith({ [`ship.${daily.id}`]: 30 }), daily)).toBe(0);
		expect(waitingAt(emptySave(), daily)).toBe(0);
		// away for a month: two days of it are kept
		expect(waitingAt(saveWith({ [`ship.${daily.id}`]: 1 }), daily)).toBe(roomOf(emptySave(), daily));
		expect(daily.done - firstMark(daily)).toBe(1);
		expect(wayOf(daily, now)).toEqual({ at: 1, back: true });
	});
	it('pays for ships, energy and open lanes, and less in a jam', () => {
		const list = [0, 1, 2].map((slot, i) => ({ ...routesOf([job(`c${i}`, 30)], now)[0], id: `c${i}`, slot }));
		const s = saveWith({});
		const jam = sectorsOf(s, list);
		expect(jam[0]).toMatchObject({ load: 3, room: 1 });
		expect(jam[0].pace).toBeCloseTo(0.7);
		const eased = saveWith({ 'relay.0': 2 });
		expect(worthOf(eased, list[0], {}, sectorsOf(eased, list))).toBeGreaterThan(worthOf(s, list[0], {}, jam));
		expect(worthOf(saveWith({ 'hauler.c0': 1 }), list[0], { c0: 2 }, jam)).toBeCloseTo(worthOf(s, list[0], {}, jam) * 1.5 * 1.4);
		const power = powerOf(saveWith({}, { doc: { power: { v: 'c0:3 c1:3 gone:3', at: 1 } } }), list);
		expect(power).toEqual({ c0: 3, c1: 1 });
		expect(lanesOf({ ...list[0], on: false })).toBe(0);
		expect(houseRoutes(now)).toHaveLength(4);
	});
	it('can always be connected', () => {
		for (let level = 0; level < 64; level++) {
			const b = boardOf(level);
			expect(solved(b), `level ${level} starts solved`).toBe(false);
			expect(b.planets.length).toBeGreaterThan(1);
			const done = { ...b, turns: b.base.map(() => 4) };
			expect(solved(done), `level ${level}`).toBe(true);
			expect(litOf(done).size).toBe(b.w * b.h);
		}
		expect(turned(1, 1)).toBe(2);
		expect(turned(8, 1)).toBe(1);
		expect(starsFor(boardOf(3), boardOf(3).par)).toBe(3);
	});
});
