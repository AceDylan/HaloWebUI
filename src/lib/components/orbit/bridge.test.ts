import { existsSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(async (_: string, s: unknown) => s) }));

import { cardOf, cards, endingArt, endings, gauges, gear, PACKS } from './bridge-data';
import { answer, deal, effectOf, endingsSeen, handOver, mayHandOver, morningOf, PAID_A_DAY, paidLeft, read, settle, SHIFT, start, steady, swap, wantsLive, type Live, type Side, type Watch } from './bridge-engine';
import { heroes } from './heroes';
import { seeded } from './rand';
import { emptySave, num } from './save';

const picture = (name: string) => existsSync(`static/static/port/${name}.webp`);
const middle = { f: 50, m: 50, h: 50, n: 50 };
const cast = heroes.slice(0, 5).map((h) => h.id);
const fresh = (over: Partial<Parameters<typeof start>[0]> = {}) => start({ seed: 7, g: middle, cast, gear: [], known: 9999, ...over });

/** Plays one watch to its end; `look`: how the two answers are weighed. */
function play(w: Watch, look: (w: Watch, side: Side) => number, most = 400, stay = false) {
	deal(w);
	while (!w.over && w.turn < most) {
		if (!stay && mayHandOver(w)) handOver(w);
		if (w.over) break;
		answer(w, look(w, 'left') <= look(w, 'right') ? 'left' : 'right');
		if (!w.over) deal(w);
	}
	return w;
}
const careful = (w: Watch, side: Side) => {
	const by = effectOf(w, side);
	return gauges.reduce((sum, g) => sum + Math.pow(Math.abs(w.g[g.id] + by[g.id] - 50) / 10, 3), 0);
};
const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

describe('舰桥值班的牌', () => {
	it('have names of their own, every picture, and both answers say something', () => {
		expect(new Set(cards.map((c) => c.id)).size).toBe(cards.length);
		expect(cards.length).toBeGreaterThan(100);
		const wanted = cards.flatMap((c) => {
			const poses = c.pose ? (c.by === '*' ? heroes.map((h) => h.id) : [c.by as string]).map((id) => `pose-${id}-${c.pose}`) : [];
			return [...poses, ...(c.art ? [c.art] : []), ...(typeof c.by === 'object' ? [c.by.art] : [])];
		});
		const rest = [...endings.map((e) => endingArt(e.id)), ...gear.map((g) => g.art), ...gauges.map((g) => g.art), ...heroes.map((h) => `hface-${h.id}`), 'bridge', 'icon-ticket', 'bend-cat'];
		expect([...new Set([...wanted, ...rest])].filter((name) => !picture(name))).toEqual([]);
		for (const c of cards) {
			expect(c.text.length, c.id).toBeLessThanOrEqual(44);
			for (const a of [c.left, c.right]) {
				expect(a.say.length, c.id).toBeGreaterThan(0);
				expect(a.say.length, c.id).toBeLessThanOrEqual(10);
				expect(a.end || gauges.some((g) => a.by[g.id]), `${c.id} ${a.say}`).toBeTruthy();
			}
		}
	});
	it('never offer an answer that is simply better: each pulls something up and something else down', () => {
		const oneSided = cards.flatMap((c) => [c.left, c.right].filter((a) => !a.end && gauges.every((g) => a.by[g.id] >= 0) && gauges.filter((g) => a.by[g.id]).length < 2).map((a) => `${c.id}:${a.say}`));
		expect(oneSided).toEqual([]);
	});
	it('lead from one to the next without a loose end, and to every tale there is', () => {
		const led = cards.flatMap((c) => [c.left, c.right].flatMap((a) => (a.later ? [a.later.id] : [])));
		expect(led.filter((id) => !cardOf(id)?.chained)).toEqual([]);
		expect(cards.filter((c) => c.chained && !led.includes(c.id)).map((c) => c.id)).toEqual([]);
		const told = new Set(cards.flatMap((c) => [c.left.end, c.right.end]).filter(Boolean));
		expect(endings.filter((e) => !e.edge && !['dawn', 'scale'].includes(e.id) && !told.has(e.id))).toEqual([]);
		expect(endings.filter((e) => e.edge).length).toBe(8);
		expect(new Set(cards.map((c) => c.after))).toEqual(new Set(PACKS));
	});
	it('are refused when written wrongly', () => {
		expect(() => read('好', 'x+3')).toThrow();
		expect(read('好', 'f-8 m+5 +cat2@4')).toEqual({ say: '好', by: { f: -8, m: 5, h: 0, n: 0 }, later: { id: 'cat2', in: 4 } });
	});
});

