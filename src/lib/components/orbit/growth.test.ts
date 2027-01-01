import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildings, decors, heartsOf, HEARTS, landCost, LEVEL_MAX, milestones, secrets, sizes, steady, upCost } from './base-data';
import { bountiesOf, BOUNTIES, captainLevel, captainRanks, handbookWaiting, masterBonus, masterOf, MASTER_MOST, takeHandbook, tracks, weekOf, xpAt } from './mastery';
import { emptySave } from './save';
import { BOND_STEPS, bondLevel, members, odds, ranks, runes } from './squad-data';
import * as squad from './squad-engine';
import { chips, CHIP_MOST, maps, RESEARCH_MAX, researchCost, researchOf, starKey as holdKey, tiers, towers } from './tower-data';
import * as tower from './tower-engine';
import { bossArt, chapters, grades, skyArt, starKey, TRAIN_MAX, trainCost } from './voyage-data';
import { start } from './voyage-engine';

const saveWith = (n: Record<string, number>) => ({ ...emptySave(), n });
const picture = (name: string) => existsSync(`static/static/port/${name}.webp`);
const grows = (of: (n: number) => number, most: number) => Array.from({ length: most - 1 }, (_, i) => of(i + 1) > of(i)).every(Boolean);

describe('舰长手册', () => {
	it('counts what was played before, and each level takes more than the last', () => {
		expect(grows((n) => xpAt(n + 2) - xpAt(n + 1), MASTER_MOST - 2)).toBe(true);
		for (const t of tracks) expect(masterOf(emptySave(), t.id), t.name).toBe(1);
		const old = saveWith({ 'td.kills': 900, 'td.waves': 80, 'td.star.0': 3, 'td.starx.2.0': 3 });
		expect(masterOf(old, 'tower')).toBeGreaterThan(5);
		expect(masterBonus(old, 'tower')).toBeGreaterThan(0);
		expect(masterBonus(old, 'squad')).toBe(0);
		expect(captainLevel(emptySave())).toBe(tracks.length);
		expect(captainRanks.at(-1)!.at).toBeLessThanOrEqual(tracks.length * MASTER_MOST);
	});
	it('pays a level, a title and a bounty once', () => {
		const week = weekOf();
		const s = { ...saveWith({ 'dn.served': 900, 'dn.days': 20 }), own: [], day: {} } as ReturnType<typeof emptySave>;
		for (const b of bountiesOf(week)) s.day[week] = { ...s.day[week], [b.key]: b.need };
		expect(handbookWaiting(s)).toBeGreaterThan(0);
		takeHandbook(s);
		const coins = s.n['coin.in'];
		expect(coins).toBeGreaterThan(0);
		expect(handbookWaiting(s)).toBe(0);
		takeHandbook(s);
		expect(s.n['coin.in']).toBe(coins);
		expect(new Set(bountiesOf(week).map((b) => b.key)).size).toBe(BOUNTIES);
	});
});

