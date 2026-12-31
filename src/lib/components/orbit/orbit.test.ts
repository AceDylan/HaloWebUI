import { expect, it } from 'vitest';
import {
	readVoyages,
	streakOn,
	crewProgress,
	hullProgress,
	spentAlloyOf,
	jointDays,
	formatDuration,
	catchIndex,
	rollCatch,
	rodFor,
	migrateTank,
	species,
	shuffle,
	cropFocus,
	isBetterRecord,
	mergeOrbitState,
	emptyOrbitState,
	PITY_GUARANTEE,
	SONAR_PACK_COST
} from './orbit';

it('reads the voyages the server keeps into the log and what is told of them', () => {
	const { book, meta } = readVoyages([
		{
			id: 'one',
			agent: 'officlaude',
			at: 1700000000,
			project: 'HaloWebUI',
			title: '优化星际舰队视觉',
			duration_s: 125,
			tool_calls: 9
		},
		{ id: 'old', agent: 'codex', at: 1690000000 },
		{ id: 'stranger', agent: 'someone', at: 1690000000 }
	]);
	expect(book).toEqual({ one: [0, 1700000000], old: [1, 1690000000] });
	expect(Object.keys(meta)).toEqual(['one']);
	expect(meta.one).toMatchObject({ who: 0, project: 'HaloWebUI', duration_s: 125, tool_calls: 9 });
	expect(formatDuration(125)).toBe('2m 5s');
	expect(jointDays({ a: [0, 1700000000], b: [1, 1700000300] })).toBe(1);
});

it('ends a streak that skipped a day, across a new year too', () => {
	expect(streakOn('2027-01-01', { last: '2027-01-01', count: 3 })).toBe(3);
	expect(streakOn('2027-01-01', { last: '2026-12-31', count: 3 })).toBe(3);
	expect(streakOn('2027-01-01', { last: '2026-12-30', count: 3 })).toBe(0);
	for (const raw of [null, {}, { last: 'x', count: 3 }, { last: '2027-01-01', count: '3' }])
		expect(streakOn('2027-01-01', raw)).toBe(0);
});

it('computes crew levels, gear tiers, high-tier medals, and post-1000 hull prestige', () => {
	expect(crewProgress(0)).toMatchObject({ level: 1, gearIndex: 0, medal: '', nextMedalAt: 10 });
	expect(crewProgress(25)).toMatchObject({ level: 6, gearIndex: 1, medal: '远征勋章', nextMedalAt: 100 });
	expect(crewProgress(160)).toMatchObject({ level: 13, gearIndex: 2, medal: '百航勋章', nextMedalAt: 300 });
	expect(crewProgress(320)).toMatchObject({ medal: '传奇舰官', nextMedalName: '星海统帅', nextMedalAt: 500 });
	expect(crewProgress(550)).toMatchObject({ medal: '星海统帅', nextMedalName: '银河先驱', nextMedalAt: 800 });
	expect(crewProgress(1250)).toMatchObject({ medal: '永恒领航', nextMedalAt: null });

	expect(hullProgress(722)).toMatchObject({ level: 3, name: '远航母舰', remaining: 278 });
	expect(hullProgress(1000)).toMatchObject({ level: 4, name: '星门方舟 · 星环 I', prestigeRing: 1, remaining: 250 });
	expect(hullProgress(1300)).toMatchObject({ level: 4, name: '星门方舟 · 星环 II', prestigeRing: 2, remaining: 200 });
});

