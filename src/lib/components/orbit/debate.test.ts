import { describe, expect, it } from 'vitest';
import type { DiscussAsk, DiscussSideNote } from '$lib/apis/discussions';
import { hasSides, sideStep, sideWords } from './debate';

const ask = (more: object = {}) =>
	({
		id: 'a1', mode: 'debate', status: 'running',
		seats: [{ id: 's1', label: 'gpt', role: '正方' }, { id: 's2', label: 'claude', role: '反方' }, { id: 's3', label: 'glm', role: '评审' }],
		conclusion: { status: 'waiting' }, ...more
	}) as unknown as DiscussAsk;
const over = ask({ status: 'done', conclusion: { status: 'done' } });
const note = (more: object): DiscussSideNote => ({ at: 1, ...more });

describe('先选边', () => {
	it('is there only where there are two sides', () => {
		expect(hasSides(ask())).toBe(true);
		expect(hasSides(ask({ mode: 'roundtable' }))).toBe(false);
		expect(hasSides(ask({ seats: [{ id: 's1', label: 'a', role: '保守派' }, { id: 's2', label: 'b', role: '反方' }] }))).toBe(false);
	});
	it('asks before, and again only who answered before', () => {
		expect(sideStep(ask(), undefined)).toBe('before');
		expect(sideStep(over, undefined)).toBeNull();
		expect(sideStep(ask({ status: 'stopped' }), undefined)).toBeNull();
		expect(sideStep(ask(), note({ before: 'pro' }))).toBe('wait');
		expect(sideStep(over, note({ before: 'pro' }))).toBe('after');
		expect(sideStep(over, note({ before: 'pro', after: 'pro' }))).toBe('done');
		expect(sideStep(over, note({ before: 'pro', after: 'con' }))).toBe('who');
		expect(sideStep(over, note({ before: 'pro', after: 'con', by: 'none' }))).toBe('done');
	});
	it('says what became of it', () => {
		expect(sideWords(over, note({ before: 'pro', after: 'pro' }))).toBe('你没改主意，还是偏正方');
		expect(sideWords(over, note({ before: 'unsure', after: 'con', by: 's2' }))).toBe('你从「说不准」变成「偏反方」，是 claude 说动的');
		expect(sideWords(over, note({ before: 'pro', after: 'con', by: 'none' }))).toBe('你从「偏正方」变成「偏反方」');
		expect(sideWords(over, note({ before: 'unsure', after: 'unsure' }))).toBe('听完还是说不准');
	});
});
