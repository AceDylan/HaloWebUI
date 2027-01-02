import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { HermesJob, OrbitCrew, OrbitSave } from '$lib/apis/hermes';

vi.mock('$lib/apis/hermes', () => ({}));

import { brew, pictureOf } from './alchemy-data';
import {
	ALCHEMY_SCHOOLS,
	alchemySchoolOf,
	enrichedPromptOf,
	previewPot,
	SPARK_KEY,
	SPARK_SCORE_BONUS,
	workSparkOf
} from './alchemy-mastery';
import { energyOf, routesOf, sectorsOf, worthOf } from './cargo-data';
import {
	ALL_GREEN_BONUS,
	cargoNetworkOf,
	cargoOrderMark,
	cargoOrdersOf,
	claimCargoOrder,
	optimizePower,
	SECTOR_LINK_BONUS
} from './cargo-synergy';
import { addToday, emptySave, num, stockOf, today } from './save';
import {
	CHAIN_REFILL_CAP,
	isFavoriteFace,
	pickRefillTool,
	shouldRefillOnChain
} from './stack-perks';
import * as tower from './tower-engine';
import {
	activeTowerSynergies,
	nextTargetMode,
	targetModeName,
	sortTargets,
	TOWER_SUPPORTS,
	unlockedTowerSupports
} from './tower-synergy';
import { weapons } from './voyage-data';
import * as voyage from './voyage-engine';
import {
	activeVoyageSynergies,
	completesVoyageSynergy,
	synergyWeaponBonus,
	unlockedVoyageContracts,
	VOYAGE_CONTRACTS
} from './voyage-synergy';
import { wearOf } from './wear';
import { patPet, PET_PAT_COINS, PET_PAT_KEY, petGreetingOf, workPulsesOf } from './work-pulse';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

describe('星港第二批深化：资源与存档键约束', () => {
	it('references only existing webp assets and backend-valid save keys', () => {
		const arts = [
			...TOWER_SUPPORTS.map((s) => s.art),
			...VOYAGE_CONTRACTS.map((c) => c.art),
			...workPulsesOf({
				save: emptySave(),
				todayCounts: { task: 1, draw: 1, ask: 1, discuss: 1, paper: 1 },
				runningTasks: 1,
				runningWork: 1,
				crewBook: { calls: { today: { gpt: { n: 10, cost: 0, bad: 0, ms: 100 } }, faults: [], feed: [], running: [], week: {}, month: {}, hours: {}, rooms: {} } } as unknown as OrbitCrew,
				onDutyCount: 4
			}).map((p) => p.art)
		];
		expect(arts.filter((name) => !existsSync(`static/static/port/${name}.webp`))).toEqual([]);

		for (const key of [cargoOrderMark(0), cargoOrderMark(1), cargoOrderMark(2), SPARK_KEY, PET_PAT_KEY]) {
			expect(KEY_RE.test(key), key).toBe(true);
		}
	});
});

