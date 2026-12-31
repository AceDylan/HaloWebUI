import { expect, it } from 'vitest';
import {
	settle,
	collectMeta,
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

it('counts first success once across continuation and aggregates real metadata', () => {
	const run = {
		run_id: 'one',
		parent_run: '',
		status: 'success',
		started_at: 1700000000,
		agent: 'officlaude',
		project: 'HaloWebUI',
		title: '优化星际舰队视觉',
		duration_s: 125,
		tool_calls: 9
	};
	const rows = [
		{ ...run, run_id: 'two', parent_run: 'one', started_at: 1700000050, agent: 'codex', title: '' },
		run,
		{ ...run, run_id: 'three', status: 'error' }
	];
	const book = settle(settle({}, rows), rows);
	expect(book).toEqual({ one: [0, 1700000000] });
	expect(settle({}, [rows[0]])).toEqual({ one: [1, 1700000050] });

	const meta = collectMeta({}, rows);
	expect(meta.one).toMatchObject({
		who: 0,
		project: 'HaloWebUI',
		title: '优化星际舰队视觉',
		duration_s: 125,
		tool_calls: 9
	});
	expect(formatDuration(125)).toBe('2m 5s');
	expect(jointDays({ a: [0, 1700000000], b: [1, 1700000300] })).toBe(1);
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