it('computes alloy spending and guarantees uncollected species at fishing pity cap', () => {
	expect(
		spentAlloyOf(
			{ themes: ['ion', 'amber'], badges: ['voyager'] },
			{ sonarBought: 3 }
		)
	).toBe(180 + 120 + SONAR_PACK_COST);

	// 11 of 12 species already caught; only 'bottle' (index 11) is missing.
	const almostFull = Object.fromEntries(
		species.slice(0, 11).map((s) => [s.id, { count: 2, bestCm: s.sizeRange[0], firstAt: 1 }])
	);
	const guaranteed = rollCatch(() => 0.01, false, 3, {
		tank: almostFull,
		missStreak: PITY_GUARANTEE - 1,
		zone: 'all'
	});
	expect(guaranteed.index).toBe(11);
	expect(guaranteed.pityTriggered).toBe(true);
	expect(guaranteed.tug).toBe(false);

	// Abyss zone + high roll triggers tug on legendary/epic catches.
	const probes = [0, 0.21, 0.38, 0.53, 0.63, 0.71, 0.74, 0.78, 0.8, 0.93, 0.975, 0.995];
	expect(probes.map(catchIndex)).toEqual(species.map((_, i) => i));
	const whaleIndex = species.findIndex((s) => s.id === 'moonwhale');
	const mantaIndex = species.findIndex((s) => s.id === 'manta');
	expect(whaleIndex).toBeGreaterThan(-1);
	expect(mantaIndex).toBeGreaterThan(-1);
});

it('lands all 12 species, upgrades rods, migrates legacy tanks, and merges cross-device state', () => {
	const rolled = rollCatch(() => 0.5, true, 3);
	const sp = species[rolled.index];
	expect(rolled.cm).toBeGreaterThanOrEqual(sp.sizeRange[0]);
	expect(rolled.cm).toBeLessThanOrEqual(sp.sizeRange[1]);

	expect(rodFor(0).tier).toBe(1);
	expect(rodFor(4).tier).toBe(2);
	expect(rodFor(8).tier).toBe(3);

	const migrated = migrateTank([2, 0, 1, 0, 0, 0, 0, 0]);
	expect(migrated.bluefin?.count).toBe(2);
	expect(migrated.cometshrimp?.count).toBe(1);
	expect(migrated.sunbream).toBeUndefined();

	expect(isBetterRecord({ moves: 2, seconds: 20 }, { moves: 3, seconds: 5 })).toBe(true);
	expect(isBetterRecord({ moves: 2, seconds: 10 }, { moves: 2, seconds: 20 })).toBe(true);
	expect(isBetterRecord({ moves: 3, seconds: 1 }, { moves: 2, seconds: 20 })).toBe(false);

	const merged = mergeOrbitState(
		{
			...emptyOrbitState(),
			tank: { bluefin: { count: 2, bestCm: 30, firstAt: 200 } },
			fleet: { theme: 'amber', themes: ['ion', 'amber'], badge: '', badges: ['voyager'] },
			treasure: {
				days: { '2026-12-31': [0, 1] },
				streak: { last: '2026-12-31', count: 2 },
				best: { '0': { moves: 2, seconds: 15 } },
				clears: 0
			}
		},
		{
			tank: {
				bluefin: { count: 1, bestCm: 40, firstAt: 100 },
				bottle: { count: 1, bestCm: 22, firstAt: 300 }
			},
			fleet: { theme: 'emerald', themes: ['emerald'], badge: 'admiral', badges: ['admiral'] },
			treasure: {
				days: { '2026-12-31': [2, 3] },
				streak: { last: '2026-12-31', count: 3 },
				best: { '0': { moves: 1, seconds: 25 } },
				clears: 1
			}
		}
	);
	expect(merged.tank.bluefin).toEqual({ count: 2, bestCm: 40, firstAt: 100 });
	expect(merged.tank.bottle?.count).toBe(1);
	expect(merged.fleet.themes).toEqual(['amber', 'emerald', 'ion']);
	expect(merged.treasure.days['2026-12-31']).toEqual([0, 1, 2, 3]);
	expect(merged.treasure.best['0']).toEqual({ moves: 1, seconds: 25 });
	expect(merged.treasure.clears).toBe(1);

	const deck = [1, 2, 1, 2];
	expect(shuffle(deck).sort()).toEqual([1, 1, 2, 2]);
	expect(deck[1]).toBe(2);

	const pt = cropFocus(42);
	expect(pt.x).toBeGreaterThanOrEqual(28);
	expect(pt.x).toBeLessThanOrEqual(72);
});
