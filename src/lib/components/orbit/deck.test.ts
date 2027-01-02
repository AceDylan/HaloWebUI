import { describe, expect, it } from 'vitest';
import { aimed, cardOf, cards, costOf, cardOpen, fxOf, masteryAt, refundOf, relics, statuses, textOf, turrets, xpNeed, heroLevel, type Fx } from './deck-data';
import * as deck from './deck-engine';
import { choose, stories, storyOf } from './deck-events';
import { emptySave } from './save';

const s = (n: Record<string, number> = {}) => ({ ...emptySave(), n });
const fresh = (over: Partial<deck.Start> = {}, n: Record<string, number> = {}) => deck.setOut(s(n), { hero: 0, mate: '', heat: 0, mode: 'climb', day: '2027-01-02', seed: 7, ...over });

/** What a card is worth right now, to somebody who thinks one card ahead. */
function worth(run: deck.Run, one: deck.Held, foe: deck.FoeIn): number {
	const f = run.fight!;
	const card = cardOf(one.id);
	const coming = Math.max(0, deck.threatAll(run) - f.block);
	const early = f.turn <= 3 ? 1.6 : 0.6;
	let v = 0;
	for (const x of fxOf(card, one.up) as Fx[]) {
		if ('hit' in x) {
			const base = x.per === 'block' ? f.block : x.hit;
			const times = x.per === 'page' ? f.pages : x.per === 'played' ? f.played + 1 : (x.times ?? 1);
			const on = x.all ? deck.alive(run) : [foe];
			for (const t of on) {
				const dealt = deck.blowOf(run, base, card.id, t) * times * (x.hurtMore && t.st.burn ? 2 : 1);
				v += Math.min(dealt, t.hp + t.block) + (dealt >= t.hp + t.block ? 9 : 0);
				if (t.st.thorns) v -= t.st.thorns * times;
			}
			if (x.spend && f.pages < 4) v -= 8;
		} else if ('block' in x) v += Math.min(coming, deck.guardOf(run, x.block) * (x.per ? f.pages : 1)) * 1.15;
		else if ('draw' in x) v += x.draw * 2.5;
		else if ('energy' in x) v += x.energy * 4;
		else if ('page' in x) v += x.page * 4;
		else if ('pages' in x) v += f.pages * 3;
		else if ('turret' in x) v += (x.n ?? 1) * (f.turrets.length >= 4 ? 2 : 11) * early;
		else if ('fire' in x) v += f.turrets.length * (4 + (f.st.focus ?? 0)) * x.fire;
		else if ('tear' in x) v += f.turrets.length * 6;
		else if ('me' in x) v += ({ str: 7, dex: 6, scribe: 12, ritual: 20, focus: 9, scale: 4, hive: 20, more: 9, keep: 14, toxin: 10, margin: 8, regen: 7, life: 18, twice: 16, echo: 6, dodge: 8, thorns: 3, dartup: 3 } as Record<string, number>)[x.me] * x.n * early;
		else if ('foe' in x) v += (({ burn: 2.1, vul: 5, weak: 4, stun: 20 } as Record<string, number>)[x.foe] ?? 1) * x.n * (x.all ? deck.alive(run).length : 1);
		else if ('heal' in x) v += Math.min(x.heal, run.max - run.hp);
		else if ('add' in x) v += x.n * 4;
		else if ('boil' in x) v += (foe.st.burn ?? 0) * (x.boil - 1) * 2;
		else if ('pop' in x) v += deck.alive(run).reduce((sum, t) => sum + (t.st.burn ?? 0), 0) * x.pop;
	}
	return v / (deck.priceNow(one) + 0.35);
}
function fight(run: deck.Run) {
	for (let guard = 0; run.fight && !run.over && guard < 400; guard++) {
		const can = run.fight.hand.filter((h) => deck.canPlay(run, h));
		let best: { one: deck.Held; foe: deck.FoeIn; v: number } | null = null;
		for (const one of can) for (const foe of aimed(cardOf(one.id)) ? deck.alive(run) : deck.alive(run).slice(0, 1)) {
			const v = worth(run, one, foe);
			if (v > 0.5 && (!best || v > best.v)) best = { one, foe, v };
		}
		if (best) deck.playCard(run, best.one.u, best.foe.u);
		else if (run.snacks.length && run.hp < run.max * 0.4) deck.eat(run, 0, null);
		else deck.endTurn(run);
	}
}
/** Plays a whole climb the plain way; gives back how far it came. */
function climb(run: deck.Run, acts = 3): deck.Run {
	for (let guard = 0; !run.over && guard < 900; guard++) {
		if (run.ask) {
			const list = deck.choices(run, run.ask.what);
			const one = run.ask.what === 'drop' ? (list.find((h) => deck.isCurse(h.id)) ?? list.find((h) => cardOf(h.id).rare === 0) ?? list[0]) : [...list].sort((a, b) => cardOf(b.id).rare - cardOf(a.id).rare)[0];
			deck.answer(run, one.u);
		} else if (run.fight) fight(run);
		else if (run.room) {
			const room = run.room;
			if (room.kind === 'prize') {
				deck.takePrize(run, 'gold');
				deck.takePrize(run, 'relic');
				deck.takePrize(run, 'snack');
				if (room.offers.length && run.deck.length < 24) deck.takeOffer(run, room.offers.map((o, i) => [cardOf(o.id).rare + (o.up ? 0.5 : 0), i]).sort((a, b) => b[0] - a[0])[0][1]);
				deck.leaveRoom(run);
			} else if (room.kind === 'gift') room.relics.length ? deck.takeGift(run, room.relics.find((id) => id !== 'sun') ?? room.relics[0]) : deck.leaveRoom(run);
			else if (room.kind === 'shop') {
				if (run.gold >= room.drop + 20) deck.buyDrop(run);
				room.relics.forEach((_, i) => deck.buyRelic(run, i));
				if (!run.ask) deck.leaveRoom(run);
			} else if (room.kind === 'rest') {
				if (!room.done) deck.rest(run, run.hp < run.max * 0.62 && !run.relics.includes('sun') ? 'sleep' : 'study');
				if (!room.done) deck.rest(run, 'sleep');
				if (!run.ask) deck.leaveRoom(run);
			} else if (room.kind === 'event') {
				if (room.said) deck.leaveRoom(run);
				else choose(run, storyOf(room.id).choices.findIndex((c) => !c.not?.(run)));
			} else if (room.kind === 'won') {
				if (run.act + 1 >= acts) return run;
				deck.goDeeper(run);
			}
		} else {
			const ways = deck.waysOn(run);
			const score = (lane: number) => (lane < 0 ? 0 : ({ elite: run.hp > run.max * 0.7 ? 3 : -4, rest: run.hp < run.max * 0.5 ? 5 : 1, shop: run.gold > 120 ? 3 : 0, event: 2, chest: 3, fight: 1, boss: 0 } as const)[run.map[run.row + 1][lane]!.kind]);
			deck.enter(run, [...ways].sort((a, b) => score(b) - score(a))[0]);
		}
	}
	return run;
}

