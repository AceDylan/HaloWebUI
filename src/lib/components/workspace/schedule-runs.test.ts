import { describe, expect, it } from 'vitest';
import type { HermesJobExecution } from '$lib/apis/hermes';
import { runDelivery, runDuration, runStatus, runsTally, runTime } from './schedule-runs';

const run = (over: Partial<HermesJobExecution> = {}): HermesJobExecution => ({
	status: 'completed',
	source: 'builtin',
	claimed_at: '2026-12-19T15:40:14.637+08:00',
	started_at: '2026-12-19T15:40:14.944+08:00',
	finished_at: '2026-12-19T15:40:17.780+08:00',
	scheduled_at: '2026-12-19T07:40:00+00:00',
	delivery: 'suppressed',
	error: null,
	...over
});

describe('schedule runs', () => {
	it('names statuses and deliveries in words, unknown ones fall back', () => {
		expect(runStatus('completed')).toEqual({ label: '成功', tone: 'ok' });
		expect(runStatus('failed').tone).toBe('failed');
		expect(runStatus('claimed').label).toBe('排队中');
		expect(runStatus('odd')).toEqual({ label: '结果不明', tone: 'unknown' });
		expect(runDelivery('delivered')).toBe('已送达');
		expect(runDelivery('suppressed')).toBe('未发送（无新内容）');
		expect(runDelivery('weird')).toBe('weird');
		expect(runDelivery(null)).toBe('');
	});

	it('measures a run from start (or pickup) to finish', () => {
		expect(runDuration(run())).toBe('3 秒');
		expect(runDuration(run({ started_at: null }))).toBe('3 秒');
		expect(
			runDuration(run({ started_at: '2026-12-19T10:00:00Z', finished_at: '2026-12-19T10:02:05Z' }))
		).toBe('2 分 5 秒');
		expect(
			runDuration(run({ started_at: '2026-12-19T10:00:00Z', finished_at: '2026-12-19T11:04:00Z' }))
		).toBe('1 小时 4 分');
		expect(runDuration(run({ finished_at: null }))).toBe('');
		expect(runDuration(run({ finished_at: '2026-12-19T00:00:00Z' }))).toBe('');
	});

	it('times a run by start, then pickup, then its slot', () => {
		expect(runTime(run())).toBe(Date.parse('2026-12-19T15:40:14.944+08:00'));
		expect(runTime(run({ started_at: null }))).toBe(Date.parse('2026-12-19T15:40:14.637+08:00'));
		expect(runTime(run({ started_at: null, claimed_at: null }))).toBe(
			Date.parse('2026-12-19T07:40:00+00:00')
		);
		expect(runTime(run({ started_at: null, claimed_at: null, scheduled_at: null }))).toBeNull();
	});

	it('tallies the list', () => {
		const tally = runsTally([run(), run(), run({ status: 'failed' }), run({ status: 'running' })]);
		expect(tally.ok).toBe(2);
		expect(tally.failed).toBe(1);
		expect(tally.text).toBe('最近 4 次：成功 2 · 失败 1 · 进行中 1');
	});
});