describe('舰桥值班的规则', () => {
	it('lasts a few cards for who answers blindly, and a whole shift for who looks', () => {
		const rand = seeded(3);
		const blind = Array.from({ length: 300 }, (_, i) => play(fresh({ seed: i, known: 0 }), () => rand(), 400, true).turn);
		const looking = Array.from({ length: 200 }, (_, i) => play(fresh({ seed: i, known: 0 }), careful, 400, true).turn);
		expect(median(blind)).toBeGreaterThanOrEqual(10);
		expect(median(blind)).toBeLessThanOrEqual(26);
		expect(looking.filter((n) => n >= SHIFT).length / looking.length).toBeGreaterThan(0.6);
		// and it ends: nobody sits there for ever
		expect(median(looking)).toBeLessThan(200);
	});
	it('comes to all the ends at the edges, and hand-overs', () => {
		const rand = seeded(11);
		const ends = new Set(Array.from({ length: 2500 }, (_, i) => play(fresh({ seed: i }), i % 3 ? () => rand() : careful).over));
		expect(endings.filter((e) => e.edge && !ends.has(e.id)).map((e) => e.id)).toEqual([]);
		expect(ends.has('dawn')).toBe(true);
	});
	it('deals only who is on duty and what is unlocked, no card twice, and what follows in time', () => {
		for (let seed = 0; seed < 40; seed++) {
			const w = fresh({ seed, cast: ['claude', 'gpt'], known: 0 });
			for (let i = 0; i < 30; i++) {
				deal(w);
				const c = cardOf(w.now!.id)!;
				expect(c.after).toBe(0);
				if (typeof c.by === 'string' && c.by !== '*') expect(['claude', 'gpt']).toContain(c.by);
				w.turn++;
			}
			expect(new Set(w.seen).size).toBe(w.seen.length);
		}
		const w = fresh();
		w.now = { id: 'cat', name: '', art: '', text: '', left: cardOf('cat')!.left, right: cardOf('cat')!.right };
		answer(w, 'right');
		const ids = Array.from({ length: 4 }, () => {
			const id = deal(w).id;
			w.turn++;
			return id;
		});
		expect(ids[3]).toBe('cat2');
	});
	it('previews exactly what an answer then does', () => {
		for (let seed = 0; seed < 60; seed++) {
			const w = fresh({ seed, gear: ['tea', 'jar'] });
			w.turn = seed;
			deal(w);
			const by = effectOf(w, 'right');
			const before = { ...w.g };
			answer(w, 'right');
			for (const g of gauges) expect(w.g[g.id]).toBe(before[g.id] + by[g.id]);
		}
	});
	it('ends at either edge, once the cactus and the anchor have done their turn', () => {
		const at = (g: Partial<typeof middle>, what: string, more: Partial<Parameters<typeof start>[0]> = {}) => {
			const w = fresh({ g: { ...middle, ...g }, ...more });
			w.now = { id: 'x', name: '', art: '', text: '', left: read('好', what), right: read('好', what) };
			return { w, out: answer(w, 'left') };
		};
		expect(at({ f: 5 }, 'f-9').w.over).toBe('dark');
		expect(at({ n: 95 }, 'n+9').w.over).toBe('statue');
		const saved = at({ m: 5 }, 'm-9', { gear: ['cactus', 'anchor'] });
		expect(saved.w.over).toBeUndefined();
		expect(saved.out.held).toEqual(['cactus']);
		expect(saved.w.g.m).toBe(10);
		answer(saved.w, 'left');
		answer(saved.w, 'left');
		expect(saved.w.over).toBe('leave');
		expect(at({}, '=whale').w.over).toBe('whale');
	});
	it('takes the lens, the tea and the dice for what they say', () => {
		const w = fresh({ gear: ['toolbox', 'dice'] });
		w.now = { id: 'x', name: '', art: '', text: '', left: read('好', 'h-12 m-12'), right: read('好', 'h+12') };
		expect(effectOf(w, 'left')).toEqual({ f: 0, m: -12, h: -9, n: 0 });
		expect(effectOf(w, 'right').h).toBe(12);
		expect([swap(w), swap(w), swap(w), swap(w)]).toEqual([true, true, true, false]);
	});
	it('lays a real thing on the desk every sixth card, and it steadies the ship when it is done', () => {
		const live: Live = { kind: 'errand', key: 'note:1', name: '笔记', art: 'icon-paper', text: '还留着吗', left: read('先放着', ''), right: read('现在办', '') };
		const w = fresh({ g: { f: 20, m: 80, h: 55, n: 50 } });
		const at = Array.from({ length: 20 }, () => {
			const was = deal(w, wantsLive(w) ? live : null).live ? w.turn : -1;
			w.turn++;
			return was;
		}).filter((n) => n >= 0);
		expect(at).toEqual([3, 9, 15]);
		steady(w);
		expect(w.g).toEqual({ f: 32, m: 68, h: 50, n: 50 });
	});
	it('takes the morning from what is known, and from nothing when nothing is', () => {
		expect(morningOf({ fuel: null, done: 0, bad: 0, unread: 0, tasks: false })).toEqual({ g: middle, why: [] });
		const busy = morningOf({ fuel: 90, done: 9, bad: 1, unread: 8, tasks: true });
		expect(busy.g).toEqual({ f: 62, m: 65, h: 45, n: 38 });
		expect(morningOf({ fuel: 0, done: 0, bad: 99, unread: 99, tasks: true }).g).toEqual({ f: 35, m: 46, h: 35, n: 38 });
	});
});

