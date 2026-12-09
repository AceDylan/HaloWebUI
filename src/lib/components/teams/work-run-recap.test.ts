import { describe, expect, it } from 'vitest';
import type { LiveSnapshot } from '$lib/apis/teams';
import { workRunRecap } from './work-run-recap';

const task = (extra: Record<string, unknown> = {}) => ({
	key: 'T1',
	step: 'dev',
	step_label: '写后端',
	title: '接口开发',
	status: 'done',
	started_at: 100,
	completed_at: 240,
	attempts: 1,
	trail: [],
	...extra
});
const live = (tasks: Record<string, unknown>[], fields: Record<string, unknown> = {}) =>
	({
		team: { workflow: 'work', phase: 'completed', approved_at: 100, completed_at: 260, ...fields },
		tasks
	}) as unknown as LiveSnapshot;

describe('workRunRecap', () => {
	it('uses board wall time and compares individual completed tasks, not a sum of parallel durations', () => {
		const result = workRunRecap(
			live([
				task(),
				task({ key: 'T2', started_at: 110, completed_at: 248 }),
				task({ key: 'T3', started_at: 100, completed_at: null }),
				task({ status: 'blocked' })
			])
		);
		expect(result).toMatchObject({
			wall: 160,
			longest: { label: 'T1 · 写后端', seconds: 140 },
			measured: 2,
			completed: 3,
			retries: 0,
			switches: 0,
			details: []
		});
	});

	it('counts runs after the first, not review rounds or fallback candidates; only actual changes of assignment count', () => {
		const switched = task({
			attempts: 3,
			trail: [
				{ from: 'codex', to: null },
				{ from: 'codex', to: 'codex' },
				{ from: 'codex', to: 'agy', phase: 'plan' },
				{ from: 'agy', to: 'codex', phase: 'user' }
			]
		});
		const nextReviewRound = task({
			key: 'T2',
			chosen: 'agy',
			executor: 'codex',
			backup: ['hermes']
		});
		const result = workRunRecap(
			live([switched, nextReviewRound, task({ attempts: 0, status: 'blocked' })])
		);
		expect(result).toMatchObject({
			retries: 2,
			switches: 2,
			details: [{ label: 'T1 · 写后端', retries: 2, moves: ['codex → agy', 'agy → codex'] }]
		});
	});

	it('drops stale terminal timestamps for reopened/running or unconfirmed teams and ignores unrelated workflows', () => {
		expect(workRunRecap(null)).toBeNull();
		for (const fields of [
			{ phase: 'running' },
			{ workflow: 'auto' },
			{ phase: 'stopped', stop_confirmed: false },
			{ phase: 'stopped', stop_confirmed: undefined },
			{ phase: 'attention', stop_confirmed: false }
		])
			expect(workRunRecap(live([task()], fields))).toBeNull();
		const stopped = workRunRecap(
			live([task()], { phase: 'stopped', stop_confirmed: true, stopped_at: 280 })
		);
		expect(stopped).toMatchObject({ stopped: true, wall: 180 });
		expect(workRunRecap(live([task()], { round: 1 }))).toMatchObject({ additionalRounds: 1 });
	});

	it('keeps zero-length measurements and never turns missing counters or bad timestamps into zero', () => {
		const unknown = task({ attempts: undefined, trail: undefined, started_at: NaN });
		expect(workRunRecap(live([unknown], { completed_at: 90 }))).toBeNull();
		const result = workRunRecap(
			live([unknown, task({ started_at: 150, completed_at: 150, attempts: 2 })], {
				approved_at: Infinity
			})
		);
		expect(result).toMatchObject({
			wall: null,
			longest: { seconds: 0 },
			measured: 1,
			completed: 2,
			retries: 1,
			switches: null
		});
	});
});
