import { existsSync } from 'node:fs';
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(async (_: string, s: unknown) => s), getOrbitCrew: vi.fn() }));

import { artOf, feats } from './feats';
import {
	BAG_MOST, bagOf, capAt, dustOf, elements, elList, faultKey, faultSpoils, faultStage, fighters, type Gear, GEAR_MOST, gatesDone, gateSpoils, gateStage, gateStars, grownOf, mines, mineStage, noSpoils, openGate, openTier, packGear, planOf, powerFor, putBag, putPlan, raiseGear, rise, riseReady, rollGear, ROUNDS, sets, sheetOf, slots, soulsOf, type Stage, stageId, STAGES, STARTERS, stow, topLevel, towerStage, twists, unpackGear, wornBy, worlds
} from './gate-data';
import { act, autoMove, autoUlt, breakPreviewOf, burst, canSkill, type Fight, foesOf, give, hit, orderOf, playOut, ready, run, startFight, teamOf, type Unit } from './gate-engine';
import { kits } from './gate-kits';
import { heroes, type HeroId } from './heroes';
import { masterOf } from './mastery';
import { seeded } from './rand';
import { add, atLeast, change, docOf, emptySave, save } from './save';

const picture = (name: string) => existsSync(`static/static/port/${name}.webp`);
beforeEach(() => save.set(emptySave()));
const live = { atk: 6, spd: 4, crit: 6 };
const wear = (gear: number, i: number) => [0, 1, 2, 3].map((slot) => (gear ? { ...rollGear(`x${i}${slot}`, seeded(i * 31 + slot), i, gear > 9 ? 0.5 : 0.1, slot), level: Math.min(GEAR_MOST, gear) } : null));
const team = (ids: HeroId[], level: number, gear = 0) => ids.map((id, i) => ({ name: id, sheet: sheetOf(id, { level, rise: Math.max(0, Math.min(6, Math.ceil((level - 20) / 10))) }, wear(gear, i), live) }));
const wins = (stage: Stage, who: ReturnType<typeof team>, times = 20) => Array.from({ length: times }, (_, i) => playOut(startFight(stage, who, 77 + i * 131))).filter((f) => f.over === 'won').length / times;
const first = STARTERS;
const dummy = (over: Partial<Stage> = {}): Stage => ({ ...gateStage(0, 0, 0), ...over });

describe('what lies behind the gates', () => {
	it('has a picture for everything, and a name', () => {
		const stages = [...worlds.flatMap((_, w) => Array.from({ length: STAGES }, (_, s) => gateStage(1, w, s))), faultStage('slow', 9, 'x', 'x'), ...(['drill', 'core', 'soul'] as const).map((kind) => mineStage(kind, 2, 1))];
		const names = [
			...stages.flatMap((stage) => [stage.bg, ...stage.waves.flat().map((f) => f.art)]),
			...fighters.flatMap((f) => [`hero-${f.id}-0`, `hface-${f.id}`]),
			...elList.map((el) => `el-${el}`), ...slots.map((slot) => slot.art), ...Object.values(mines).map((mine) => mine.art),
			...(['limit', 'auth', 'refuse', 'slow', 'cut', 'down'] as const).map((kind) => `boss-fault-${kind}`),
			...['gates', 'faults', 'corridor', 'coach', 'roster'].map((id) => artOf(feats.find((feat) => feat.id === id)!)), 'control', 'icon-ticket'
		];
		expect([...new Set(names)].filter((name) => !picture(name))).toEqual([]);
		expect(stages.flatMap((stage) => stage.waves.flat()).every((f) => f.name && f.weak.every((el) => elements[el]))).toBe(true);
	});
	it('climbs: each stage of a round is harder, and each round ends above the one before', () => {
		for (let round = 0; round < ROUNDS; round++) {
			const levels = worlds.flatMap((_, w) => Array.from({ length: STAGES }, (_, s) => gateStage(round, w, s).level));
			expect([...levels].sort((a, b) => a - b)).toEqual(levels);
			if (round) expect(levels.at(-1)).toBeGreaterThan(gateStage(round - 1, 7, 5).level + 10);
			expect(gateStage(round, 2, 3).twists).toHaveLength(Math.min(3, round));
		}
		expect(towerStage(40, '2027-01-04').level).toBeGreaterThan(towerStage(10, '2027-01-04').level);
		expect(towerStage(10, '2027-01-04').waves.at(-1)?.[0].kind).toBe('boss');
	});
	it('opens one after the other', () => {
		expect([openGate(get(save), 0, 0, 0), openGate(get(save), 0, 0, 1), openGate(get(save), 0, 1, 0), openGate(get(save), 1, 0, 0)]).toEqual([true, false, false, false]);
		change((s) => worlds.forEach((_, w) => Array.from({ length: STAGES }, (_, step) => atLeast(s, `gt.st.${stageId(0, w, step)}`, 2))));
		expect(openGate(get(save), 1, 0, 0)).toBe(true);
		expect([gatesDone(get(save)), gateStars(get(save))]).toEqual([48, 96]);
		expect(topLevel(get(save))).toBe(gateStage(0, 7, 5).level);
		expect(openTier(get(save))).toBeGreaterThan(7);
	});
});

