// Unit tests for HaloWebUI ↔ 星港 depth & synergy upgrades:
// 1. Gate 4-partner team synergies
// 2. Deck real-work boons, HaloWebUI events & campfire morph
// 3. Squad HaloWebUI workbench tool drops, equip/unequip/merge/sell & combat effects
// 4. Fishing multi-tide detection & Diner Fever / real-work crew guest thank-you tips
// 5. Base themed district combos & hot project lot attraction
import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { CityRows, OrbitCrew } from '$lib/apis/hermes';

vi.mock('$lib/apis/hermes', () => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getOrbitCrew: vi.fn()
}));

import { claimCombos, comboBonusOf, combosOf, combosWaiting, DISTRICT_COMBOS } from './base-combos';
import { incomeOf, START, type Item } from './base-data';
import { availableBoonsOf, WORK_BOONS } from './deck-boons';
import { cardOf } from './deck-data';
import * as deck from './deck-engine';
import { choose, stories, storyOf } from './deck-events';
import { CREW_GUEST, dishes } from './diner-data';
import * as diner from './diner-engine';
import { activeTidesOf, fishingTideOf } from './fishing-tide';
import { Folk } from './folk';
import { gateStage, sheetOf, type Stage } from './gate-data';
import { act, burst, foesOf, hit, run, startFight, teamOf } from './gate-engine';
import { nearSynergyOf, synergiesOf } from './gate-synergy';
import { groundFor, originOf } from './ground';
import type { HeroId } from './heroes';
import { fleetOf } from './orbit';
import { seeded } from './rand';
import { emptySave } from './save';
import { squadTools, starterToolOf, TOOL_BAG_MAX, TOOL_SLOTS } from './squad-data';
import * as squad from './squad-engine';

const hasArt = (name: string) => existsSync(`static/static/port/${name}.webp`);

describe('新增美术资源校验', () => {
	it('only references real existing port art assets', () => {
		const names = [
			...WORK_BOONS.map((b) => b.icon),
			...stories.map((s) => s.art),
			...squadTools.map((t) => t.art),
			...DISTRICT_COMBOS.map((c) => c.art),
			...synergiesOf(['claude', 'codex', 'agy', 'gpt'], new Set(['claude', 'codex', 'agy', 'gpt'])).map((s) => s.icon),
			...synergiesOf(['hermes', 'halo', 'image', 'minimax']).map((s) => s.icon)
		];
		expect([...new Set(names)].filter((n) => !hasArt(n))).toEqual([]);
	});
});

describe('星门讨伐协作羁绊', () => {
	const team = (ids: HeroId[], level = 20) =>
		ids.map((id) => ({ name: id, sheet: sheetOf(id, { level, rise: 0 }, []) }));
	const stage: Stage = gateStage(0, 1, 2);

	it('detects HaloWebUI role synergies, full-duty synergy, and elemental synergies', () => {
		const duty = new Set<HeroId>(['claude', 'codex', 'agy', 'gpt']);
		const s1 = synergiesOf(['claude', 'codex', 'agy', 'gpt'], duty);
		expect(s1.map((s) => s.id)).toContain('runners');
		expect(s1.map((s) => s.id)).toContain('duty');
		expect(s1.find((s) => s.id === 'runners')?.tier).toBe(2);

		const s2 = synergiesOf(['hermes', 'halo', 'jev', 'index']);
		expect(s2.find((s) => s.id === 'core')?.tier).toBe(2);

		const s3 = synergiesOf(['image', 'minimax', 'gemini', 'gpt']);
		expect(s3.find((s) => s.id === 'studio')?.tier).toBe(2);
		expect(s3.find((s) => s.id === 'roundtable')?.tier).toBe(1);

		const near = nearSynergyOf(['hermes', 'claude', 'codex', 'agy']);
		expect(near?.id).toBe('core');
	});

	it('applies core wave-start DEF shred, studio ult energy refund, and duty starting energy in combat', () => {
		const coreFight = startFight(stage, team(['hermes', 'halo', 'jev', 'index']), 11);
		expect(foesOf(coreFight).every((f) => f.fx.some((fx) => fx.id === 'syn.core' && fx.def === -10))).toBe(true);

		const studioFight = startFight(stage, team(['image', 'minimax', 'gpt', 'claude']), 13);
		run(studioFight);
		const [img, mini] = teamOf(studioFight);
		img.energy = img.full;
		mini.energy = 0;
		burst(studioFight, img.uid, foesOf(studioFight)[0].uid);
		expect(mini.energy).toBeGreaterThanOrEqual(5);

		const dutySet = new Set<HeroId>(['claude', 'codex', 'agy', 'gpt']);
		const plainFight = startFight(stage, team(['claude', 'codex', 'agy', 'gpt']), 17);
		const dutyFight = startFight(stage, team(['claude', 'codex', 'agy', 'gpt']), 17, dutySet);
		expect(dutyFight.units[0].atk).toBeGreaterThan(plainFight.units[0].atk);
		expect(dutyFight.units[0].energy).toBeGreaterThan(plainFight.units[0].energy);
		// Ensure normal actions still run cleanly after synergy start
		run(dutyFight);
		expect(act(dutyFight, 'basic', foesOf(dutyFight)[0].uid).length).toBeGreaterThan(0);
	});

	it('advances all allies on break when prism (4 distinct elements) is active', () => {
		const ids: HeroId[] = ['claude', 'codex', 'agy', 'gpt'];
		expect(synergiesOf(ids).some((s) => s.id === 'prism')).toBe(true);
		const f = startFight(stage, team(ids), 19);
		run(f);
		const boss = foesOf(f)[0];
		const striker = teamOf(f)[0];
		const ally = teamOf(f)[1];
		ally.av = 80;
		boss.weak = [striker.el];
		boss.tough = 5;
		hit(f, striker, boss, { k: 0.1, kind: 'basic', tough: 10 });
		expect(boss.broken).toBe(true);
		expect(ally.av).toBeLessThan(80);
	});
});