describe('星际塔防：阵型协同、集火策略与真活支援', () => {
	it('detects board synergies accurately and orders targets by TargetMode', () => {
		expect(activeTowerSynergies([{ id: 1, k: 'cannon', x: 1, y: 1 }])).toEqual([]);
		const syns = activeTowerSynergies([
			{ id: 1, k: 'frost', x: 2, y: 2 },
			{ id: 2, k: 'laser', x: 3, y: 2 },
			{ id: 3, k: 'tesla', x: 4, y: 2 },
			{ id: 4, k: 'drone', x: 6, y: 6 },
			{ id: 5, k: 'cannon', x: 7, y: 6 },
			{ id: 6, k: 'rocket', x: 7, y: 7 }
		]).map((s) => s.id);
		expect(syns).toEqual(
			expect.arrayContaining(['shatter', 'superconduct', 'spotter', 'crossfire', 'overcharge', 'firewall'])
		);

		expect(nextTargetMode('cannon')).toBe('strong');
		// a beam left to itself already takes the thickest: the name says so, and a press moves on from there
		expect(targetModeName('laser')).toBe('血最厚');
		expect(nextTargetMode('laser')).toBe('weak');
		expect(targetModeName('rocket')).toBe('前排最密处');
		expect(nextTargetMode('cannon', 'special')).toBe('first');

		const foes = [
			{ id: 1, d: 8, hp: 50, max: 100, boss: -1, k: 0 },
			{ id: 2, d: 4, hp: 220, max: 220, boss: 0, k: 0 },
			{ id: 3, d: 5, hp: 20, max: 80, boss: -1, k: 1 }, // fly
			{ id: 4, d: 3, hp: 90, max: 90, boss: -1, k: 11 } // gold
		];
		const traits = (f: (typeof foes)[number]) =>
			f.k === 11 ? ('gold' as const) : f.k === 1 ? ('fly' as const) : undefined;
		expect(sortTargets(foes, 'first', traits)[0].id).toBe(1);
		expect(sortTargets(foes, 'strong', traits)[0].id).toBe(2);
		expect(sortTargets(foes, 'weak', traits)[0].id).toBe(3);
		expect(sortTargets(foes, 'special', traits).map((f) => f.id)).toEqual([4, 3, 2, 1]);
	});

	it('applies real-work support bonuses and supports chip rerolls while keeping JSON determinism', () => {
		expect(unlockedTowerSupports({}, 0, 0)).toEqual([]);
		expect(unlockedTowerSupports({ task: 1, ask: 1, discuss: 1, draw: 1, paper: 1 }, 0, 0)).toHaveLength(5);

		const r = tower.start({
			mode: 'quick',
			map: 0,
			seed: 42,
			pilot: 0,
			pilotLevel: 3,
			waves: 8,
			energy: 170,
			research: {},
			support: 'task'
		});
		expect(r.energy).toBe(190);
		expect(r.rerolls).toBe(1);

		tower.extraOffer(r);
		expect(r.offer?.length).toBe(3);
		const before = [...(r.offer ?? [])];
		expect(tower.rerollOffer(r)).toBe(true);
		expect(r.rerolls).toBe(0);
		expect(r.offer).not.toEqual(before);
		expect(tower.rerollOffer(r)).toBe(false);

		// Drone marks target; overcharge heats laser faster next to tesla; serializable round stays deterministic.
		const r2 = tower.start({
			mode: 'quick',
			map: 0,
			seed: 19,
			pilot: 1,
			pilotLevel: 1,
			waves: 8,
			energy: 500,
			research: {},
			support: 'discuss'
		});
		expect(r2.charge).toBeCloseTo(0.4);
		const laser = tower.place(r2, 'laser', 1, 1);
		const tesla = tower.place(r2, 'tesla', 2, 1);
		expect(laser && tesla).toBeTruthy();
		if (laser) tower.setTarget(laser, 'strong');
		tower.callWave(r2);
		for (let i = 0; i < 60; i++) tower.step(r2, 1 / 30);
		const clone: tower.Round = JSON.parse(JSON.stringify(r2));
		for (let i = 0; i < 180; i++) {
			tower.step(r2, 1 / 30);
			tower.step(clone, 1 / 30);
		}
		expect(clone.energy).toBe(r2.energy);
		expect(clone.foes.map((f) => [f.id, f.hp, f.marked])).toEqual(r2.foes.map((f) => [f.id, f.hp, f.marked]));
	});
});

describe('星际远征：双武器星轨共鸣与真活航程契约', () => {
	const baseSetup = (more: Partial<voyage.Setup> = {}): voyage.Setup => ({
		mode: 'chapter',
		chapter: 0,
		seed: 101,
		pilot: 0,
		pilotLevel: 3,
		modules: {},
		training: {},
		arsenal: weapons.map((w) => w.id),
		mutators: [],
		...more
	});

	it('activates weapon synergies and hints matching choices on level-up', () => {
		expect(activeVoyageSynergies({ petal: 1 })).toEqual([]);
		expect(completesVoyageSynergy({ petal: 1 }, 'star')?.id).toBe('petal_star');
		expect(completesVoyageSynergy({ petal: 1, star: 1 }, 'star')).toBeNull();

		const syns = activeVoyageSynergies({ petal: 2, star: 1, bolt: 1 });
		expect(syns.map((s) => s.id)).toEqual(['petal_star', 'bolt_star']);
		expect(synergyWeaponBonus(syns, 'petal')).toBeCloseTo(0.12);
	});

	it('applies real-work contracts in chapter/endless and ignores them in daily mode', () => {
		expect(unlockedVoyageContracts({ task: 1, discuss: 1, ask: 1, draw: 1, paper: 1 })).toHaveLength(5);

		const chapterRun = voyage.start(baseSetup({ contract: 'task' }));
		expect(chapterRun.rerolls).toBe(1);
		expect(chapterRun.charge).toBeCloseTo(0.35);

		const dailyWith = voyage.start(baseSetup({ mode: 'daily', contract: 'task', mutators: ['swarm'] }));
		const dailyWithout = voyage.start(baseSetup({ mode: 'daily', mutators: ['swarm'] }));
		expect(dailyWith.rerolls).toBe(dailyWithout.rerolls);
		expect(dailyWith.charge).toBe(dailyWithout.charge);
		expect(dailyWith.stats).toEqual(dailyWithout.stats);

		// Synergies update live stats when second weapon is equipped.
		const run = voyage.start(baseSetup());
		const critBefore = run.stats.crit;
		run.gear.star = 1;
		// Trigger reckon through choosing a dummy heal choice
		run.state = 'pick';
		run.choices = [{ kind: 'heal', id: '', level: 0 }];
		voyage.choose(run, 0);
		expect(run.synergies.map((s) => s.id)).toContain('petal_star');
		expect(run.stats.crit).toBeCloseTo(critBefore + 0.06);
	});
});

