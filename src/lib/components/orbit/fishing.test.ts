import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));

import { cmOf, gradeOf, hatch, knownOf, openZones, ordersOf, payOf, species, starPay, TACKLE_MAX, tackleCost, tackleIds, tankCoins, tankRate, weatherOf, weightOf, zones, type Scene } from './fishing-data';
import { hook, jiggle, openPond, press, pull, release, tick, type Pond } from './fishing-engine';
import { seeded } from './rand';
import { emptySave } from './save';

const scene: Scene = { zone: 0, hour: 'day', weather: 'clear', bait: 'worm' };
const count = (s: Scene, test: (r: number) => boolean) => {
	const rand = seeded(3);
	return [...Array(3000)].filter(() => test(hatch(s, rand).species.rarity)).length / 3000;
};

/** Holds when the fish is above the frame, a little late, like a person. */
function angle(p: Pond, rand: () => number, limit = 60) {
	let held = false;
	let think = 0;
	press(p);
	for (let t = 0; t < 0.8; t += 1 / 60) tick(p, 1 / 60, true, rand);
	release(p);
	for (let t = 0; t < limit && !p.out; t += 1 / 60) {
		if (p.phase === 'bite') press(p);
		think -= 1 / 60;
		if (p.fight && think <= 0) {
			think = 0.12;
			held = p.fight.fish + p.fight.fishSpeed * 0.12 > p.fight.frame + p.fight.speed * 0.22;
		}
		tick(p, 1 / 60, held, rand);
	}
	return p.out;
}

