import { describe, expect, it } from 'vitest';

import type { TeamDeployState } from '$lib/apis/teams';
import type { TaskState } from '../model';
import {
	groupState,
	podClock,
	podProgress,
	podTone,
	podWord,
	relatedTasks,
	relationOf,
	trackEnd,
	trackGauge,
	trackStations,
	trackWaves,
	type Wave
} from './track';

const task = (id: string, key: string, parents: string[] = [], extra: Record<string, unknown> = {}) => ({
	id,
	key,
	seq: Number(key.slice(1)),
	parents,
	...extra
});
const st = (status: string, sub_status = status): TaskState => ({ status, sub_status });

// T1 → (T2 ∥ T3) → T4, and T5 hangs off T3
const TASKS = [
	task('a', 'T1', [], { started_at: 100, completed_at: 160 }),
	task('b', 'T2', ['a'], { started_at: 170 }),
	task('c', 'T3', ['a'], { started_at: 165 }),
	task('d', 'T4', ['b', 'c']),
	task('e', 'T5', ['c'])
];
const STATES = new Map<string, TaskState>([
	['a', st('done')],
	['b', st('running')],
	['c', st('running', 'review')],
	['d', st('todo', 'waiting_deps')],
	['e', st('todo', 'waiting_deps')]
]);

describe('trackWaves', () => {
	it('groups tasks by dependency depth, in planned order, with when each wave started', () => {
		const waves = trackWaves(TASKS, STATES);
		expect(waves.map((w) => w.ids)).toEqual([['a'], ['b', 'c'], ['d', 'e']]);
		expect(waves.map((w) => w.startedAt)).toEqual([100, 165, null]);
		expect(waves.map((w) => w.state)).toEqual(['done', 'active', 'pending']);
	});

	it('keeps the plan’s own layers when they cover every task, else falls back to depth', () => {
		const layers = [['T1'], ['T3', 'T2'], ['T5'], ['T4']];
		expect(trackWaves(TASKS, STATES, layers).map((w) => w.ids)).toEqual([['a'], ['b', 'c'], ['e'], ['d']]);
		// a task the lead added later is not in the plan: the depths decide
		const more = [...TASKS, task('f', 'T6', ['d'])];
		expect(trackWaves(more, STATES, layers).map((w) => w.ids)).toEqual([['a'], ['b', 'c'], ['d', 'e'], ['f']]);
	});

	it('has no start time for a task the replay has not reached', () => {
		const replay = new Map<string, TaskState>([['a', st('pending')]]);
		expect(trackWaves(TASKS, replay)[0].startedAt).toBeNull();
		expect(trackWaves([], STATES)).toEqual([]);
	});

	it('a group waits for you before it fails, fails before it works', () => {
		const t = [task('x', 'T1'), task('y', 'T2')];
		const s = (a: TaskState, b: TaskState) => new Map([['x', a], ['y', b]]);
		expect(groupState(t, s(st('running'), st('blocked', 'waiting_user')))).toBe('waiting');
		expect(groupState(t, s(st('running'), st('blocked', 'failed')))).toBe('failed');
		expect(groupState(t, s(st('done'), st('archived')))).toBe('done');
		expect(groupState(t, s(st('done'), st('todo', 'stopped')))).toBe('stopped');
	});
});

describe('trackGauge', () => {
	it('has zero progress and no current wave with no tasks', () => {
		expect(trackGauge([], STATES, [])).toEqual({
			total: 0,
			done: 0,
			ratio: 0,
			current: null,
			running: 0,
			needs: 0,
			failed: 0,
			segments: []
		});
	});

	it('counts finished and running tasks and weights segments by wave size', () => {
		expect(trackGauge(TASKS, STATES, trackWaves(TASKS, STATES))).toEqual({
			total: 5,
			done: 1,
			ratio: 0.2,
			current: 2,
			running: 2,
			needs: 0,
			failed: 0,
			segments: [
				{ index: 0, weight: 1, state: 'done' },
				{ index: 1, weight: 2, state: 'active' },
				{ index: 2, weight: 2, state: 'pending' }
			]
		});
	});

	it('counts a task waiting for a reply as needing attention', () => {
		const states = new Map(STATES).set('c', st('running', 'waiting_user'));
		const gauge = trackGauge(TASKS, states, trackWaves(TASKS, states));
		expect(gauge).toMatchObject({ running: 1, needs: 1 });
		expect(gauge.segments[1].state).toBe('waiting');
	});

	it('counts a task waiting for a replacement runner as needing attention', () => {
		const tasks = [task('p', 'T1', [], { trail: [{ from: 'cchclaude', to: null, reason: '额度用完' }] })];
		const states = new Map([['p', st('blocked')]]);
		const gauge = trackGauge(tasks, states, trackWaves(tasks, states));
		expect(gauge).toMatchObject({ needs: 1, failed: 0 });
	});

	it('reaches full progress when every task is done or archived', () => {
		const states = new Map(TASKS.map((t) => [t.id, st(t.id === 'a' ? 'archived' : 'done')]));
		const gauge = trackGauge(TASKS, states, trackWaves(TASKS, states));
		expect(gauge).toMatchObject({ total: 5, done: 5, ratio: 1, current: null, running: 0, needs: 0, failed: 0 });
	});

	it('counts failed tasks and preserves the failed wave state', () => {
		const states = new Map(STATES).set('c', st('failed'));
		const gauge = trackGauge(TASKS, states, trackWaves(TASKS, states));
		expect(gauge.failed).toBe(1);
		expect(gauge.segments[1].state).toBe('failed');
	});

	it('counts distinct known tasks per wave and numbers only displayed segments', () => {
		const waves: Wave[] = [
			{ index: 0, ids: ['missing'], startedAt: null, state: 'pending' },
			{ index: 1, ids: ['a'], startedAt: 100, state: 'skipped' },
			{ index: 2, ids: ['b', 'b', 'c', 'missing'], startedAt: 165, state: 'active' }
		];
		const gauge = trackGauge(TASKS, STATES, waves);
		expect(gauge.segments).toEqual([
			{ index: 1, weight: 1, state: 'skipped' },
			{ index: 2, weight: 2, state: 'active' }
		]);
		expect(gauge.current).toBe(2);
		expect(trackGauge(TASKS, STATES, [])).toEqual({ ...gauge, segments: [], current: null });
	});
});