describe('星际物流：星区联运、一键最优配电与每日贸易单', () => {
	const now = Date.parse('2027-01-02T10:00:00+08:00');
	const makeJob = (id: string, slot: number, hours: number, late = false): HermesJob =>
		({
			id,
			name: `任务-${id}`,
			repeat: { times: null, completed: 40 },
			enabled: true,
			state: 'scheduled',
			created_at: new Date(now - 40 * hours * 3600_000).toISOString(),
			last_run_at: new Date(now - hours * 1800_000).toISOString(),
			next_run_at: new Date(now + hours * 1800_000).toISOString(),
			last_status: late ? 'error' : 'ok',
			schedule_display: `${slot}`
		}) as HermesJob;

	it('computes sector link + allGreen bonuses and turns off allGreen when a route breaks', () => {
		const routes = [
			{ ...routesOf([makeJob('a', 0, 2)], now)[0], id: 'a', slot: 0 },
			{ ...routesOf([makeJob('b', 1, 2)], now)[0], id: 'b', slot: 1 },
			{ ...routesOf([makeJob('c', 3, 6)], now)[0], id: 'c', slot: 3 },
			{ ...routesOf([makeJob('d', 6, 12)], now)[0], id: 'd', slot: 6 }
		];
		const net = cargoNetworkOf(routes);
		expect(net.linkedSectors).toEqual([0]);
		expect(net.allGreen).toBe(true);
		expect(net.bonusFor(0)).toBeCloseTo(SECTOR_LINK_BONUS + ALL_GREEN_BONUS);
		expect(net.bonusFor(1)).toBeCloseTo(ALL_GREEN_BONUS);

		const broken = cargoNetworkOf([...routes.slice(0, 3), { ...routes[3], late: true }]);
		expect(broken.allGreen).toBe(false);
		expect(broken.brokenCount).toBe(1);
		expect(broken.bonusFor(0)).toBeCloseTo(SECTOR_LINK_BONUS);
	});

	it('optimizes energy allocation for maximum daily revenue and pays daily orders once', () => {
		const s: OrbitSave = { ...emptySave(), n: { 'cargo.cell': 1 } }; // energy = 5
		const fast = { ...routesOf([makeJob('fast', 0, 1)], now)[0], id: 'fast', slot: 0, hours: 1 };
		const slow = { ...routesOf([makeJob('slow', 3, 24)], now)[0], id: 'slow', slot: 3, hours: 24 };
		const paused = { ...routesOf([makeJob('off', 6, 0.5)], now)[0], id: 'off', slot: 6, hours: 0.5, on: false };
		const routes = [fast, slow, paused];
		const secs = sectorsOf(s, routes);
		const net = cargoNetworkOf(routes);
		const best = optimizePower(s, routes, secs, net);

		expect(Object.values(best).reduce((a, b) => a + b, 0)).toBe(energyOf(s));
		expect(best.fast).toBe(3);
		expect(best.slow).toBe(2);
		expect(best.off).toBeUndefined();

		const daily = (pow: Record<string, number>) =>
			routes
				.filter((r) => r.on)
				.reduce((sum, r) => sum + (24 / r.hours) * worthOf(s, r, pow, secs, net.bonusFor(Math.floor(r.slot / 3))), 0);
		expect(daily(best)).toBeGreaterThan(daily({ slow: 3, fast: 2 }));

		// Orders: claim once
		addToday(s, 'cargo', 6);
		addToday(s, 'pipe', 1);
		const orders = cargoOrdersOf(s, cargoNetworkOf([fast, { ...fast, id: 'fast2', slot: 1 }]));
		expect(orders.every((o) => o.done && !o.claimed)).toBe(true);
		const coinsBefore = num(s, 'coin.in');
		expect(claimCargoOrder(s, orders[0])).toBe(true);
		expect(claimCargoOrder(s, orders[0])).toBe(false);
		expect(num(s, 'coin.in') - coinsBefore).toBe(orders[0].coins);
		expect(stockOf(s, 'shard')).toBe(orders[0].shards);
	});
});