describe('the fight', () => {
	it('can be won from the first day, and takes months to the end', () => {
		expect(wins(gateStage(0, 0, 0), team(first, 1))).toBe(1);
		expect(wins(gateStage(0, 0, 5), team(first, 2))).toBeGreaterThan(0.9);
		expect(wins(gateStage(0, 4, 5), team(first, 2))).toBe(0);
		expect(wins(gateStage(0, 5, 5), team(first, 22, 6))).toBeGreaterThan(0.8);
		expect(wins(gateStage(1, 7, 5), team(first, 20, 6))).toBe(0);
		expect(wins(gateStage(4, 7, 5), team(first, 60, 15))).toBe(0);
		expect(wins(gateStage(4, 7, 5), team(first, 80, 15), 40)).toBeGreaterThan(0.1);
	});
	it('says about right what power it takes', () => {
		for (const [level, gear, world, step] of [[1, 0, 1, 2], [20, 6, 5, 2], [40, 12, 7, 5]] as const) {
			const who = team(first, level, gear);
			const power = who.reduce((n, one) => n + one.sheet.power, 0);
			const stage = gateStage(0, world, step);
			if (power >= powerFor(stage.level)) expect(wins(stage, who), `${level} ${stage.name}`).toBeGreaterThan(0.8);
		}
	});
	it('has a place for every partner: nobody makes a team of four helpless', () => {
		for (const { id } of fighters) {
			const who = [...new Set<HeroId>([id, 'claude', 'codex', 'gpt', 'agy'])].slice(0, 4);
			expect(wins(gateStage(0, 2, 5), team(who, 16, 5), 12), id).toBeGreaterThan(0.7);
		}
		expect(fighters.map((f) => f.id).sort()).toEqual(heroes.map((h) => h.id).sort());
		expect(Object.keys(kits).sort()).toEqual(heroes.map((h) => h.id).sort());
	});
	it('always comes to an end, whoever goes and whatever stands there', () => {
		const ids = fighters.map((f) => f.id);
		for (let i = 0; i < 60; i++) {
			const rand = seeded(i * 97);
			const who = team(ids.map((id) => [rand(), id] as const).sort((a, b) => a[0] - b[0]).slice(0, 4).map(([, id]) => id), 1 + Math.floor(rand() * 79), Math.floor(rand() * 15));
			const stage = i % 3 ? gateStage(i % 5, i % 8, i % 6) : towerStage(5 + i, `w${i}`);
			const f = playOut(startFight(stage, who, i));
			expect(f.over, stage.id).toBeTruthy();
			for (const u of f.units) expect([u.hp, u.max, u.shield, u.av, u.energy].every((n) => Number.isFinite(n) && n >= 0)).toBe(true);
		}
	});
	it('is the same again from the same seed', () => {
		const go = () => playOut(startFight(gateStage(1, 3, 5), team(first, 30, 8), 4242));
		expect([go().turns, go().rolls]).toEqual([go().turns, go().rolls]);
	});

	const begin = (stage = dummy(), who: HeroId[] = first) => {
		const f = startFight(stage, team(who, 20), 9);
		run(f);
		return f;
	};
	const now = (f: Fight) => f.units.find((u) => u.uid === f.now) as Unit;
	it('waits for a decision, pays points for skills and gives them for blows', () => {
		const f = begin();
		expect(now(f).foe).toBe(false);
		expect(orderOf(f)[0]).toBe(f.now);
		const had = f.points;
		act(f, 'basic', foesOf(f)[0].uid);
		expect(f.points).toBe(Math.min(f.pointsMax, had + 1));
		f.points = 0;
		expect(canSkill(f, now(f))).toBe(false);
		// without a point the skill is only a blow
		const beats = act(f, 'skill', foesOf(f)[0]?.uid ?? 0);
		expect(beats.find((b) => b.t === 'move')).toMatchObject({ kind: 'basic' });
	});
	it('lets an ultimate go in between, and only when it is full', () => {
		const f = begin(gateStage(0, 2, 5));
		const u = teamOf(f)[0];
		u.energy = u.full - 1;
		expect(ready(u)).toBe(false);
		expect(burst(f, u.uid, foesOf(f)[0].uid)).toEqual([]);
		u.energy = u.full;
		const [who, turns] = [f.now, f.turns];
		expect(burst(f, u.uid, foesOf(f)[0].uid).some((b) => b.t === 'move' && b.kind === 'ult')).toBe(true);
		expect([f.now, f.turns]).toEqual([who, turns]);
	});
	it('breaks who is struck with what it fears, and that stops what it gathered', () => {
		const f = begin(faultStage('limit', 10, '限流门神', 's'));
		const boss = foesOf(f)[0];
		const by = teamOf(f)[0];
		boss.weak = [by.el];
		boss.charge = true;
		boss.tough = 5;
		const before = boss.av;
		hit(f, by, boss, { k: 0.1, kind: 'basic', tough: 10 });
		expect([boss.broken, boss.charge]).toEqual([true, false]);
		expect(boss.av).toBeGreaterThan(before);
		expect(f.pointsMax).toBe(4);
	});
	it('needs weakness to break, unless it is paint', () => {
		const f = begin(faultStage('slow', 10, '超时巨像', 's'));
		const boss = foesOf(f)[0];
		const by = teamOf(f)[0];
		boss.weak = elList.filter((el) => el !== by.el).slice(0, 2);
		const full = boss.tough;
		hit(f, by, boss, { k: 0.1, kind: 'basic', tough: 10 });
		expect(boss.tough).toBe(full);
		hit(f, by, boss, { k: 0.1, kind: 'skill', tough: 10, any: true });
		expect(boss.tough).toBeLessThan(full);
		give(f, boss, { id: 'p', name: '染色', good: false, turns: 2, weak: by.el });
		const left = boss.tough;
		hit(f, by, boss, { k: 0.1, kind: 'basic', tough: 10 });
		expect(boss.tough).toBeLessThan(left);
	});
	it('lets 阿索 play the last skill again, without a point', () => {
		const f = begin(gateStage(0, 2, 5), ['index', 'claude', 'codex', 'gpt']);
		const [index, claude] = teamOf(f);
		f.memory = { who: claude.uid, at: foesOf(f)[0].uid };
		index.energy = index.full;
		const points = f.points;
		const beats = burst(f, index.uid, foesOf(f)[0].uid);
		expect(beats.some((b) => b.t === 'move' && b.who === claude.uid && b.kind === 'extra')).toBe(true);
		expect(f.points).toBe(points);
	});
	it('plays by itself what it is allowed to play', () => {
		const f = begin(gateStage(0, 3, 5));
		for (let i = 0; i < 40 && !f.over; i++) {
			const ult = autoUlt(f);
			if (ult) burst(f, ult.uid, ult.at);
			else {
				const move = autoMove(f);
				if (move.kind === 'skill') expect(canSkill(f, now(f))).toBe(true);
				expect(f.units.some((u) => u.uid === move.at && u.hp > 0)).toBe(true);
				act(f, move.kind, move.at);
			}
		}
	});
});

