import { describe, expect, it } from 'vitest';

import type { QuotaHold, QuotaRunner } from '$lib/apis/teams';
import {
	beijing,
	choicesFor,
	firstChoice,
	groupHolds,
	holdName,
	nextCheckOf,
	outcomeOf,
	resetOf,
	runnerChoices,
	timeLeft,
	waitingOn
} from './quota';

const hold = (over: Partial<QuotaHold> = {}): QuotaHold => ({
	id: 'h1',
	task_id: 't1',
	key: 'T3',
	title: '后端接口开发',
	member: '后端',
	state: 'ask',
	runner: 'codex',
	group: 'codex',
	window: 'five_hour',
	window_label: '5 小时额度',
	...over
});
const runner = (name: string, over: Partial<QuotaRunner> = {}): QuotaRunner => ({
	name,
	label: name,
	light: 'green',
	text: '可用',
	available: true,
	...over
});
// 2026-12-22 22:18 Beijing
const NOW = Date.UTC(2026, 11, 22, 14, 18) / 1000;

describe('quota times', () => {
	it('says the reset in Beijing time and what is left', () => {
		const reset = Date.UTC(2026, 11, 22, 15, 30) / 1000;
		expect(beijing(reset, NOW)).toBe('23:30');
		expect(timeLeft(reset, NOW)).toBe('1 小时 12 分钟');
		expect(beijing(reset + 3 * 3600, NOW)).toBe('明天 02:30');
		expect(beijing(reset + 6 * 86400, NOW)).toBe('12月28日 23:30');
		expect(timeLeft(NOW + 6 * 86400 + 3600, NOW)).toBe('6 天 1 小时');
		expect(timeLeft(NOW + 42, NOW)).toBe('42 秒');
		expect(timeLeft(NOW - 1, NOW)).toBe('');
		expect(timeLeft(null, NOW)).toBe('');
	});
	it('has a reset only when every hold says one, and takes the last', () => {
		expect(resetOf([hold({ reset_at: 10 }), hold({ reset_at: 30 })])).toBe(30);
		expect(resetOf([hold({ reset_at: 10 }), hold()])).toBeNull();
		expect(resetOf([])).toBeNull();
		expect(nextCheckOf([hold({ next_check: 50 }), hold({ next_check: 20 })])).toBe(20);
	});
});

describe('quota decisions', () => {
	it('puts what one account stopped together, what asks first', () => {
		const groups = groupHolds([
			hold({ id: 'a', state: 'waiting' }),
			hold({ id: 'b', task_id: 't2' }),
			hold({ id: 'c', task_id: 't3', group: 'reclaude', runner: 'reclaude' }),
			hold({ id: 'd', task_id: 't4' })
		]);
		expect(groups.map((g) => [g.state, g.holds.map((h) => h.id)])).toEqual([
			['ask', ['b', 'd']],
			['ask', ['c']],
			['waiting', ['a']]
		]);
		expect(groupHolds(null)).toEqual([]);
	});
	it('offers every choice but the one already made', () => {
		expect(choicesFor('ask')).toEqual(['wait', 'retry', 'switch', 'keep', 'terminate']);
		expect(choicesFor('waiting')).toEqual(['retry', 'switch', 'keep', 'terminate']);
		expect(choicesFor('paused')).toEqual(['wait', 'retry', 'switch', 'terminate']);
	});
	it('names a task and a release', () => {
		expect(holdName(hold())).toBe('T3 · 后端接口开发');
		expect(holdName(hold({ task_id: 'release', key: '发布', title: '交付前审查' }))).toBe('发布 · 交付前审查');
	});
	it('says what went through and what was decided elsewhere', () => {
		const row = { task_id: 't1', key: 'T3', ok: true, changed: true, message: '23:30 后自动继续' };
		expect(outcomeOf([row])).toEqual({ ok: true, text: '23:30 后自动继续' });
		expect(outcomeOf([row, { ...row, task_id: 't2' }])).toEqual({ ok: true, text: '2 个任务都已处理' });
		const late = { ...row, ok: false, changed: false, message: '在Telegram选了「换 Runner 接手」' };
		expect(outcomeOf([row, late])).toEqual({
			ok: false,
			text: '1 个已处理；没处理成：T3：在Telegram选了「换 Runner 接手」'
		});
		expect(outcomeOf([], ['已经处理过了'])).toEqual({ ok: false, text: '已经处理过了' });
	});
});

describe('runner choices', () => {
	const all = [
		runner('officlaude', { text: '剩余 68%' }),
		runner('cchclaude', { light: 'grey', available: false, text: '连不上' }),
		runner('reclaude', { text: '剩余 42%', takes_model: true }),
		runner('codex', { light: 'red', available: false, text: '额度耗尽，23:30 恢复', takes_model: true }),
		runner('hermes')
	];
	it('puts the configured backups first, then who can work, then who cannot', () => {
		const rows = runnerChoices(all, [hold({ backup: ['cchclaude', 'reclaude'] })]);
		expect(rows.map((r) => [r.name, r.rank, r.why])).toEqual([
			['reclaude', 2, ''],
			['officlaude', 0, ''],
			['hermes', 0, ''],
			['cchclaude', 1, '连不上'],
			['codex', 0, '就是额度用完的这个']
		]);
		expect(firstChoice(rows)).toBe('reclaude');
	});
	it('offers another model of the same runner only when one model is spent', () => {
		const rows = runnerChoices(all, [hold({ window: 'model', model: 'gpt-5' })]);
		const codex = rows.find((r) => r.name === 'codex');
		expect(codex).toMatchObject({ current: true, why: '' });
		// ... but never by itself
		expect(firstChoice(rows)).toBe('officlaude');
	});
	it('keeps Hermes out of a release', () => {
		expect(runnerChoices(all, [hold({ task_id: 'release' })]).some((r) => r.name === 'hermes')).toBe(false);
	});
	it('picks none when nobody can work', () => {
		expect(firstChoice(runnerChoices([all[1]], [hold()]))).toBe('');
	});
});

describe('waitingOn', () => {
	it('counts the later steps, not the ones without that dependency', () => {
		const t = (id: string, parents: string[], status = 'todo') => ({ id, parents, status });
		const tasks = [t('a', [], 'blocked'), t('b', ['a']), t('c', ['b']), t('d', []), t('e', ['a'], 'done')];
		expect(waitingOn(tasks, ['a'])).toEqual(['b', 'c']);
		expect(waitingOn(tasks, [])).toEqual([]);
	});
});