describe('星牌秘境', () => {
	it('has every card, treasure and state told in words', () => {
		expect(new Set(cards.map((c) => c.id)).size).toBe(cards.length);
		for (const card of cards) for (const up of [false, true]) {
			const text = textOf(card, up);
			expect(text, card.id).toBeTruthy();
			expect(text, card.id).not.toMatch(/undefined|NaN/);
			if (card.kind !== 'curse' && up) expect(text + costOf(card, true), card.id).not.toBe(textOf(card, false) + costOf(card, false));
		}
		expect(relics).toHaveLength(36);
		for (const one of Object.values(statuses)) expect(one.about(2)).toBeTruthy();
		expect(Object.keys(turrets)).toHaveLength(4);
	});
	it('draws a map one can always walk to the boss', () => {
		for (let seed = 1; seed < 60; seed++) {
			const run = fresh({ seed });
			expect(deck.waysOn(run).length).toBeGreaterThan(1);
			for (let r = 0; r < deck.ROWS - 1; r++) for (const stop of run.map[r]) if (stop) {
				expect(stop.to.length).toBeGreaterThan(0);
				for (const lane of stop.to) expect(run.map[r + 1][lane]).toBeTruthy();
			}
		}
	});
	it('counts a blow: strength, weakness, an opening, guard', () => {
		const run = fresh();
		deck.enter(run, deck.waysOn(run)[0]);
		const f = run.fight!;
		const foe = f.foes[0];
		foe.st = { vul: 1 };
		foe.block = 4;
		foe.splits = false;
		f.st = { str: 2 };
		f.hand = [{ u: 9001, id: 'c-slash', up: false }];
		f.energy = 1;
		const hp = foe.hp;
		expect(deck.blowOf(run, 6, 'c-slash', foe)).toBe(12);
		expect(deck.playCard(run, 9001, foe.u)).toBe(true);
		expect(foe.hp).toBe(hp - 8);
		expect(f.energy).toBe(0);
		expect(f.pile.at(-1)?.id).toBe('c-slash');
	});
	it('spends pages for the last chapter, and turrets shoot when the turn ends', () => {
		const run = fresh({ hero: 1 });
		deck.enter(run, deck.waysOn(run)[0]);
		const f = run.fight!;
		f.foes = [{ ...f.foes[0], hp: 200, max: 200, st: {}, block: 0, splits: false }];
		f.pages = 5;
		f.energy = 9;
		f.st = {};
		f.hand = [{ u: 9001, id: 'c-finale', up: false }, { u: 9002, id: 'x-twin', up: false }];
		deck.playCard(run, 9001, null);
		expect(f.foes[0].hp).toBe(170);
		expect(f.pages).toBe(0);
		deck.playCard(run, 9002, null);
		deck.closeTurn(run);
		expect(f.foes[0].hp).toBe(162);
	});
	it('eats away with stardust, and time can stand still', () => {
		const run = fresh({ hero: 2 });
		deck.enter(run, deck.waysOn(run)[0]);
		const f = run.fight!;
		f.foes = [{ ...f.foes[0], hp: 100, max: 100, st: { burn: 5, stun: 1 }, block: 0, splits: false }];
		const hp = run.hp;
		deck.endTurn(run);
		expect(f.foes[0].hp).toBe(95);
		expect(f.foes[0].st).toEqual({ burn: 4 });
		expect(run.hp).toBe(hp);
	});
	it('can be put away and taken up again at any moment', () => {
		const a = fresh({ seed: 11 });
		const b = JSON.parse(JSON.stringify(a)) as deck.Run;
		climb(a);
		let again = b;
		for (let i = 0; i < 3; i++) again = JSON.parse(JSON.stringify(again));
		climb(again);
		expect([again.floors, again.hp, again.gold, again.rng]).toEqual([a.floors, a.hp, a.gold, a.rng]);
	});
	it('has no stop that cannot be left', () => {
		for (const story of stories) {
			const run = fresh();
			run.gold = 0;
			run.hp = 2;
			expect(story.choices.some((c) => !c.not?.(run)), story.id).toBe(true);
			story.choices.forEach((_, i) => {
				const one = fresh({ seed: i + 3 });
				one.gold = 500;
				one.snacks = ['ramen'];
				one.room = { kind: 'event', id: story.id, said: '' };
				choose(one, i);
				expect(one.hp).toBeGreaterThan(0);
				if (one.room?.kind === 'event') expect(one.room.said, `${story.id} ${i}`).not.toMatch(/undefined/);
				expect(one.fight !== null || (one.room?.kind === 'event' && !!one.room.said)).toBe(true);
			});
		}
	});
	it('is hard at first and can be won', () => {
		const table: string[] = [];
		const wins: number[][] = [];
		for (const [label, heat, n] of [['新手', 0, {}], ['老手', 0, { 'dk.t.life': 15, 'dk.t.mend': 4, 'dk.t.drill': 4, 'dk.xp.0': 2e4, 'dk.xp.1': 2e4, 'dk.xp.2': 2e4, 'dk.m.qwen': 4 }], ['危险 10', 10, { 'dk.t.life': 15, 'dk.t.mend': 4, 'dk.t.drill': 4, 'dk.xp.0': 2e4, 'dk.xp.1': 2e4, 'dk.xp.2': 2e4, 'dk.m.qwen': 4 }]] as Array<[string, number, Record<string, number>]>) {
			const row = [0, 1, 2].map((hero) => {
				const runs = Array.from({ length: 40 }, (_, i) => climb(fresh({ hero: hero as 0, seed: i * 97 + 5, heat, mate: n['dk.m.qwen'] ? 'qwen' : 'halo' }, n)));
				table.push(`${label} 英雄${hero}：过一界 ${runs.filter((r) => r.bosses > 0).length} 过二界 ${runs.filter((r) => r.bosses > 1).length} 通关 ${runs.filter((r) => r.won).length} / 40，平均 ${(runs.reduce((a, r) => a + r.floors, 0) / 40).toFixed(1)} 层，牌 ${(runs.reduce((a, r) => a + r.deck.length, 0) / 40).toFixed(0)}`);
				expect(runs.every((r) => r.over || r.won)).toBe(true);
				return runs.filter((r) => r.won).length;
			});
			wins.push(row);
		}
		if (process.env.DECK_TABLE) console.log(table.join('\n'));
		// a plain player gets somewhere and seldom through; one who has built up gets through more often
		const sum = (row: number[]) => row.reduce((a, b) => a + b, 0);
		expect(sum(wins[1])).toBeGreaterThan(sum(wins[0]));
		expect(sum(wins[2])).toBeLessThan(sum(wins[1]));
	}, 120_000);
	it('leaves something behind, and opens cards and danger for it', () => {
		const run = fresh({ seed: 3 });
		run.floors = 30;
		run.bosses = 3;
		run.won = true;
		run.seen = { 'c-slash': 5, 'e.moss': 1, 'z-bug': 2 };
		run.beaten = { 'foe.quest.f0': 2 };
		const save = s();
		const got = deck.bank(save, run);
		expect(save.n['coin.in']).toBe(got.coins);
		expect(save.n['dk.heat.0']).toBe(1);
		expect(save.n['dk.c.c-slash']).toBe(5);
		expect(Object.keys(save.n).some((k) => k.includes('moss') || k.includes('z-bug'))).toBe(false);
		expect(save.n['foe.quest.f0']).toBe(2);
		const late = cards.find((c) => c.id === 'c-crown')!;
		expect(cardOpen(s(), late)).toBe(false);
		expect(cardOpen(s({ 'dk.xp.0': 60_000 }), late)).toBe(true);
		expect(heroLevel(s({ 'dk.xp.0': xpNeed(1) }), 0).level).toBe(2);
		expect(masteryAt(25)).toBe(2);
	});
	it('gives back once what was put into the yard', () => {
		const old = s({ 'part.laser': 4, 'pt.laser': 2, hull: 1, 'duel.stage': 3 });
		expect(refundOf(old)).toEqual({ shards: 38, alloy: 42 + 60, parts: 4 });
		old.own.push('dk.refund');
		expect(refundOf(old)).toBeNull();
		expect(refundOf(s())).toBeNull();
	});
	it('computes fightAssistOf for unspent-energy end-turn guard and full-block safety indicator', () => {
		const run = fresh({ seed: 9 });
		deck.enter(run, deck.waysOn(run)[0]);
		const f = run.fight!;
		f.energy = 2;
		f.hand = [{ u: 1, id: 'c-slash', up: false }];
		f.block = 0;
		const incoming = deck.threatAll(run);
		const warn = deck.fightAssistOf(run);
		expect(warn.warnEndTurn).toBe(true);
		expect(warn.playableCount).toBe(1);
		expect(warn.netDamage).toBe(incoming);
		expect(warn.safe).toBe(false);

		// Full guard marks safe when enemies are attacking
		f.block = Math.max(incoming, 1);
		const guarded = deck.fightAssistOf(run);
		expect(guarded.netDamage).toBe(0);
		expect(guarded.safe).toBe(incoming > 0);

		// Zero energy -> no end-turn warning even with cards in hand
		f.energy = 0;
		expect(deck.fightAssistOf(run).warnEndTurn).toBe(false);
	});

	it('takeAllPrizes collects gold, relic, and snack (respecting bag cap) and deckMixOf counts card kinds & upgrades', () => {
		const run = fresh({ seed: 13 });
		const startGold = run.gold;
		run.snacks = [];
		run.room = { kind: 'prize', from: 'fight', gold: 45, relic: 'coin', snack: 'ramen', offers: [] };

		const taken = deck.takeAllPrizes(run);
		expect(taken).toBe(3);
		expect(run.gold).toBe(startGold + 45);
		expect(run.relics).toContain('coin');
		expect(run.snacks).toContain('ramen');
		expect(run.room).toMatchObject({ gold: 0, relic: '', snack: '' });
		expect(deck.takeAllPrizes(run)).toBe(0);

		// When snack bag is full, snack stays unclaimed while gold is taken
		run.snacks = Array.from({ length: deck.snackRoom(run) }, () => 'ramen');
		run.room = { kind: 'prize', from: 'fight', gold: 20, relic: '', snack: 'ramen', offers: [] };
		expect(deck.takeAllPrizes(run)).toBe(1);
		expect(run.room.snack).toBe('ramen');

		const powerCard = cards.find((c) => c.kind === 'power')!;
		const mix = deck.deckMixOf([
			{ id: 'c-slash', up: true },
			{ id: 'c-guard', up: false },
			{ id: powerCard.id, up: true },
			{ id: 'z-bug', up: false }
		]);
		expect(mix).toEqual({ total: 4, attack: 1, skill: 1, power: 1, curse: 1, upgraded: 2 });
	});
});
