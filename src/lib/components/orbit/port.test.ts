import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrbitSave, RunnerVoyage } from '$lib/apis/hermes';

const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);

import { alloyOf, CRATES_KEPT, cratesOf, fleetOf, flightBonus, lootOf, missionsOf, missionStreak, pilotLevel, pilotOf } from './orbit';
import { dayKey } from './rand';
import { add, atLeast, buy, change, closeSave, coinsOf, earn, emptySave, mergeSave, openSave, own, save, stockOf } from './save';
import { get } from 'svelte/store';

const trip = (id: string, agent: string, at: number, more: Partial<RunnerVoyage> = {}): RunnerVoyage => ({ id, agent, at, ...more }) as RunnerVoyage;
const now = Date.now() / 1000;

describe('真任务换来的东西', () => {
	it('knows who flew, whatever the runner is called', () => {
		expect(['officlaude', 'reclaude', 'codex', 'offiagy', 'other'].map(pilotOf)).toEqual([0, 0, 1, 2, -1]);
	});
	it('turns tasks into levels, alloy and a bonus', () => {
		const fleet = fleetOf([...Array(100).keys()].map((i) => trip(`t${i}`, 'codex', now - (i < 3 ? 0 : 1e6))));
		expect(pilotLevel(fleet.tasks[1])).toBe(11);
		expect(fleet.alloy).toBe(300);
		expect(alloyOf(fleet, { ...emptySave(), n: { 'alloy.out': 120 } })).toBe(180);
		expect(flightBonus(fleet, 1)).toBeGreaterThan(flightBonus(fleet, 0));
	});
	it('brings one crate a task, keeps the newest, and settles what is inside by the task', () => {
		const all = [...Array(20).keys()].map((i) => trip(`t${i}`, 'agy', 1000 + i, { duration_s: i === 19 ? 3000 : 20 }));
		const crates = cratesOf(all, 1002);
		expect(crates).toHaveLength(CRATES_KEPT);
		expect(crates.at(-1)).toMatchObject({ id: 't19', size: 2 });
		expect(cratesOf(all, 1019)).toEqual([]);
		expect(lootOf(crates[0])).toEqual(lootOf({ ...crates[0] }));
		expect(lootOf(crates[0]).coins).toBeGreaterThan(20);
	});
	it('sends to three games a day, the same all day, and to every one in time', () => {
		const days = Array.from({ length: 60 }, (_, i) => missionsOf(`day ${i}`));
		expect(days.every((d) => new Set(d.map((m) => m.game)).size === 3)).toBe(true);
		expect(new Set(days.flat().map((m) => m.game)).size).toBe(10);
		expect(missionsOf('2027-01-01')).toEqual(missionsOf('2027-01-01'));
	});
	it('puts a part for the shipyard in every big crate', () => {
		const crate = (id: string, size: 0 | 1 | 2) => lootOf({ id, who: 0, at: 1, title: '', size }).parts.length;
		const all = [0, 1, 2].map((size) => Array.from({ length: 200 }, (_, i) => crate(`t${i}`, size as 0 | 1 | 2)).reduce((a, b) => a + b));
		expect(all[2]).toBe(200);
		expect(all[1]).toBeGreaterThan(all[0]);
	});
	it('counts the days in a row and does not break the row before today is over', () => {
		const day = (o: number) => [dayKey(-o), { 'mission.all': 1 }] as const;
		expect(missionStreak({ ...emptySave(), day: Object.fromEntries([day(1), day(2), day(4)]) })).toBe(2);
		expect(missionStreak({ ...emptySave(), day: Object.fromEntries([day(0), day(1)]) })).toBe(2);
	});
});

describe('存档', () => {
	const a: OrbitSave = { n: { 'coin.in': 100, 'coin.out': 40 }, lo: { 'jig.12': 60 }, own: ['x'], day: { '2027-01-01': { fish: 3 } }, pref: { zone: 1 }, doc: { base: { v: 'old', at: 9 }, ship: { v: 'mine', at: 2 } }, at: 5 };
	const b: OrbitSave = { n: { 'coin.in': 90, 'coin.out': 70 }, lo: { 'jig.12': 50 }, own: ['y'], day: { '2027-01-01': { fish: 2, kill: 9 } }, pref: { zone: 2 }, doc: { base: { v: 'new', at: 12 } }, at: 9 };

	beforeEach(() => {
		const kept = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			token: 'tok',
			getItem: (k: string) => kept.get(k) ?? null,
			setItem: (k: string, v: string) => kept.set(k, v),
			removeItem: (k: string) => kept.delete(k)
		});
		api.getOrbitState.mockReset().mockResolvedValue(emptySave());
		api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: OrbitSave) => s);
	});

	it('merges two devices the same way round and round, and never gives spent coins back', () => {
		const one = mergeSave(a, b);
		expect(one).toEqual(mergeSave(b, a));
		expect(mergeSave(one, a)).toEqual(one);
		expect(coinsOf(one)).toBe(30);
		expect(one).toMatchObject({ lo: { 'jig.12': 50 }, own: ['x', 'y'], pref: { zone: 2 } });
		expect(one.day['2027-01-01']).toEqual({ fish: 3, kill: 9 });
		// each text by its own clock
		expect(one.doc).toEqual({ base: { v: 'new', at: 12 }, ship: { v: 'mine', at: 2 } });
	});
	it('refuses what cannot be paid, and pays once', async () => {
		await openSave('u1');
		change((s) => earn(s, 100));
		expect(buy(120, (s) => add(s, 'shrimp.in'))).toBe(false);
		expect(buy(55, (s) => add(s, 'shrimp.in'))).toBe(true);
		expect(coinsOf(get(save))).toBe(45);
		expect(stockOf(get(save), 'shrimp')).toBe(1);
		closeSave();
		expect(api.saveOrbitState).toHaveBeenCalledTimes(1);
	});
	it('keeps playing without the server and hands in the rest later', async () => {
		api.getOrbitState.mockRejectedValue(new Error('offline'));
		await openSave('u1');
		change((s) => {
			atLeast(s, 'stack.level', 3);
			own(s, 'zone.0');
		});
		closeSave();
		api.getOrbitState.mockResolvedValue({ ...emptySave(), n: { 'stack.level': 2, 'coin.in': 7 } });
		await openSave('u1');
		expect(get(save)).toMatchObject({ n: { 'stack.level': 3, 'coin.in': 7 }, own: ['zone.0'] });
		closeSave();
	});
});
