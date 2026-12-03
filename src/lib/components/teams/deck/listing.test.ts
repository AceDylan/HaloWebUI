import { describe, expect, it } from 'vitest';

import { dayGroupOf, dayGroups, rowFacts, rowWhen, tookText, workflowTag } from './listing';

// Wednesday 3 December 2026, 15:00 local time (built from local parts: any time zone)
const at = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime() / 1000;
const NOW = at(2026, 12, 3, 15, 0);

describe('day groups', () => {
	it('files a moment under 今天 / 昨天 / 本周 (from Monday) / 更早', () => {
		expect(dayGroupOf(at(2026, 12, 3, 0, 1), NOW)).toBe('today');
		expect(dayGroupOf(at(2026, 12, 2, 23, 59), NOW)).toBe('yesterday');
		expect(dayGroupOf(at(2026, 11, 30, 9), NOW)).toBe('week'); // Monday
		expect(dayGroupOf(at(2026, 11, 29, 22), NOW)).toBe('earlier'); // Sunday before
	});

	it('on a Monday, yesterday is 昨天 and nothing is 本周', () => {
		const monday = at(2026, 11, 30, 10);
		expect(dayGroupOf(at(2026, 11, 29, 10), monday)).toBe('yesterday');
		expect(dayGroupOf(at(2026, 11, 28, 10), monday)).toBe('earlier');
	});

	it('keeps the list’s order inside a group and only the groups that have rows', () => {
		const rows = [
			{ id: 1, t: at(2026, 12, 3, 14) },
			{ id: 2, t: at(2026, 12, 3, 9) },
			{ id: 3, t: at(2026, 11, 20) },
			{ id: 4, t: at(2026, 12, 1) },
			{ id: 5, t: at(2026, 10, 1) }
		];
		const groups = dayGroups(rows, (r) => r.t, NOW);
		expect(groups.map((g) => [g.label, g.rows.map((r) => r.id)])).toEqual([
			['今天', [1, 2]],
			['本周', [4]],
			['更早', [3, 5]]
		]);
		expect(dayGroups([], (r: { t: number }) => r.t, NOW)).toEqual([]);
	});
});

describe('a row’s read-outs', () => {
	it('says when without repeating the group’s day', () => {
		expect(rowWhen(NOW - 30, NOW)).toBe('刚刚');
		expect(rowWhen(NOW - 12 * 60, NOW)).toBe('12 分钟前');
		expect(rowWhen(at(2026, 12, 3, 9, 5), NOW)).toBe('09:05');
		expect(rowWhen(at(2026, 12, 2, 14, 52), NOW)).toBe('14:52');
		expect(rowWhen(at(2026, 12, 1, 8, 0), NOW)).toBe('周二 08:00');
		expect(rowWhen(at(2026, 11, 27, 9, 17), NOW)).toBe('11月27日');
		expect(rowWhen(at(2025, 11, 27), NOW)).toBe('2025/11/27');
	});

	it('tags /work teams by preset and leaves free collaboration untagged', () => {
		expect(workflowTag('work', 'fast')).toBe('/work 快速');
		expect(workflowTag('work', 'deep')).toBe('/work 深度');
		expect(workflowTag('work', null)).toBe('/work 默认');
		expect(workflowTag('auto', null)).toBe('');
	});

	it('lists members, tasks, the time taken (only with both ends) and where it was started', () => {
		const f = rowFacts(
			{
				updated_at: at(2026, 12, 2, 14, 52),
				workflow: 'work',
				work_preset: 'fast',
				member_count: 3,
				task_count: 3,
				approved_at: 1000,
				finished_at: 1000 + 51 * 60,
				origin: 'telegram'
			},
			NOW
		);
		expect(f).toEqual({ when: '14:52', tag: '/work 快速', facts: ['3 成员', '3 任务', '用时 51 分'], origin: 'Telegram' });
		expect(rowFacts({ updated_at: NOW - 5, approved_at: 10, finished_at: null }, NOW).facts).toEqual([]);
		expect(tookText(42)).toBe('用时 42 秒');
		expect(tookText(3600 + 12 * 60)).toBe('用时 1 小时 12 分');
		expect(tookText(7200)).toBe('用时 2 小时');
	});
});