/** Towers by the road wherever there is energy, equal ones joined, the first chip taken. */
function hold(map: number, tier: number, seed: number, research: number, pilotLevel: number) {
	const arsenal = towers.map((t) => t.id);
	const r = tower.start({ mode: 'campaign', map, seed, tier, arsenal, pilot: 1, pilotLevel, waves: maps[map].waves, energy: 170 + steady(research) * 6, research: Object.fromEntries(arsenal.map((id) => [id, research])) });
	const road = tower.roadCells(map);
	const spots = Array.from({ length: 100 }, (_, i) => ({ x: i % 10, y: Math.floor(i / 10) }))
		.filter((c) => tower.canStand(r, c.x, c.y))
		.map((c) => ({ ...c, near: [...road].filter((k) => Math.abs((k % 10) - c.x) < 3 && Math.abs(Math.floor(k / 10) - c.y) < 3).length }))
		.sort((a, b) => b.near - a.near);
	const wish = ['cannon', 'laser', 'frost', 'rocket', 'laser', 'tesla', 'cannon', 'rocket'] as const;
	let n = 0;
	for (let i = 0; i < 30 * 60 * 14 && r.state === 'play'; i++) {
		if (r.offer) tower.choose(r, r.offer[0]);
		if (i % 15 === 0) {
			const spot = spots.find((c) => tower.canStand(r, c.x, c.y));
			if (spot && r.towers.length < 40 && tower.place(r, wish[n % wish.length], spot.x, spot.y)) n++;
			for (const a of r.towers) {
				const b = r.towers.find((t) => tower.canMerge(a, t));
				if (b) {
					tower.merge(r, a, b);
					break;
				}
			}
			if (r.charge >= 1) tower.skill(r);
		}
		tower.step(r, 1 / 30);
	}
	return r;
}
describe('塔防的难度、研究和芯片', () => {
	it('keeps old stars, and every harder map has its own', () => {
		expect(holdKey(0, 3)).toBe('td.star.3');
		expect(new Set(tiers.flatMap((_, d) => maps.map((_m, i) => holdKey(d, i)))).size).toBe(tiers.length * maps.length);
		expect(grows(researchCost, RESEARCH_MAX) && grows(researchOf, RESEARCH_MAX)).toBe(true);
		expect(chips.filter((c) => !picture(c.art))).toEqual([]);
	});
	it('stops for a chip, gives it once, and never one for a turret there is not', () => {
		const r = tower.start({ mode: 'campaign', map: 0, seed: 4, tier: 0, arsenal: ['cannon'], pilot: 0, pilotLevel: 1, waves: 8, energy: 200, research: {} });
		r.wave = 3;
		tower.callWave(r);
		expect(r.offer).toHaveLength(3);
		expect(r.offer!.every((id) => !chips.find((c) => c.id === id)!.needs || chips.find((c) => c.id === id)!.needs === 'cannon')).toBe(true);
		const t = r.t;
		tower.step(r, 1);
		expect(r.t).toBe(t);
		const [one] = r.offer!;
		expect(tower.choose(r, one)).toBe(true);
		expect(tower.choose(r, one)).toBe(false);
		expect(r.chips![one]).toBe(1);
		expect(CHIP_MOST).toBeGreaterThan(1);
	});
	it('owes a chip for waves called early, and pays it when the field is clear', () => {
		const r = tower.start({ mode: 'endless', map: 0, seed: 4, pilot: 0, pilotLevel: 1, waves: 0, energy: 200, research: {} });
		r.wave = 7;
		r.queue = [{ at: 0, k: 0, boss: -1, path: 0 }];
		tower.step(r, 0.1);
		r.foes[0].dead = true;
		tower.step(r, 0.1);
		tower.choose(r, r.offer![0]);
		expect(r.offer).toHaveLength(3);
		tower.choose(r, r.offer![0]);
		expect(r.offer).toBeNull();
	});
	it('asks for research before the abyss, and can be held with it', () => {
		const table = [0, 1, 2, 3].map((tier) => [0, 8, 16, 30].map((research) => [1, 2, 3].filter((seed) => hold(0, tier, seed, research, 8 + research).state === 'won').length));
		if (process.env.BALANCE) console.log('塔防 held of 3, tiers × research 0/8/16/30', JSON.stringify(table));
		expect(table[3][0]).toBe(0);
		expect(table[3][3]).toBeGreaterThan(0);
		expect(table[0][1]).toBeGreaterThan(0);
	}, 60_000);
});