describe('星牌秘境真活祝愿、奇遇与营火重铸', () => {
	const fresh = (over: Partial<deck.Start> = {}) =>
		deck.setOut(emptySave(), { hero: 0, mate: '', heat: 0, mode: 'climb', day: '2027-01-02', seed: 23, ...over });

	it('unlocks work boons from real HaloWebUI usage today', () => {
		const crewBook = {
			calls: { today: { 'gpt-chat': { n: 18, bad: 0, gone: 0, ms: 1200, tokens: 1000, cost: 0.1 } } },
			halo: { today: {}, week: {}, month: {}, rooms: {} }
		} as unknown as OrbitCrew;
		const boons = availableBoonsOf({
			runningTasks: 1,
			today: { draw: 2, ask: 1, discuss: 1, paper: 1 },
			crewBook
		});
		expect(boons.map((b) => b.id)).toEqual(['task', 'draw', 'ask', 'discuss', 'paper', 'gateway']);
		expect(availableBoonsOf({})).toEqual([]);
	});

	it('applies work boons in climb mode and ignores them in daily mode', () => {
		const dailyRun = fresh({ mode: 'daily', boon: 'task' });
		expect(dailyRun.boon).toBeUndefined();

		const taskRun = fresh({ boon: 'task' });
		deck.enter(taskRun, deck.waysOn(taskRun)[0]);
		expect(taskRun.fight!.hand.length).toBe(6);
		expect(taskRun.fight!.block).toBeGreaterThanOrEqual(5);

		const askRun = fresh({ boon: 'ask' });
		deck.enter(askRun, deck.waysOn(askRun)[0]);
		expect(askRun.fight!.foes.every((f) => (f.st.vul ?? 0) >= 1)).toBe(true);

		const paperRun = fresh({ boon: 'paper' });
		deck.enter(paperRun, deck.waysOn(paperRun)[0]);
		expect(paperRun.fight!.st.dex).toBe(1);
		expect(paperRun.fight!.pages).toBe(2);

		const discussRun = fresh({ boon: 'discuss' });
		deck.enter(discussRun, deck.waysOn(discussRun)[0]);
		const f = discussRun.fight!;
		f.foes[0].hp = 500;
		f.foes[0].max = 500;
		f.energy = 10;
		f.hand = [1, 2, 3, 4].map((u) => ({ u: 8000 + u, id: 'c-corner', up: false }));
		for (const one of [...f.hand]) deck.playCard(discussRun, one.u, f.foes[0].u);
		// 4 zero-cost cards played → discuss boon refunds +1 energy
		expect(f.energy).toBe(11);
	});

	it('supports campfire morph and HaloWebUI-themed deck events', () => {
		const run = fresh({ boon: 'task' });
		run.room = { kind: 'rest', done: '' };
		deck.rest(run, 'morph');
		expect(run.ask).toEqual({ what: 'morph', n: 1 });
		const basic = run.deck.find((h) => cardOf(h.id).rare === 0)!;
		const oldId = basic.id;
		deck.answer(run, basic.u);
		expect(run.ask).toBeNull();
		expect(basic.id).not.toBe(oldId);
		// one step up, not straight to the best
		expect(cardOf(basic.id).rare).toBe(1);

		// Terminal event with `task` boon upgrades without HP loss
		const evRun = fresh({ boon: 'task' });
		const hpBefore = evRun.hp;
		evRun.room = { kind: 'event', id: 'terminal', said: '' };
		choose(evRun, 0);
		expect(evRun.hp).toBe(hpBefore);
		expect(evRun.ask).toEqual({ what: 'up', n: 1 });

		// Verify all 4 new events are registered
		for (const id of ['terminal', 'prompts', 'router', 'gallery']) {
			expect(storyOf(id).id).toBe(id);
		}
	});
});

