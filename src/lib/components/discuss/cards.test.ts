import { beforeEach, describe, expect, it, vi } from 'vitest';
import { answeredBy, cardable, cardPairs, cardsOpen, cardText, judge, verdictsOf } from './cards';

const ask = (more: object = {}) =>
	({
		id: 'a1', lang: 'zh', mode: 'roundtable', status: 'running', rounds: 2, round: 1,
		seats: [{ id: 's1', label: 'gpt-chat' }, { id: 's2', label: 'claude-chat' }],
		turns: [
			{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '用 Postgres' },
			{ id: 'r1-s2', round: 1, seat: 's2', status: 'done', content: '用 MongoDB' },
			{ id: 'r2-s1', round: 2, seat: 's1', status: 'done', content: '依据是……' },
			{ id: 'r2-s2', round: 2, seat: 's2', status: 'error', content: '' }
		],
		interjections: [],
		...more
	}) as any; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('举牌', () => {
	beforeEach(() => {
		const kept = new Map<string, string>();
		vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
	});
	it('is there only while somebody is going to answer', () => {
		expect(cardsOpen(ask())).toBe(true);
		for (const more of [{ mode: 'compare' }, { mode: 'review' }, { mode: 'brainstorm' }, { status: 'concluding' }, { status: 'done' }, { critique: { text: 'x' } }])
			expect(cardsOpen(ask(more)), JSON.stringify(more)).toBe(false);
		const turn = (status: string, n: number) => ({ id: 'r1-s1', round: 1, seat: 's1', status, content: '字'.repeat(n) }) as never;
		expect([cardable(turn('streaming', 10)), cardable(turn('streaming', 60)), cardable(turn('done', 3)), cardable(turn('error', 99))]).toEqual([false, true, true, false]);
	});
	it('names the turn, and asks whoever can still answer', () => {
		const a = ask();
		expect(cardText(a, a.turns[0], 'doubt')).toBe('对 gpt-chat 第 1 轮的发言：没说服我。请在下一轮先回应这一点，给出依据，或者改口。');
		expect(cardText(a, a.turns[1], 'source')).toContain('要出处。请在下一轮先给出关键说法的来源');
		const last = ask({ round: 2 });
		expect(cardText(last, last.turns[2], 'doubt')).toContain('请在结论里');
		expect(cardText(ask({ lang: 'en' }), a.turns[0], 'doubt')).toMatch(/^About gpt-chat in round 1: not convinced\./);
		expect([answeredBy(a, 1), answeredBy(a, 2), answeredBy(ask({ rounds: 3 }), 2)]).toEqual(['next', 'moderator', 'next']);
	});
	it('puts what was doubted beside what its speaker said next', () => {
		const note = (turnId: string, afterRound: number, card = 'doubt') => ({ text: 't', at: 1, afterRound, turnId, card });
		const pairs = cardPairs(ask({ interjections: [{ text: '打字说的', at: 1, afterRound: 1 }, note('r1-s1', 1), note('r1-s2', 1, 'source'), note('r2-s1', 2), note('gone', 1)] }));
		expect(pairs.map((p) => [p.who, p.reply?.id ?? null, p.last])).toEqual([['gpt-chat', 'r2-s1', false], ['claude-chat', null, false], ['gpt-chat', null, true]]);
	});
	it('remembers the verdicts of each question by itself', () => {
		judge('a1', 'r1-s1.doubt', 'yes');
		judge('a2', 'r1-s1.doubt', 'no');
		judge('a1', 'r1-s1.doubt', 'no');
		expect(verdictsOf('a1')).toEqual({ 'r1-s1.doubt': 'no' });
		expect(verdictsOf('a3')).toEqual({});
	});
});