describe('舰桥值班的报酬', () => {
	let s = emptySave();
	beforeEach(() => (s = emptySave()));
	const ended = (over: Watch['over'], turn = 30) => ({ ...fresh(), turn, over, seen: ['coffee', 'cat'] });
	it('pays a few watches a day, a new ending once, and remembers what was seen', () => {
		const one = settle(s, ended('dawn'));
		expect(one).toMatchObject({ fresh: true, best: true, coins: 240 });
		expect(settle(s, ended('dawn'))).toMatchObject({ fresh: false, best: false });
		for (let i = 2; i < PAID_A_DAY; i++) settle(s, ended('dark'));
		expect(paidLeft(s)).toBe(0);
		expect(settle(s, ended('dawn')).coins).toBe(0);
		expect(settle(s, ended('cat')).coins).toBeGreaterThan(0);
		expect(endingsSeen(s)).toBe(3);
		expect([num(s, 'br.c.coffee'), num(s, 'br.n'), num(s, 'br.cards')]).toEqual([1, 6, 180]);
	});
	it('gives less for a wreck than for a hand-over', () => {
		settle(s, ended('dark'));
		settle(s, ended('dawn'));
		expect(settle(s, ended('dark')).coins).toBeLessThan(settle(s, ended('dawn')).coins);
	});
	it('keeps every key within what the server takes', () => {
		settle(s, ended('dawn'));
		for (const key of [...Object.keys(s.n), ...Object.values(s.day).flatMap((row) => Object.keys(row))]) expect(key).toMatch(/^[a-z0-9][a-z0-9._-]{0,47}$/);
	});
});