describe('小队演武 HaloWebUI 工作台装备系统', () => {
	it('gifts a starter tool from today real work and equips/unequips/preserves on merge & sell', () => {
		expect(starterToolOf({ asks: 1 })?.id).toBe('answer');
		expect(starterToolOf({ runningTasks: 1 })?.id).toBe('wrench');
		expect(starterToolOf({ discussions: 1 })?.id).toBe('review');
		expect(starterToolOf({ papers: 1 })?.id).toBe('vault');
		expect(starterToolOf({ draws: 1 })?.id).toBe('search');
		expect(starterToolOf({})).toBeNull();

		const g = squad.newGame(7, 1, 0, 'answer');
		g.gold = 99;
		g.bag = ['answer', 'search', 'review'];
		g.shop = [1, 1, 1, -1, -1];
		squad.hire(g, 0);
		squad.hire(g, 1);
		expect(squad.equip(g, g.units[0], 0)).toBe(true); // answer on unit 0
		expect(squad.equip(g, g.units[0], 0)).toBe(true); // search on unit 0 (now full = 2)
		expect(squad.equip(g, g.units[0], 0)).toBe(false); // slot limit enforced
		expect(squad.equip(g, g.units[1], 0)).toBe(true); // review on unit 1
		expect(g.bag).toEqual([]);

		// Hiring 3rd copy merges into 2-star, keeps 2 tools and returns overflow 3rd tool to bag!
		const merged = squad.hire(g, 2);
		expect(merged.made?.star).toBe(2);
		expect(merged.made?.tools).toHaveLength(TOOL_SLOTS);
		expect(g.bag).toHaveLength(1);

		// Unequipping returns tool to bag; selling unit returns remaining tools to bag
		expect(squad.unequip(g, g.units[0], 0)).toBe(true);
		expect(g.bag).toHaveLength(2);
		squad.dismiss(g, g.units[0]);
		expect(g.bag).toHaveLength(3);
	});

	it('never throws a tool away when the toolbox is full', () => {
		const g = squad.newGame(7, 1, 0);
		g.bag = Array(TOOL_BAG_MAX).fill('answer');
		const worn: squad.Unit = { id: 90, who: 1, star: 1, x: 0, y: -1, tools: ['search', 'review'] };
		g.units = [worn];
		expect(squad.unequip(g, worn, 0)).toBe(false);
		expect(worn.tools).toEqual(['search', 'review']);
		squad.dismiss(g, worn);
		expect(g.bag).toHaveLength(TOOL_BAG_MAX + 2);
	});

	it('drops a tool on milestone wins and applies tool stats in combat', () => {
		const g = squad.newGame(12);
		g.round = 3;
		const drop = squad.advance(g, true);
		expect(drop).toBeTruthy();
		expect(g.bag).toContain(drop);

		const plainUnit: squad.Unit = { id: 1, who: 1, star: 1, x: 2, y: 0 };
		const gearedUnit: squad.Unit = { id: 2, who: 1, star: 1, x: 2, y: 0, tools: ['context', 'search'] };
		const foes = squad.enemiesOf(1, 5);
		const fPlain = squad.startFight([plainUnit], foes, 9);
		const fGear = squad.startFight([gearedUnit], foes, 9);
		const uPlain = fPlain.all.find((u) => u.side === 0)!;
		const uGear = fGear.all.find((u) => u.side === 0)!;
		expect(uGear.max).toBeGreaterThan(uPlain.max * 1.25);
		expect(uGear.shield).toBeGreaterThan(0);
		expect(uGear.range).toBe(uPlain.range + 1);
		expect(uGear.every).toBeLessThan(uPlain.every);
	});
});