describe('星海垂钓', () => {
	it('has 72 species, nine a sea, each with its picture', () => {
		expect(species).toHaveLength(72);
		expect(zones.map((_, z) => species.filter((s) => s.zone === z).length)).toEqual(Array(8).fill(9));
		expect(species.filter((s) => !existsSync(`static/static/port/fish-${s.id}.webp`))).toEqual([]);
	});
	it('keeps to the sea, and hour, weather and bait change who comes', () => {
		const rand = seeded(1);
		for (let i = 0; i < 200; i++) expect(hatch({ ...scene, zone: 2 }, rand).species.zone).toBe(2);
		const jelly = species.find((s) => s.id === 'jelly')!;
		expect(weightOf(jelly, { ...scene, hour: 'night' })).toBeGreaterThan(weightOf(jelly, scene) * 5);
		expect(count({ ...scene, bait: 'candy' }, (r) => r > 1)).toBeGreaterThan(count(scene, (r) => r > 1) * 1.8);
		expect(count({ ...scene, weather: 'meteor' }, (r) => r > 0)).toBeGreaterThan(count(scene, (r) => r > 0));
	});
	it('gives every device the same weather for six hours', () => {
		expect(weatherOf(new Date(2027, 0, 1, 6))).toBe(weatherOf(new Date(2027, 0, 1, 11, 59)));
	});
	it('opens a sea by what is in the album', () => {
		const some = { ...emptySave(), n: Object.fromEntries(species.slice(0, 16).map((s) => [`fish.${s.id}`, 1])) };
		expect(openZones(emptySave()).filter(Boolean)).toHaveLength(1);
		expect(openZones(some).filter(Boolean)).toHaveLength(3);
		// each sea can be had with what swims in the ones before it
		zones.forEach((z, i) => expect(z.need).toBeLessThanOrEqual(i * 9));
	});
	it('asks only for fish that can be had', () => {
		for (let i = 0; i < 60; i++) {
			for (const o of ordersOf(`day-${i}`, 2)) {
				const s = species.find((one) => o.key === `f.${one.id}`);
				if (s) expect([s.zone < 2, !!s.weather]).toEqual([true, false]);
			}
		}
	});
	it('pays more for the rare, the large and the perfect', () => {
		const one = { species: species[0], size: 0.5, cm: cmOf(species[0], 0.5), shiny: false };
		const base = payOf(one, false, 1);
		expect(payOf({ ...one, shiny: true }, false, 1)).toBeGreaterThan(base * 4);
		expect(payOf(one, true, 1)).toBeGreaterThan(base);
		expect([gradeOf(0.1), gradeOf(0.4), gradeOf(0.7), gradeOf(0.95)]).toEqual([1, 2, 3, 4]);
	});
	it('gives a star to a kind that was caught often, once each', () => {
		const s = species[0];
		const paid = Array.from({ length: 400 }, (_, i) => starPay(s, i + 1)).filter(Boolean);
		expect(paid).toHaveLength(4);
		expect([1, 10, 399, 400].map(knownOf)).toEqual([1, 2, 4, 5]);
		const costs = tackleIds.map((id) => Array.from({ length: TACKLE_MAX }, (_, n) => tackleCost(id, n)));
		for (const row of costs) expect(row.every((c, i) => !i || c > row[i - 1])).toBe(true);
	});
	it('stops filling the till after ten hours', () => {
		const save = { ...emptySave(), n: { 'fish.bluefin': 1, 'fish.oarfish': 1, 'cm.bluefin': 20, 'cm.oarfish': 300, 'tank.at': 1000 } };
		expect(tankCoins(save, 1000_000 + 3600_000)).toBe(tankRate(save));
		expect(tankCoins(save, 1000_000 + 99 * 3600_000)).toBe(tankRate(save) * 10);
	});

	it('goes from the cast to a fish in the hand', () => {
		const rand = seeded(9);
		let caught = 0;
		for (let i = 0; i < 12; i++) if (angle(openPond(scene, { rod: 0, reel: 0 }, rand), rand)?.kind === 'caught') caught++;
		expect(caught).toBeGreaterThanOrEqual(9);
	});
	it('loses the fish that is struck too early or not at all', () => {
		const rand = seeded(4);
		const late = openPond(scene, { rod: 0, reel: 0 }, rand);
		press(late);
		for (let i = 0; i < 40; i++) tick(late, 1 / 60, true, rand);
		release(late);
		for (let i = 0; i < 3000 && !late.out; i++) tick(late, 1 / 60, false, rand);
		expect(late.out?.kind).toBe('missed');
		const early = openPond(scene, { rod: 0, reel: 0 }, rand);
		press(early);
		release(early);
		for (let i = 0; i < 3000 && !(early.nibbles > 0); i++) tick(early, 1 / 60, false, rand);
		press(early);
		expect(early.out?.kind).toBe('early');
	});
	it('makes a legend fight harder than a sardine, and tackle help', () => {
		const time = (id: string, gear: number) => {
			const s = species.find((x) => x.id === id)!;
			const f = hook({ species: s, size: 0.5, cm: 1, shiny: false }, { rod: gear, reel: gear }, false, seeded(2));
			const rand = seeded(5);
			while (!f.over && f.t < 90) pull(f, 1 / 60, f.fish > f.frame + f.speed * 0.2, rand);
			return f.t;
		};
		expect(time('holeshark', 0)).toBeGreaterThan(time('leafsardine', 0));
		expect(time('leafsardine', 5)).toBeLessThan(time('leafsardine', 0));
		expect(time('timeleviathan', 20)).toBeLessThan(time('timeleviathan', 5));
	});
	it('supports active lure jiggle during wait (with cooldown and nibble guard) and fever hook bonus', () => {
		const rand = seeded(11);
		const p = openPond(scene, { rod: 0, reel: 0 }, rand);
		expect(jiggle(p, rand)).toBe('idle');
		press(p);
		for (let i = 0; i < 25; i++) tick(p, 1 / 60, true, rand);
		release(p);
		while (p.phase === 'fly') tick(p, 1 / 60, false, rand);
		expect(p.phase).toBe('wait');

		// First jiggle succeeds, sets cooldown, and attracts/pulls a target closer
		expect(jiggle(p, rand)).toBe('lured');
		expect(p.jiggleCd).toBeGreaterThan(0);
		expect(jiggle(p, rand)).toBe('cooling');

		// Once a fish starts nibbling, jiggle protects against scaring it away
		p.jiggleCd = 0;
		p.nibbles = 1;
		expect(jiggle(p, rand)).toBe('nibbling');

		// Fever hook gives higher starting line and higher underwater chest rate
		const sardine = { species: species[0], size: 0.5, cm: 10, shiny: false };
		const normal = hook(sardine, { rod: 0, reel: 0 }, false, seeded(1), false);
		const fever = hook(sardine, { rod: 0, reel: 0 }, false, seeded(1), true);
		expect(fever.line).toBeGreaterThan(normal.line);
		const chestsNormal = Array.from({ length: 400 }, (_, i) => hook(sardine, { rod: 0, reel: 0 }, false, seeded(100 + i), false).chest).filter(Boolean).length;
		const chestsFever = Array.from({ length: 400 }, (_, i) => hook(sardine, { rod: 0, reel: 0 }, false, seeded(100 + i), true).chest).filter(Boolean).length;
		expect(chestsFever).toBeGreaterThan(chestsNormal);
	});
});