describe('training and gear', () => {
	it('stops at the cap until 突破, which is paid for once', () => {
		change((s) => add(s, 'gt.x.gpt', 9_999_999));
		expect(grownOf(get(save), 'gpt')).toMatchObject({ level: 20, cap: 20, rise: 0 });
		expect(riseReady(get(save), 'gpt')).toBe(false);
		change((s) => (add(s, 'gt.s.gpt.in', 9), add(s, 'coin.in', 700)));
		change((s) => void (rise(s, 'gpt'), rise(s, 'gpt')));
		expect(grownOf(get(save), 'gpt')).toMatchObject({ level: 30, cap: 30, rise: 1 });
		expect(soulsOf(get(save), 'gpt')).toBe(1);
		expect(capAt(6)).toBe(80);
	});
	it('rolls, grows and packs gear without losing any of it', () => {
		const rand = seeded(5);
		const list: Gear[] = Array.from({ length: BAG_MOST }, (_, i) => rollGear(i.toString(36), rand, i % 8));
		const grown = list.map((g) => {
			let one = g;
			for (let i = 0; i < GEAR_MOST; i++) one = raiseGear(one, rand);
			return { ...one, lock: one.slot === 1 };
		});
		expect(grown.every((g) => g.level === GEAR_MOST && g.subs.length === 4 && new Set([g.main, ...g.subs.map((sub) => sub.stat)]).size === 5)).toBe(true);
		const text = packGear(grown);
		// the save takes six thousand letters for each thing laid out
		expect(text.length).toBeLessThan(6000);
		expect(unpackGear(text)).toEqual(grown);
		expect(unpackGear('rubbish;;x,99')).toEqual([]);
		change((s) => putBag(s, grown));
		expect(bagOf(get(save))).toHaveLength(BAG_MOST);
		// full: what comes now is dust
		change((s) => stow(s, { ...noSpoils(), gear: [rollGear('new', rand, 1)] }, ['gpt']));
		expect(bagOf(get(save))).toHaveLength(BAG_MOST);
		expect(dustOf(get(save))).toBeGreaterThan(0);
	});
	it('counts what is worn: two of a set give numbers, four a habit', () => {
		const same = [0, 1, 2, 3].map((slot) => rollGear(`s${slot}`, seeded(slot), 0, 0, slot));
		const bare = sheetOf('claude', { level: 10, rise: 0 }, []);
		const dressed = sheetOf('claude', { level: 10, rise: 0 }, same);
		expect(dressed.four).toEqual([sets[0].id]);
		expect(dressed.power).toBeGreaterThan(bare.power);
		change((s) => (putBag(s, same), putPlan(s, { team: ['claude', 'claude', 'gpt'], worn: { claude: ['s0', null, 's3', 's2'] } })));
		const plan = planOf(get(save));
		expect(plan.team).toEqual(['claude', 'gpt']);
		// a thing worn in the wrong place is not worn
		expect(wornBy(plan, bagOf(get(save)), 'claude').map((g) => g?.id)).toEqual(['s0', undefined, undefined, undefined]);
		save.set({ ...emptySave(), doc: { 'gate.plan': { v: '{broken', at: 1 } } });
		expect(planOf(get(save))).toEqual({ team: [], worn: {} });
	});
	it('brings most the first time, and something for the handbook', () => {
		change((s) => {
			const stage = gateStage(0, 1, 5);
			const [one, more] = [gateSpoils(s, stage, 1, true, seeded(1)), gateSpoils(s, stage, 1, false, seeded(1))];
			expect(one.coins).toBeGreaterThan(more.coins);
			expect([one.souls, more.souls, one.gear.length]).toEqual([4, 0, 2]);
			expect(faultSpoils(s, 20, true, seeded(1)).coins).toBeGreaterThan(faultSpoils(s, 20, false, seeded(1)).coins);
			add(s, 'gt.won', 30);
		});
		expect(masterOf(get(save), 'gate')).toBeGreaterThan(1);
		expect(docOf(get(save), 'gate.bag')).toBe('');
	});
	it('names a failure so that the save takes it', () => {
		for (const model of ['Pro/BAAI/bge-reranker-v2-m3', 'gpt-image', '很长的 中文名字 '.repeat(9)]) expect(faultKey('limit', model)).toMatch(/^[a-z0-9][a-z0-9._-]{0,47}$/);
		expect(Object.keys(twists)).toContain('none');
	});
	it('previews weakness and one-hit toughness break accurately for basic and skill moves', () => {
		const stage = gateStage(0, 0, 0);
		const f = startFight(stage, team(['claude', 'gpt', 'codex', 'agy'], 10), 12);
		const claude = f.units.find((u) => !u.foe && u.id === 'claude')!;
		const foe = f.units.find((u) => u.foe)!;
		foe.weak = [claude.el];
		foe.toughMax = 30;
		foe.tough = 15;
		foe.broken = false;
		claude.brk = 0;
		expect(breakPreviewOf(claude, foe, 'basic', 'foe')).toBe('weak');
		expect(breakPreviewOf(claude, foe, 'skill', 'foe')).toBe('break');
		expect(breakPreviewOf(claude, foe, 'skill', 'mate')).toBe('none');
		foe.weak = [];
		expect(breakPreviewOf(claude, foe, 'skill', 'foe')).toBe('none');
		foe.weak = [claude.el];
		foe.broken = true;
		expect(breakPreviewOf(claude, foe, 'skill', 'foe')).toBe('none');
	});
});