describe('星海垂钓多潮汐 & 星海餐厅满堂红与真活谢礼', () => {
	it('returns all simultaneous real-work fishing tides while keeping primary fishingTideOf compatible', () => {
		const crewBook = {
			calls: { today: { 'gpt-chat': { n: 40, bad: 0, gone: 0, ms: 900, tokens: 0, cost: 0 } }, faults: [] },
			halo: { today: {}, week: {}, month: {}, rooms: {} }
		} as unknown as OrbitCrew;
		const input = { runningTasks: 1, today: { draw: 2, ask: 1 }, crewBook };
		const all = activeTidesOf(input);
		expect(all.map((t) => t.weather)).toEqual(['meteor', 'aurora', 'storm']);
		expect(fishingTideOf(input)?.weather).toBe('meteor');
	});

	it('triggers Diner Fever at 6 combo (no burning, faster cooking) and grants crew guest tips', () => {
		const e = diner.start({
			seed: 9,
			menu: dishes.slice(0, 4).map((d) => d.id),
			seats: 4,
			slots: [3, 3, 3, 3],
			fire: 1,
			patience: 1,
			chef: 0,
			waiter: 0,
			price: 1,
			mastery: {},
			crowd: 0,
			tip: 1,
			crew: [0]
		});
		const dish = e.setup.menu[0];
		// Seed a seated real-work crew guest with 6 dishes to test both Fever and Crew Tip
		e.sittings.push({
			id: 99,
			guest: CREW_GUEST,
			seat: 0,
			order: Array.from({ length: 6 }, () => ({ dish, done: false })),
			left: 35,
			patience: 40,
			paid: 0,
			bye: 0,
			happy: true
		});
		for (let i = 0; i < 6; i++) {
			const pan: diner.Pan = { id: 500 + i, stove: 0, dish, done: 1, stood: 0, burnt: false };
			e.pans.push(pan);
			expect(diner.carry(e, pan)).toBe('served');
		}
		expect(e.combo).toBe(6);
		expect(e.fevers).toBe(1);
		expect(e.fever).toBe(diner.FEVER_SECONDS);
		expect(e.crewTips.shards).toBe(2);

		// During Fever, ready pan on burnable stove does not burn
		const hotPan: diner.Pan = { id: 600, stove: 0, dish, done: 1, stood: 0, burnt: false };
		e.pans.push(hotPan);
		diner.step(e, 5);
		expect(hotPan.burnt).toBe(false);
		expect(hotPan.stood).toBe(0);
	});
});

describe('星港建设主题街区组合与活跃大楼吸引', () => {
	const nobody = fleetOf([]);

	it('activates themed district combos across deck & city, boosts income, and pays discovery coins once', () => {
		const s = { ...emptySave(), n: { 'lv.diner': 2, 'deco.snack': 1, 'deco.wheel': 1, 'deco.swing': 1, 'deco.books': 2, 'deco.cabin': 1, 'deco.windmill': 1 } };
		const ground = groundFor(10);
		const baseItems: Item[] = [...START, { kind: 'diner', x: 0, y: 0 }];
		const baseIncome = incomeOf(s, baseItems, nobody);
		expect(baseIncome.combos).toEqual({ pct: 0, count: 0 });

		// Put snack next to diner → 星光夜市街; wheel + swing → 星光游乐园
		const comboItems: Item[] = [
			...baseItems,
			{ kind: 'snack', x: 2, y: 0 },
			{ kind: 'wheel', x: 0, y: 5 },
			{ kind: 'swing', x: 1, y: 5 }
		];
		const boosted = incomeOf(s, comboItems, nobody);
		expect(boosted.combos.count).toBe(2);
		expect(boosted.combos.pct).toBe(18);
		expect(boosted.rate).toBeGreaterThan(baseIncome.rate * 1.15);

		// Claiming discovery coins pays once
		const waiting = combosWaiting(s, comboItems, ground, false);
		expect(waiting.map((c) => c.id)).toEqual(['nightmarket', 'carnival']);
		const paid = claimCombos(s, waiting);
		expect(paid).toBe(180 + 260);
		expect(combosWaiting(s, comboItems, ground, false)).toEqual([]);
		expect(claimCombos(s, waiting)).toBe(0);

		// City lot combo: books + bench beside city-library (block 1-3)
		const rows: CityRows = { library: [10, 2, 1, 4, 1] };
		const lib = originOf('1-3');
		const cityItems: Item[] = [...START, { kind: 'books', x: lib.x - 1, y: lib.y }, { kind: 'bench', x: lib.x - 1, y: lib.y + 1 }];
		const states = combosOf(s, cityItems, ground, true);
		expect(states.find((c) => c.id === 'reading')?.active).toBe(true);
		expect(comboBonusOf(cityItems, ground, true).pct).toBe(8);
		expect(incomeOf(s, cityItems, nobody, rows).combos.count).toBe(1);
	});

	it('accepts hotLots in Folk world and steers walkers validly', () => {
		const ground = groundFor(10);
		const folk = new Folk(undefined, seeded(42));
		folk.set({ items: START, ground, city: true, night: false, life: 'busy', hotLots: new Set(['city-tower', 'city-lab']) });
		folk.people([0, 1, 2]);
		for (let i = 0; i < 120; i++) folk.tick(0.25);
		expect(folk.walkers).toHaveLength(3);
		for (const w of folk.walkers) {
			expect(Number.isFinite(w.x) && Number.isFinite(w.y)).toBe(true);
		}
	});
});