describe('relatedTasks', () => {
	it('walks upstream and downstream transitively', () => {
		const r = relatedTasks(TASKS, 'c');
		expect([...r.up]).toEqual(['a']);
		expect([...r.down].sort()).toEqual(['d', 'e']);
		const root = relatedTasks(TASKS, 'a');
		expect(root.up.size).toBe(0);
		expect([...root.down].sort()).toEqual(['b', 'c', 'd', 'e']);
		expect(relatedTasks(TASKS, null).up.size).toBe(0);
	});

	it('says how each pod stands to the one in focus', () => {
		const r = relatedTasks(TASKS, 'b');
		expect(['a', 'b', 'c', 'd'].map((id) => relationOf(id, 'b', r))).toEqual(['up', 'self', 'other', 'down']);
		expect(relationOf('a', null, r)).toBeNull();
	});

	it('survives a cycle', () => {
		const loop = [task('x', 'T1', ['y']), task('y', 'T2', ['x'])];
		const r = relatedTasks(loop, 'x');
		expect([...r.up]).toEqual(['y']);
		expect([...r.down]).toEqual(['y']);
	});
});

describe('a pod', () => {
	it('takes one colour per state; one still waiting for others stays idle, not amber', () => {
		expect(podTone(TASKS[0], st('done'))).toBe('done');
		expect(podTone(TASKS[1], st('running'))).toBe('run');
		expect(podTone(TASKS[2], st('running', 'review'))).toBe('run');
		expect(podTone(TASKS[3], st('todo', 'waiting_deps'))).toBe('idle');
		expect(podTone(TASKS[3], st('ready', 'queued'))).toBe('wait');
		expect(podTone(TASKS[3], st('blocked', 'waiting_user'))).toBe('user');
		expect(podTone(TASKS[3], st('blocked', 'failed'))).toBe('fail');
		expect(podTone(TASKS[3], st('todo', 'stopped'))).toBe('stop');
		// stopped for a runner to be picked: needs you, not failed
		const paused = task('p', 'T9', [], { trail: [{ from: 'cchclaude', to: null, reason: '额度用完' }] });
		expect(podTone(paused, st('blocked', 'blocked'))).toBe('user');
		expect(podWord(paused, st('blocked', 'blocked'))).toBe('等你换执行器');
		expect(podWord(TASKS[3], st('todo', 'waiting_deps'))).toBe('等前置');
		expect(podWord(TASKS[2], st('running', 'review'))).toBe('审阅中');
	});

	it('its clock: how long it took, how long it has run, or whom it waits for', () => {
		const keys = new Map(TASKS.map((t) => [t.id, t.key]));
		expect(podClock(TASKS[0], st('done'), keys, STATES, 1000)).toEqual({ kind: 'took', text: '1m 00s' });
		expect(podClock(TASKS[1], st('running'), keys, STATES, 230)).toEqual({ kind: 'running', text: '1m 00s' });
		expect(podClock(TASKS[3], st('todo', 'waiting_deps'), keys, STATES, 230)).toEqual({ kind: 'waits', text: '等 T2、T3' });
		// replaying: no wall clock on a running task
		expect(podClock(TASKS[1], st('running'), keys, STATES, 230, true)).toBeNull();
	});

	it('its progress against how long such tasks usually take, amber once past it', () => {
		expect(podProgress({ since: 100, typical: 200 }, null, 200)).toEqual({ ratio: 0.5, over: false });
		expect(podProgress({ since: 100, typical: 200 }, null, 500)).toEqual({ ratio: 1, over: true });
		expect(podProgress({ typical: 100 }, 50, 100)).toEqual({ ratio: 0.5, over: false });
		expect(podProgress(null, 50, 100)).toBeNull();
	});
});