/** Buys pairs first, then the dearest. */
function tour(seed: number, rank: number, won: number) {
	const g = squad.newGame(seed, rank);
	while (!g.over) {
		if (g.offer) squad.takeRune(g, g.offer[0]);
		for (let again = 0; again < 4; again++) {
			const own = (who: number) => g.units.filter((u) => u.who === who).length;
			const order = g.shop.map((who, i) => ({ who, i })).filter((o) => o.who >= 0).sort((a, b) => own(b.who) - own(a.who) || members[b.who].cost - members[a.who].cost);
			for (const o of order) if (own(o.who) || g.units.length < squad.roomOf(g) + 2) squad.hire(g, o.i);
			if (g.gold >= 8 && g.level < 9 && g.round > 2) squad.study(g);
			else if (g.gold > 6) squad.reroll(g);
		}
		for (const u of squad.onBoard(g)) squad.put(g, u, [...Array(8).keys()].find((x) => !squad.at(g, x, -1)) ?? u.x, squad.benchOf(g).length < 8 ? -1 : u.y);
		squad.fill(g);
		const f = squad.startFight(squad.onBoard(g), squad.enemiesOf(g.round, g.seed, rank), g.seed + g.round, g.runes, Object.fromEntries(members.map((_, i) => [i, won])));
		for (let i = 0; i < 1500 && !f.over; i++) squad.stepFight(f, 1 / 30);
		squad.advance(g, f.over === 1);
	}
	return g;
}
describe('演武的段位、符文和默契', () => {
	it('names and draws everybody, and the odds of each level add up to one', () => {
		expect(members.filter((_, i) => !picture(`squad-${i}`))).toEqual([]);
		for (let level = 1; level <= 9; level++) expect(odds(level).reduce((n, x) => n + x, 0), String(level)).toBeCloseTo(1);
		expect(runes.filter((r) => !picture(r.art))).toEqual([]);
		expect(bondLevel(0)).toBe(0);
		expect(bondLevel(BOND_STEPS.at(-1)!)).toBe(BOND_STEPS.length);
	});
	it('gets harder with each rank, and people who know each other get further', () => {
		const wins = (rank: number, won: number) => [1, 2, 3, 4, 5, 6].reduce((n, seed) => n + tour(seed * 31, rank, won).wins, 0) / 6;
		const table = [1, 4, 7, 10].map((rank) => [0, 200, 4500].map((won) => Number(wins(rank, won).toFixed(1))));
		if (process.env.BALANCE) console.log('演武 wins of 15, ranks 1/4/7/10 × fights won together 0/200/4500', JSON.stringify(table));
		expect(table[0][0]).toBeGreaterThan(table[3][0]);
		expect(table[3][2]).toBeGreaterThan(table[3][0]);
		expect(ranks).toHaveLength(10);
	}, 60_000);
	it('one more chair really lets one more on', () => {
		const g = squad.newGame(5);
		g.offer = ['room', 'might', 'vigor'];
		expect(squad.takeRune(g, 'room')).toBe(true);
		expect(squad.roomOf(g)).toBe(g.level + 1);
		expect(squad.takeRune(g, 'might')).toBe(false);
	});
});

describe('远征的新天地和难度', () => {
	it('has a sky and a boss for each chapter, and old stars stay where they were', () => {
		expect(chapters.filter((c) => !picture(skyArt(c)) || !picture(bossArt(c)))).toEqual([]);
		for (const c of chapters) if (c.skin) for (let i = 0; i < 6; i++) expect(picture(`foe-${c.skin}-${i}`), c.name).toBe(true);
		expect(starKey(0, 4)).toBe('star.4');
		expect(starKey(2, 4)).toBe('starx.2.4');
		expect(grows((n) => chapters[n].mul, chapters.length) && grows((n) => grades[n].mul, grades.length)).toBe(true);
		const base = { mode: 'chapter' as const, chapter: 2, seed: 1, pilot: 0, pilotLevel: 1, modules: {}, training: {}, arsenal: [], mutators: [] };
		expect(start({ ...base, grade: 2 }).mul).toBeCloseTo(start(base).mul * grades[2].mul);
		expect(grows(trainCost, TRAIN_MAX)).toBe(true);
	});
});

describe('星港的长路', () => {
	it('costs more each level, and its goals reach as far as the levels do', () => {
		for (const b of buildings) expect(grows((n) => upCost(b, n + 1).coins, LEVEL_MAX - 1), b.name).toBe(true);
		expect(milestones.at(-1)!.at).toBe(buildings.length * LEVEL_MAX);
		expect(sizes).toHaveLength(landCost.length);
		expect(decors.filter((d) => !picture(`deco-${d.id}`))).toEqual([]);
	});
	it('has a line for every heart', () => {
		for (const lines of secrets) expect(lines).toHaveLength(HEARTS.length - 1);
		expect(heartsOf(saveWith({ 'heart.0': 9999 }), 0)).toBe(HEARTS.length - 1);
	});
});
