import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));

import { blindEnded, blindOrder, endBlind, favourite, keepPick, nameOfModel, tasteList, tasteOf } from './blind';
import { BLIND_COINS, leftToday, marked, perkWorth, recent, takePerk } from './perk';
import { plays } from './plays';
import { dayKey } from './rand';
import { coinsOf, emptySave, mergeSave, num } from './save';

const kept = new Map<string, string>();
beforeEach(() => {
	kept.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => kept.set(k, v),
		removeItem: (k: string) => kept.delete(k)
	});
});

describe('the small rewards', () => {
	it('pay once for each thing and only so often a day', () => {
		const s = emptySave();
		expect(takePerk(s, 'blind', 'a', BLIND_COINS)).toBe(30);
		expect(takePerk(s, 'blind', 'a', BLIND_COINS)).toBe(0);
		expect(takePerk(s, 'blind', 'b', BLIND_COINS) + takePerk(s, 'blind', 'c', BLIND_COINS)).toBe(60);
		expect(perkWorth(s, 'blind', 'd', BLIND_COINS)).toBe(0);
		expect(takePerk(s, 'blind', 'd', BLIND_COINS)).toBe(0);
		// done all the same, and another kind is counted on its own
		expect(marked(s, 'blind', 'd')).toBe(true);
		expect(takePerk(s, 'hunt', 'a', 120)).toBe(120);
		expect(coinsOf(s)).toBe(210);
	});
	it('mark nothing in the list of what was bought, and only what a save and the server take', () => {
		const s = emptySave();
		takePerk(s, 'hunt', 'video-1', 60);
		keepPick(s, 'i', 'row-1', ['conn:0:gpt-image', 'gemini'], 'gemini');
		expect(s.own).toEqual([]);
		const keys = [...Object.keys(s.n), ...Object.keys(s.day[dayKey()])];
		expect(keys.every((key) => /^[a-z0-9][a-z0-9._-]{0,47}$/.test(key)), keys.join()).toBe(true);
	});
	it('are for what is young enough to be remembered', () => {
		const now = Date.now() / 1000;
		expect([recent(now - 12 * 86400), recent(now - 14 * 86400), recent(0), recent(null)]).toEqual([true, false, false, false]);
	});
	it('are not paid twice by two devices that agree afterwards', () => {
		const phone = emptySave();
		takePerk(phone, 'hunt', 'v', 60);
		const pc = mergeSave(emptySave(), phone);
		expect(takePerk(pc, 'hunt', 'v', 60)).toBe(0);
		expect(coinsOf(mergeSave(phone, pc))).toBe(60);
	});
});

describe('蒙眼选', () => {
	it('puts a row in the same order every time, and not always in the one it was sent in', () => {
		expect(blindOrder('row-1', 3)).toEqual(blindOrder('row-1', 3));
		expect([...blindOrder('row-1', 3)].sort()).toEqual([0, 1, 2]);
		expect(new Set(Array.from({ length: 40 }, (_, i) => blindOrder(`r${i}`, 3).join(''))).size).toBe(6);
	});
	it('remembers how a row ended on this device', () => {
		expect(blindEnded('a')).toBe(null);
		endBlind('a', 'peek');
		endBlind('b', 2);
		expect([blindEnded('a'), blindEnded('b')]).toEqual(['peek', 2]);
		for (let i = 0; i < 40; i++) endBlind(`x${i}`, 'tie');
		expect([blindEnded('a'), blindEnded('x39')]).toEqual([null, 'tie']);
	});
	it('counts a row once, a tie for nobody', () => {
		const s = emptySave();
		expect(keepPick(s, 'i', 'r1', ['m1', 'm2'], 'm1')).toBe(true);
		expect(keepPick(s, 'i', 'r1', ['m1', 'm2'], 'm2')).toBe(false);
		keepPick(s, 'i', 'r2', ['m1', 'm2']);
		expect([tasteOf(s, 'i', 'm1'), tasteOf(s, 'i', 'm2')]).toEqual([{ shown: 2, won: 1 }, { shown: 2, won: 0 }]);
		// answers are another matter than pictures
		expect(tasteOf(s, 'd', 'm1')).toEqual({ shown: 0, won: 0 });
	});
	it('calls one a favourite only when it is clear', () => {
		const s = emptySave();
		for (let i = 0; i < 7; i++) keepPick(s, 'i', `r${i}`, ['m1', 'm2'], 'm1');
		expect(favourite(s, 'i', 'm1')).toBe(false); // seven times
		keepPick(s, 'i', 'r7', ['m1', 'm2'], 'm2');
		expect([favourite(s, 'i', 'm1'), favourite(s, 'i', 'm2')]).toEqual([true, false]); // 7 of 8, six ahead
		for (let i = 0; i < 5; i++) keepPick(s, 'i', `q${i}`, ['m1', 'm3'], 'm3');
		expect(favourite(s, 'i', 'm1')).toBe(false); // 7 of 13
	});
});

describe('我的眼光', () => {
	it('names whom one picks, the most often picked first, from the save alone', () => {
		const s = emptySave();
		const names = new Map([['a', 'Gemini'], ['b', 'GPT 生图'], ['c', '']]);
		keepPick(s, 'i', 'r1', ['a', 'b', 'c'], 'b', names);
		keepPick(s, 'i', 'r2', ['a', 'b'], 'b', names);
		keepPick(s, 'i', 'r3', ['a', 'b'], 'a', names);
		keepPick(s, 'i', 'r3', ['a', 'b'], 'a', names);
		expect(tasteList(s, 'i').map((row) => [row.name, row.won, row.shown])).toEqual([['GPT 生图', 2, 3], ['Gemini', 1, 3]]);
		expect(tasteList(s, 'd')).toEqual([]);
		expect([nameOfModel(s, 'b'), nameOfModel(s, 'c'), num(s, 'blind.i')]).toEqual(['GPT 生图', '', 3]);
		// called otherwise by now
		keepPick(s, 'i', 'r4', ['a'], undefined, new Map([['a', 'Gemini 3']]));
		expect(nameOfModel(s, 'a')).toBe('Gemini 3');
		// a damaged text: the names come back with the next pick
		s.doc['taste.names'] = { v: '[', at: 1 };
		expect(tasteList(s, 'i')).toEqual([]);
	});
	it('counts a play for good, paid or not, and says what is left of the day', () => {
		const s = emptySave();
		expect([leftToday(s, 'check'), leftToday(s, 'hunt')]).toEqual([2, Infinity]);
		for (const id of ['a', 'b', 'c', 'c']) takePerk(s, 'check', id, 60);
		expect([num(s, 'perk.check'), leftToday(s, 'check'), num(s, 'coin.in')]).toEqual([3, 0, 120]);
		const check = plays.find((one) => one.id === 'check')!;
		expect(check.told(emptySave())).toBe('');
		expect(check.told(s)).toBe('抽查过 3 份，揪出 0 句对不上');
	});
});
