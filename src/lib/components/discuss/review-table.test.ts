import { describe, expect, it } from 'vitest';
import type { DiscussAsk, DiscussTurn } from '$lib/apis/discussions';
import { discussionMarkdown } from './model';
import { aliasesOf, aliasLine, scoreRows } from './review-table';

const seats = ['gpt', 'claude', 'gemini'].map((name, i) => ({ id: `s${i + 1}`, model: `m${i + 1}`, name, label: name, role: '' }));
const turn = (round: number, seat: string, more: Partial<DiscussTurn> = {}): DiscussTurn => ({ id: `r${round}-${seat}`, round, seat, status: 'done', content: `${seat} 说第 ${round} 轮`, ...more });
const ask = (turns: DiscussTurn[], more: object = {}) =>
	({ id: 'a1', mode: 'review', rounds: 2, seats, moderator: { model: 'x', name: '主持' }, status: 'done', question: '选哪个库', turns, interjections: [], conclusion: { status: 'done', content: '好', name: '主持' }, ...more }) as unknown as DiscussAsk;
const first = [turn(1, 's1'), turn(1, 's2'), turn(1, 's3')];

describe('独立评审: the letters', () => {
	it('say who they are to each reviewer, in the order the reviewer saw them', () => {
		const one = ask([...first, turn(2, 's1'), turn(2, 's2')]);
		expect(aliasLine(aliasesOf(one, { round: 2, seat: 's1' }))).toBe('这里的 A 是 claude，B 是 gemini');
		expect(aliasLine(aliasesOf(one, { round: 2, seat: 's2' }))).toBe('这里的 A 是 gpt，B 是 gemini');
		expect(aliasesOf(one, { round: 1, seat: 's1' })).toEqual([]);
		expect(aliasesOf(ask(one.turns, { mode: 'roundtable' }), { round: 2, seat: 's1' })).toEqual([]);
	});
	it('keep their place when an answer never came', () => {
		const one = ask([first[0], turn(1, 's2', { status: 'error', content: '' }), first[2]]);
		expect(aliasLine(aliasesOf(one, { round: 2, seat: 's1' }))).toBe('这里的 B 是 gemini');
	});
});

describe('独立评审: the scores', () => {
	const scored = ask([...first, turn(2, 's1', { scores: { s2: 9, s3: 6 } }), turn(2, 's2', { scores: { s1: 7, s3: 6.5 } }), turn(2, 's3', { status: 'stopped', scores: { s1: 1 } })]);
	it('are put together by whose answer it was, best first', () => {
		expect(scoreRows(scored).map((row) => [row.seat.label, row.average, row.by.map((one) => `${one.label} ${one.score}`).join(' ')])).toEqual([
			['claude', 9, 'gpt 9'],
			['gpt', 7, 'claude 7'],
			['gemini', 6.25, 'gpt 6 claude 6.5']
		]);
		expect(scoreRows(ask(first))).toEqual([]);
	});
	it('go along when the discussion is copied', () => {
		const text = discussionMarkdown('t', [scored]);
		expect(text).toContain('（这里的 A 是 claude，B 是 gemini）');
		expect(text).toContain('- gemini：平均 6.3（gpt 给 6，claude 给 6.5）');
		expect(discussionMarkdown('t', [ask(first)])).not.toContain('评审打的分');
	});
});
