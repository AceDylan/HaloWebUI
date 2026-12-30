import { describe, expect, it } from 'vitest';
import type { TaskInboxItem, TaskInboxResponse } from '$lib/apis/hermes';
import { taskKey, taskWindowRows } from './task-window-rows';

const OPENED = 1_800_000_000_000;
const item = (id: string, more: Partial<TaskInboxItem> = {}): TaskInboxItem => ({
	id,
	bucket: 'running',
	kind: 'runner',
	source: 'telegram',
	title: id,
	status: 'running',
	status_label: '运行中',
	timestamp: OPENED / 1000 - 60,
	...more
});
const inbox = (more: Partial<TaskInboxResponse> = {}): TaskInboxResponse => ({
	days: 7,
	attention: [],
	running: [],
	ended: [],
	counts: { attention: 0, running: 0, ended: 0 },
	...more
});
const RUN = '20261230-101500-abcdef12';
const ended = (more: Partial<TaskInboxItem> = {}) =>
	item(`runner-stat:${RUN}`, { run_id: RUN, bucket: 'ended', status: 'done', timestamp: OPENED / 1000 + 5, ...more });

describe('task window rows', () => {
	it('shows only what ended since it opened, and lights it up once', () => {
		const before = taskWindowRows(
			inbox({ running: [item(`runner-stat:${RUN}`, { run_id: RUN })], ended: [ended({ id: 'old', run_id: null, timestamp: 1 })] }),
			null,
			OPENED
		);
		expect(before.ended).toEqual([]);
		expect(before.fresh).toEqual([]);
		const done = taskWindowRows(inbox({ ended: [ended()] }), before, OPENED);
		expect(done.ended.map((row) => row.id)).toEqual([`runner-stat:${RUN}`]);
		expect(done.fresh).toEqual([`run:${RUN}`]);
		expect(taskWindowRows(inbox({ ended: [ended()] }), done, OPENED).fresh).toEqual([]);
		// dismissed stays away
		expect(taskWindowRows(inbox({ ended: [ended()] }), done, OPENED, new Set([`run:${RUN}`])).ended).toEqual([]);
	});

	it('takes a run resumed after its quota for the same work', () => {
		const next = item(`runner:${RUN}-a1`, { run_id: `${RUN}-a1` });
		expect(taskKey(next)).toBe(`run:${RUN}`);
		const before = taskWindowRows(inbox({ running: [item(`runner-stat:${RUN}`, { run_id: RUN })] }), null, OPENED);
		const rows = taskWindowRows(inbox({ running: [next], ended: [ended({ status: 'stopped' })] }), before, OPENED);
		expect(rows.ended).toEqual([]);
		expect(rows.fresh).toEqual([]);
	});

	it('counts a run gone from every list as ended, unless its source could not be read', () => {
		const chat = item('hermes:c1', { kind: 'hermes', chat_id: 'c1', source: 'web' });
		const far = item(`runner-stat:${RUN}`, { run_id: RUN });
		const before = taskWindowRows(inbox({ running: [chat, far] }), null, OPENED);
		const rows = taskWindowRows(inbox({ source_status: { runner: 'unavailable' } }), before, OPENED);
		expect(rows.ended.map((row) => [row.id, row.status_label])).toEqual([['hermes:c1', '已结束']]);
		// it stays there on the next read
		expect(taskWindowRows(inbox(), rows, OPENED).ended).toHaveLength(1);
		// the chat's reply handed the work to a background run: still going
		const handed = taskWindowRows(inbox({ running: [item('runner:x', { chat_id: 'c1' })] }), before, OPENED);
		expect(handed.ended.some((row) => row.id === 'hermes:c1')).toBe(false);
	});

	it('lights up a task that begins to wait for the user', () => {
		const before = taskWindowRows(inbox({ running: [item(`runner-stat:${RUN}`, { run_id: RUN })] }), null, OPENED);
		const asking = item(`runner-stat:${RUN}`, { run_id: RUN, bucket: 'attention', status: 'question' });
		const rows = taskWindowRows(inbox({ attention: [asking] }), before, OPENED);
		expect(rows.fresh).toEqual([`run:${RUN}`]);
		expect(rows.ended).toEqual([]);
	});
});