describe('灵感炼金大师流派与寻宝偏爱闪卡', () => {
	it('detects master schools, preserves pictureOf matching, and computes live preview & spark', () => {
		expect(ALCHEMY_SCHOOLS).toHaveLength(6);
		// who-0 (古风), place-4 (古风), style-0 (古风), light-10 (古风) -> guofeng master school
		const ids = ['who-0', 'place-4', 'style-0', 'light-10'];
		const b = brew(ids);
		const school = alchemySchoolOf(b);
		expect(school?.id).toBe('guofeng');

		const enriched = enrichedPromptOf(b, school);
		expect(enriched).toContain(school!.flavor);
		// Crucially, recipe-book artwork recognition still finds images drawn from the enriched prompt.
		expect(pictureOf(b, [{ id: 'img1', prompt: enriched, createdAt: 10 }])?.id).toBe('img1');

		const prev = previewPot(ids, false);
		const prevSpark = previewPot(ids, true);
		expect(prev.ready).toBe(true);
		expect(prev.school?.id).toBe('guofeng');
		expect(prevSpark.score).toBe(Math.min(100, prev.score + SPARK_SCORE_BONUS));

		expect(workSparkOf({}, false).available).toBe(false);
		expect(workSparkOf({ draw: 1, ask: 1 }, false)).toMatchObject({ available: true, source: '生图 + 精答' });
		expect(workSparkOf({ draw: 1 }, true).available).toBe(false);
	});

	it('identifies favorite gallery tiles and refills depleted tools on 3x/6x chains up to cap', () => {
		expect(isFavoriteFace({ src: 'a', name: 'A', image: { id: '1', url: 'u', prompt: 'p', model: 'm', size: '', createdAt: 1, favorite: true } })).toBe(true);
		expect(isFavoriteFace({ src: 'b', name: 'B', image: null })).toBe(false);

		expect(pickRefillTool({ undo: 1, mix: 0, hand: 1 })).toBe('mix');
		expect(pickRefillTool({ undo: 1, mix: 1, hand: 0 })).toBe('hand');
		expect(pickRefillTool({ undo: 1, mix: 1, hand: 1 })).toBe('undo');

		expect(shouldRefillOnChain(2, 0)).toBe(false);
		expect(shouldRefillOnChain(3, 0)).toBe(true);
		expect(shouldRefillOnChain(6, 1)).toBe(true);
		expect(shouldRefillOnChain(9, CHAIN_REFILL_CAP)).toBe(false);
	});
});

describe('星港大厅：真活共鸣总览与装扮宠物互动', () => {
	it('aggregates active real-work pulses and pays daily pet pat bonus once', () => {
		expect(
			workPulsesOf({
				save: emptySave(),
				todayCounts: {},
				runningTasks: 0,
				runningWork: 0,
				crewBook: null,
				onDutyCount: 0
			})
		).toEqual([]);

		const pulses = workPulsesOf({
			save: emptySave(),
			todayCounts: { task: 1, draw: 1, ask: 1, discuss: 1 },
			runningTasks: 1,
			runningWork: 0,
			crewBook: null,
			onDutyCount: 4
		});
		expect(pulses.map((p) => p.id)).toEqual(
			expect.arrayContaining(['deck', 'squad', 'fishing', 'tower', 'voyage', 'alchemy', 'gate'])
		);

		const s = emptySave();
		expect(patPet(s)).toBe(PET_PAT_COINS);
		expect(patPet(s)).toBe(0);
		expect(today(s, PET_PAT_KEY)).toBe(1);
		expect(num(s, 'coin.in')).toBe(PET_PAT_COINS);

		const cat = wearOf('pet-cat')!;
		expect(petGreetingOf(cat, { draw: 1 }, 1, 2, 0)).toContain('后台还有 1 艘任务船');
		expect(petGreetingOf(cat, { draw: 1 }, 0, 0, 0)).toContain('颜料香');
	});
});
