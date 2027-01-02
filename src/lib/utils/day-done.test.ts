import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getRunnerVoyages: vi.fn(), getTaskInbox: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);

import { doneText, doneThings, startOfDay, startOfWeek } from './day-done';

const at = new Date(2027, 0, 2, 9, 30).getTime() / 1000;
const voyage = (id: string, more = {}) => ({ id, agent: 'codex', at, title: '修好登录', duration_s: 900, ...more });
const ended = (id: string, more = {}) => ({ id, bucket: 'ended', kind: 'answer', source: 'web', title: '哪家快递能寄锂电池', status: 'done', status_label: '完成', timestamp: at + 60, session_id: 'c1', ...more });

describe('做过的事', () => {
	beforeEach(() => {
		api.getRunnerVoyages.mockReset().mockResolvedValue({ voyages: [], running: [], live: true });
		api.getTaskInbox.mockReset().mockResolvedValue({ ended: [] });
	});

	it('takes both sources, each thing once, and only what really ended well since then', async () => {
		api.getRunnerVoyages.mockResolvedValue({ voyages: [voyage('r1'), voyage('r0', { at: at - 2 * 86400 }), voyage('r3', { title: '' })], running: [], live: true });
		api.getTaskInbox.mockResolvedValue({
			ended: [ended('answer:1'), ended('runner:r1', { kind: 'runner', agent: 'codex', run_id: 'r1', title: '修好登录页', timestamp: at }), ended('answer:2', { status: 'failed' })]
		});
		const found = await doneThings('tok', at - 3600);
		expect(found.map((one) => [one.id, one.title, one.by, one.minutes])).toEqual([
			['r1', '修好登录页', 'Codex', 15],
			['answer:1', '哪家快递能寄锂电池', '精答', 0]
		]);
	});
	it('goes on with one source when the other does not answer', async () => {
		api.getTaskInbox.mockRejectedValue(new Error('offline'));
		api.getRunnerVoyages.mockResolvedValue({ voyages: [voyage('r1')], running: [], live: true });
		expect(await doneThings('tok', at - 3600)).toHaveLength(1);
		api.getRunnerVoyages.mockRejectedValue(new Error('offline'));
		await expect(doneThings('tok', at - 3600)).rejects.toThrow('offline');
	});
	it('writes lines for a day, and days for a week', () => {
		const things = [
			{ id: 'a', title: '修好登录', at, minutes: 15, by: 'Codex', href: '' },
			{ id: 'b', title: '选定 NAS', at: at + 86400, minutes: 0, by: '讨论', href: '' }
		];
		expect(doneText(things, { a: '顺手换了图标' })).toBe('## 今天做过的事\n\n- 修好登录（Codex，15 分钟）：顺手换了图标\n- 选定 NAS（讨论）');
		const week = doneText(things, {}, true);
		expect(week).toContain('### 1月2日 周六\n\n- 修好登录');
		expect(week).toContain('### 1月3日 周日');
		expect(doneText([])).toBe('');
	});
	it('starts a day at midnight and a week on Monday', () => {
		const sunday = new Date(2027, 0, 3, 22, 0);
		expect(new Date(startOfWeek(sunday) * 1000).getDate()).toBe(28);
		expect(new Date(startOfDay(0, sunday) * 1000).getHours()).toBe(0);
	});
});
