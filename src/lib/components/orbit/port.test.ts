import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrbitSave, RunnerVoyage } from '$lib/apis/hermes';

const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);

import {
	alloyOf, crateOfRun, crateOpened, CRATES_KEPT, cratesOf, fleetOf, flightBonus, lootOf, MISSION_ALL_COINS, MISSION_COINS,
	missionDone, missionsOf, missionStreak, pilotLevel, pilotOf, planetCoins, takeCrates, takeMission
} from './orbit';
import { CRATES_FROM, reportHasCrate } from './pilots';
import { takePerk } from './perk';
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
		const since = CRATES_FROM + 60;
		const all = [...Array(20).keys()].map((i) => trip(`t${i}`, 'agy', since + i, { duration_s: i === 19 ? 3000 : 20 }));
		const crates = cratesOf(all, emptySave(), since + 100);
		expect(crates).toHaveLength(CRATES_KEPT);
		expect(crates.at(-1)).toMatchObject({ id: 't19', size: 2 });
		expect(lootOf(crates[0])).toEqual(lootOf({ ...crates[0] }));
		expect(lootOf(crates[0]).coins).toBeGreaterThan(20);
		// two weeks on, the mark of an opened one may be gone: so is the crate
		expect(cratesOf(all, emptySave(), since + 14 * 86400)).toEqual([]);
	});
	it('opens each crate once, wherever it stands, and loses none that started early and ended late', () => {
		const since = CRATES_FROM + 60;
		const all = [trip('long', 'codex', since, { tool_calls: 200 }), trip('root', 'officlaude', since + 50, { run: 'root-a1' })];
		const s = emptySave();
		expect(crateOfRun(all, { id: 'root-a1', agent: 'officlaude', at: 1 }).id).toBe('root');
		const got = takeCrates(s, [crateOfRun(all, { id: 'root-a1', agent: 'officlaude', at: 1 })]);
		expect(coinsOf(s)).toBe(got.coins);
		expect(crateOpened(s, 'root')).toBe(true);
		expect(cratesOf(all, s, since + 100).map((c) => c.id)).toEqual(['long']);
		expect(takeCrates(s, [crateOfRun(all, { id: 'root-a1', agent: 'officlaude', at: 1 })]).coins).toBe(0);
		expect(coinsOf(s)).toBe(got.coins);
	});
	it('takes what was opened up to one moment before as opened, and pays the way flown', () => {
		const old = [trip('a', 'agy', CRATES_FROM - 50), trip('b', 'agy', CRATES_FROM - 10)];
		expect(cratesOf(old, { ...emptySave(), n: { 'crate.at': CRATES_FROM - 50 } }, CRATES_FROM).map((c) => c.id)).toEqual(['b']);
		const near = crateOfRun([trip('x', 'agy', 9, { tool_calls: 14 })], { id: 'x', agent: 'agy', at: 9 });
		const far = { ...near, planets: 4 };
		expect(near.planets).toBe(0);
		expect(lootOf(far).coins - lootOf(near).coins).toBe(planetCoins(far));
	});
	it('gives a further round of a task a small parcel, and old or failed reports nothing', () => {
		const parcel = crateOfRun([], { id: 'r-a2', agent: 'codex', at: 5 });
		expect(parcel).toMatchObject({ parcel: true, who: 1 });
		expect(lootOf(parcel).coins).toBeLessThanOrEqual(40);
		const at = CRATES_FROM + 86400;
		expect(reportHasCrate('codex', at, at + 3600)).toBe(true);
		expect(reportHasCrate('codex', at, at + 4 * 86400)).toBe(false);
		expect(reportHasCrate('codex', CRATES_FROM - 1, CRATES_FROM + 60)).toBe(false);
		expect(reportHasCrate('somebody', at, at)).toBe(false);
	});
	it('asks for two real things and one game a day, the same all day, and for every one in time', () => {
		const days = Array.from({ length: 90 }, (_, i) => missionsOf(`day ${i}`));
		expect(days.every((d) => d.length === 3 && d.filter((m) => !m.game && m.href).length === 2 && d[2].game)).toBe(true);
		expect(days.every((d) => new Set(d.map((m) => m.key)).size === 3)).toBe(true);
		expect(new Set(days.flat().map((m) => m.game ?? m.key)).size).toBe(22);
		expect(missionsOf('2027-01-01')).toEqual(missionsOf('2027-01-01'));
		// an account without background tasks is never asked to send one
		expect(Array.from({ length: 90 }, (_, i) => missionsOf(`day ${i}`, false)).flat().some((m) => m.real === 'task')).toBe(false);
	});
	it('counts a real thing by what the server found, and rewards each of the three once', () => {
		const real = Array.from({ length: 30 }, (_, i) => missionsOf(`day ${i}`)).flat().find((m) => m.real)!;
		const s = emptySave();
		expect(missionDone(s, real, {})).toBe(false);
		expect(missionDone(s, real, { [real.real!]: 1 })).toBe(true);
		// a play is counted by the save itself, whatever the server found
		const play = Array.from({ length: 90 }, (_, i) => missionsOf(`day ${i}`)).flat().find((m) => m.key === 'check-n')!;
		expect(missionDone(s, play, { ask: 9 })).toBe(false);
		takePerk(s, 'check', 'run-1', 60);
		expect(missionDone(s, play, {})).toBe(true);
		s.n = {};
		expect([takeMission(s, 0), takeMission(s, 0), takeMission(s, 1), takeMission(s, 2), takeMission(s, 2)]).toEqual([false, false, false, true, false]);
		expect(coinsOf(s)).toBe(3 * MISSION_COINS + MISSION_ALL_COINS);
	});
	it('puts shards for 星牌秘境 in every big crate', () => {
		const crate = (id: string, size: 0 | 1 | 2) => lootOf({ id, who: 0, at: 1, title: '', size, planets: 0 }).shards;
		const all = [0, 1, 2].map((size) => Array.from({ length: 200 }, (_, i) => crate(`t${i}`, size as 0 | 1 | 2)).reduce((a, b) => a + b));
		expect(all[2]).toBeGreaterThan(all[1]);
		expect(all[1]).toBeGreaterThan(all[0]);
		expect(all[2] / 200).toBeGreaterThan(6);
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
	it('is shared: the second to open it joins, and it closes with the last', async () => {
		api.getOrbitState.mockResolvedValue({ ...emptySave(), n: { 'coin.in': 70 } });
		await openSave('u1');
		change((s) => earn(s, 30));
		await openSave('u1');
		// asked once: the answer is fresh, and what was earned meanwhile is not set back
		expect(api.getOrbitState).toHaveBeenCalledTimes(1);
		expect(coinsOf(get(save))).toBe(100);
		closeSave('u1');
		change((s) => earn(s, 1));
		closeSave('someone else');
		closeSave('u1');
		expect(api.saveOrbitState.mock.calls.at(-1)?.[1].n['coin.in']).toBe(101);
		api.saveOrbitState.mockClear();
		closeSave('u1');
		expect(api.saveOrbitState).not.toHaveBeenCalled();
	});
});
