import { expect, it } from 'vitest';
import {
	readVoyages,
	streakOn,
	crewProgress,
	jointDays,
	formatDuration,
	catchIndex,
	rollCatch,
	rodFor,
	migrateTank,
	species,
	shuffle,
	cropFocus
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

it('computes crew levels, gear tiers, and medals cleanly', () => {
	expect(crewProgress(0)).toMatchObject({ level: 1, gearIndex: 0, medal: '' });
	expect(crewProgress(25)).toMatchObject({ level: 6, gearIndex: 1, medal: '远征勋章' });
	expect(crewProgress(160)).toMatchObject({ level: 13, gearIndex: 2, medal: '百航勋章' });
	expect(crewProgress(320)).toMatchObject({ medal: '传奇舰官' });
});

it('lands all 12 species, upgrades rods, and losslessly migrates legacy tanks', () => {
	const probes = [0, 0.21, 0.38, 0.53, 0.63, 0.71, 0.74, 0.78, 0.8, 0.93, 0.975, 0.995];
	expect(probes.map(catchIndex)).toEqual(species.map((_, i) => i));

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

	const deck = [1, 2, 1, 2];
	expect(shuffle(deck).sort()).toEqual([1, 1, 2, 2]);
	expect(deck[1]).toBe(2);

	const pt = cropFocus(42);
	expect(pt.x).toBeGreaterThanOrEqual(28);
	expect(pt.x).toBeLessThanOrEqual(72);
});