describe('trackStations', () => {
	const steps = (conclude: string, check: string) => ({
		steps: [
			{ key: 'plan' as const, state: 'done' as const },
			{ key: 'conclude' as const, state: conclude as 'done' },
			{ key: 'check' as const, state: check as 'done' }
		]
	});

	it('a running team: the conclusion and the check ahead of it, nothing it will not do', () => {
		const s = trackStations({ stage: steps('pending', 'pending') });
		expect(s.map((x) => `${x.key}:${x.state}`)).toEqual(['conclude:pending', 'accept:pending']);
		expect(trackStations({ stage: steps('pending', 'pending'), replay: true })).toEqual([]);
	});

	it('a finished project team: verdict and gaps, the review, the release steps with sha and CI, the archive', () => {
		const s = trackStations({
			stage: steps('done', 'done'),
			conclusion: {
				status: 'ready',
				model: 'gpt-6.2-sol',
				chars: 2619,
				acceptance: { status: 'ready', verdict: 'partial', gaps: [{ title: 'a', detail: 'b' }] },
				vault_archive: { status: 'saved', path: '项目/HaloWebUI/侧栏重排.md' }
			},
			deploy: {
				status: 'succeeded',
				sha: '4f1e7e00a24231c',
				ci_url: 'https://ci/run/1',
				seconds: 642,
				audit: { reviewer: 'codex', rounds: 2 },
				steps: [
					{ key: 'review', label: '交付前独立审查', status: 'done', detail: '第 1 轮审查通过（Codex）' },
					{ key: 'merge', label: '合并到主分支', status: 'done' },
					{ key: 'push', label: '推送 origin', status: 'done' },
					{ key: 'ci', label: '等待 CI 构建', status: 'done' },
					{ key: 'deploy', label: '拉取并部署', status: 'done' }
				]
			} as unknown as TeamDeployState,
			ships: true
		});
		expect(s.map((x) => `${x.key}:${x.state}`)).toEqual([
			'conclude:done',
			'accept:done',
			'audit:done',
			'deploy:done',
			'archive:done'
		]);
		expect(s[0].readout).toBe('gpt-6.2-sol · 2.6k 字');
		expect(s[1]).toMatchObject({ verdict: 'partial', gaps: 1, readout: '部分达成 · 1 处缺口' });
		expect(s[2].readout).toContain('codex');
		expect(s[2].readout).toContain('第 1 轮通过');
		expect(s[3].steps?.map((n) => n.key)).toEqual(['merge', 'push', 'ci', 'deploy']);
		expect(s[3]).toMatchObject({ sha: '4f1e7e0', ciUrl: 'https://ci/run/1', readout: '已上线 · 10m 42s' });
		expect(s[4].readout).toBe('Obsidian · 侧栏重排');
	});

	it('a team that will ship: the review it is set to and the release, pending', () => {
		const s = trackStations({
			stage: steps('pending', 'pending'),
			ships: true,
			strategy: { presetLabel: '', command: '', flow: '', review: null, roles: [], audit: { text: '', rounds: 2, runner: 'codex', model: 'gpt-6.2', effort: 'high' } }
		});
		expect(s.map((x) => `${x.key}:${x.state}`)).toEqual(['conclude:pending', 'accept:pending', 'audit:pending', 'deploy:pending']);
		expect(s[2].readout).toBe('codex · gpt-6.2 (high) · 最多 2 轮');
	});

	it('a failed release says why; an unmet goal fails the check; a stopped team has no future', () => {
		const s = trackStations({
			conclusion: { status: 'ready', acceptance: { status: 'ready', verdict: 'unmet' } },
			deploy: { status: 'failed', error: 'docker pull timeout', steps: [{ key: 'merge', label: '合并', status: 'done' }, { key: 'deploy', label: '部署', status: 'failed' }] }
		});
		expect(s.find((x) => x.key === 'accept')?.state).toBe('failed');
		expect(s.find((x) => x.key === 'deploy')).toMatchObject({ state: 'failed', readout: 'docker pull timeout' });
		expect(trackStations({ stopped: true })).toEqual([]);
	});

	it('the end of the run: done, failed release, stopped — none while something is still going', () => {
		expect(trackEnd({ phase: 'running' })).toBeNull();
		expect(trackEnd({ phase: 'completed', stations: [{ key: 'conclude', label: '', state: 'active', readout: '' }] })).toBeNull();
		expect(trackEnd({ phase: 'completed' })).toBe('done');
		expect(trackEnd({ phase: 'completed', deploy: { status: 'failed' } })).toBe('fail');
		expect(trackEnd({ phase: 'running', stopped: true })).toBe('stop');
	});
});
