// 任务航线 (the mission track), mounted in a DOM: the waves and pods each state draws, a pod picked
// and pointed at, the way to its details, the stations after the tasks, and no ambient motion
// unless the workbench allows it.
import { afterEach, describe, expect, it } from 'vitest';
import type { SvelteComponent } from 'svelte';
import type { LiveTask } from '$lib/apis/teams';
import { installDominoDom } from '$lib/test-support/domino-dom';

import { liveStates } from '../model';
import fx from './work-live.fixture.json';

installDominoDom('http://localhost/');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let app: SvelteComponent;
let target: HTMLElement;

const mount = async (props: Record<string, unknown>) => {
	const { default: MissionTrack } = await import('./MissionTrack.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new MissionTrack({ target, props: { lead: { name: 'team-lead', status: 'coordinating', now: '调度中' }, ...props } });
	await sleep(5);
	return app;
};
const q = (sel: string) => target.querySelector(sel) as HTMLElement;
const qa = (sel: string) => [...target.querySelectorAll(sel)] as HTMLElement[];
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const pod = (key: string) => q(`[data-track-key="${key}"]`);

afterEach(() => {
	app?.$destroy();
	target?.remove();
});

const NOW = Date.now() / 1000;
type Fx = { tasks: LiveTask[]; members: { name: string; role?: string }[] };
const dev = fx.dev as unknown as Fx;
const stage = {
	key: 'running',
	steps: [
		{ key: 'plan', state: 'done' },
		{ key: 'approve', state: 'done' },
		{ key: 'run', state: 'active' },
		{ key: 'conclude', state: 'pending' },
		{ key: 'check', state: 'pending' }
	],
	running: [{ key: 'T3', member: 'codex-dev', text: 'apply_patch routers/orders.py', since: NOW - 300, typical: 600 }]
};

describe('MissionTrack', () => {
	it('hangs every task on the spine in its wave, each pod saying its step, state, run and clock', async () => {
		const tasks = dev.tasks.map((t) => (t.key === 'T3' ? { ...t, started_at: NOW - 300 } : t));
		await mount({ tasks, states: liveStates(tasks), members: dev.members, stage });
		expect(qa('[data-track-pod]').length).toBe(tasks.length);
		expect(text(q('[data-track-meta]'))).toContain(`/${tasks.length}`);
		// T1 done, its runner switched (offiagy → agy)
		expect(pod('T1').getAttribute('data-tone')).toBe('done');
		expect(text(q('[data-track-key="T1"] [data-track-switch]'))).toContain('agy');
		// T3 at work: what it is doing, the run it is on, how far against the usual time
		const t3 = pod('T3');
		expect(t3.getAttribute('data-tone')).toBe('run');
		expect(text(t3.querySelector('[data-track-now]'))).toContain('apply_patch routers/orders.py');
		expect(text(t3.querySelector('[data-track-run]'))).toContain('gpt-6.2-astra (xhigh)');
		expect(t3.querySelector('[data-track-meter]')).toBeTruthy();
		expect(t3.querySelector('[data-track-clock="running"]')).toBeTruthy();
		// T4 waits for T3: idle (not amber), says whom it waits for; its step set, not run yet
		const t4 = pod('T4');
		expect(t4.getAttribute('data-tone')).toBe('idle');
		expect(text(t4.querySelector('[data-track-state]'))).toBe('等 T3');
		expect(t4.querySelector('[data-track-run]')!.hasAttribute('data-planned')).toBe(true);
		// a step name where the task has one; the stations ahead (conclusion, check) are pending
		expect(text(q('[data-track-key="T4"] .mt-pod-key'))).toContain('前端开发');
		expect(qa('[data-track-station]').map((s) => `${s.getAttribute('data-track-station')}:${s.getAttribute('data-state')}`)).toEqual([
			'conclude:pending',
			'accept:pending'
		]);
		expect(q('[data-track-end]')).toBeFalsy();
	});

	it('picks a pod (and again to let go), opens its details, jumps to a dependency, lights its relations', async () => {
		const tasks = dev.tasks;
		const app = await mount({ tasks, states: liveStates(tasks), members: dev.members });
		const picked: (string | null)[] = [];
		const inspected: string[] = [];
		app.$on('select', (e: CustomEvent) => picked.push(e.detail));
		app.$on('inspect', (e: CustomEvent) => inspected.push(e.detail));
		const t3 = tasks.find((t) => t.key === 'T3') as LiveTask;
		const t2 = tasks.find((t) => t.key === 'T2') as LiveTask;
		q(`[data-track-pick="${t3.id}"]`).click();
		app.$set({ selected: t3.id });
		await sleep(5);
		expect(q(`[data-track-pick="${t3.id}"]`).getAttribute('aria-pressed')).toBe('true');
		expect(pod('T3').hasAttribute('data-selected')).toBe(true);
		q(`[data-track-pick="${t3.id}"]`).click();
		expect(picked).toEqual([t3.id, null]);

		q(`[data-track-inspect="${t3.id}"]`).click();
		expect(inspected).toEqual([t3.id]);

		// a picked pod keeps its relations lit; let go, then point at T3: T1 and T2 are upstream,
		// what follows is downstream
		expect(pod('T2').getAttribute('data-related')).toBe('up');
		app.$set({ selected: null });
		await sleep(5);
		expect(pod('T2').hasAttribute('data-related')).toBe(false);
		pod('T3').dispatchEvent(new Event('pointerenter'));
		await sleep(5);
		expect(pod('T2').getAttribute('data-related')).toBe('up');
		expect(pod('T1').getAttribute('data-related')).toBe('up');
		expect(pod('T4').getAttribute('data-related')).toBe('down');
		pod('T3').dispatchEvent(new Event('pointerleave'));
		await sleep(5);
		expect(pod('T2').hasAttribute('data-related')).toBe(false);

		// the dependency chip pulses the task it names
		q('[data-track-key="T3"] [data-track-dep="T2"]').click();
		await sleep(10);
		expect(pod('T2').hasAttribute('data-flash')).toBe(true);
		expect(q(`[data-track-pod="${t2.id}"]`)).toBe(pod('T2'));
	});

	it('a step stopped for a runner needs you; a parallel wave says so', async () => {
		const paused = fx.frontend_paused as unknown as Fx;
		const app = await mount({
			tasks: paused.tasks,
			states: liveStates(paused.tasks),
			members: paused.members,
			needs: new Map([[paused.tasks.find((t) => t.key === 'T4')?.id, { kind: 'runner', text: 'cchclaude 额度用完' }]])
		});
		const t4 = pod('T4');
		expect(t4.getAttribute('data-tone')).toBe('user');
		expect(text(t4.querySelector('[data-track-state]'))).toContain('等你换执行器');
		expect(text(t4.querySelector('[data-track-need="runner"]'))).toContain('换执行器');
		const asked: unknown[] = [];
		app.$on('need', (e: CustomEvent) => asked.push(e.detail));
		(t4.querySelector('[data-track-need] button') as HTMLElement).click();
		expect(asked).toEqual([{ id: paused.tasks.find((t) => t.key === 'T4')?.id, kind: 'runner' }]);

		// two tasks after T1, side by side
		const tasks = [
			{ ...dev.tasks[0] },
			{ ...dev.tasks[1], parents: [dev.tasks[0].id] },
			{ ...dev.tasks[2], parents: [dev.tasks[0].id] }
		];
		app.$set({ tasks, states: liveStates(tasks), layers: [['T1'], ['T2', 'T3']], needs: new Map() });
		await sleep(5);
		expect(text(q('[data-track-wave="2"] [data-track-parallel]'))).toBe('并行 ×2');
		expect(q('[data-track-wave="2"] .mt-pods').hasAttribute('data-many')).toBe(true);
	});

	it('the stations after the tasks, the closing ring, and motion only when allowed', async () => {
		const tasks: LiveTask[] = dev.tasks.map((t) => ({ ...t, status: 'done', sub_status: 'done' as const }));
		const app = await mount({
			tasks,
			states: liveStates(tasks),
			members: dev.members,
			phase: 'completed',
			conclusion: { status: 'ready', model: 'gpt-6.2-sol', acceptance: { status: 'ready', verdict: 'met' } },
			deploy: {
				status: 'succeeded',
				sha: '4f1e7e00a2',
				ci_url: 'https://ci.example/run/1',
				steps: [
					{ key: 'merge', label: '合并到主分支', status: 'done' },
					{ key: 'push', label: '推送 origin', status: 'done' },
					{ key: 'deploy', label: '拉取并部署', status: 'done' }
				]
			},
			endText: '用时 51m 37s',
			motion: false
		});
		expect(qa('[data-track-station]').map((s) => s.getAttribute('data-track-station'))).toEqual(['conclude', 'accept', 'deploy']);
		expect(qa('[data-track-deploy-step]').map((s) => s.getAttribute('data-state'))).toEqual(['done', 'done', 'done']);
		expect(text(q('[data-track-station="deploy"]'))).toContain('4f1e7e0');
		expect(q('[data-track-ci]').getAttribute('href')).toBe('https://ci.example/run/1');
		expect(text(q('[data-track-end="done"]'))).toContain('全部完成');
		expect(text(q('[data-track-end="done"]'))).toContain('用时 51m 37s');
		// nothing moves when the workbench says no (touch screens, reduced motion, a phone)
		expect(q('[data-mission-track]').hasAttribute('data-motion')).toBe(false);
		expect(qa('[data-track-motion]').length).toBe(0);

		const running = dev.tasks;
		app.$set({ tasks: running, states: liveStates(running), phase: 'running', conclusion: null, deploy: null, motion: true });
		await sleep(5);
		expect(q('[data-mission-track]').hasAttribute('data-motion')).toBe(true);
		expect(qa('[data-track-motion]').length).toBe(1);
		expect(q('[data-track-end]')).toBeFalsy();
	});

	it('renders the voyage gauge, hexagonal wave gates and reactor orbits without touching motion hooks', async () => {
		const tasks = dev.tasks;
		const app = await mount({ tasks, states: liveStates(tasks), members: dev.members, motion: false });
		const gauge = q('[data-track-gauge]');
		expect(gauge).toBeTruthy();
		expect(gauge.getAttribute('role')).toBe('progressbar');
		expect(gauge.getAttribute('aria-label')).toBe('任务航程');
		expect(gauge.getAttribute('aria-valuenow')).toBe('2');
		expect(gauge.getAttribute('aria-valuemax')).toBe(String(tasks.length));
		expect(qa('[data-track-gauge-seg]').length).toBe(qa('[data-track-wave]').length);
		expect(text(q('[data-track-gauge-wave]'))).toBe(`W3/${qa('[data-track-wave]').length}`);
		expect(text(q('[data-track-gauge-count="running"]'))).toBe('运行 1');
		expect(q('[data-track-gauge-count="needs"]')).toBeFalsy();
		expect(q('[data-track-gauge-count="failed"]')).toBeFalsy();
		expect(q('[data-track-wave="1"] .mt-hex').getAttribute('data-state')).toBe('done');
		expect(q('[data-track-wave="1"] .mt-hex-orbit')).toBeFalsy();
		expect(q('[data-track-wave="3"] .mt-hex').getAttribute('data-state')).toBe('active');
		expect(q('[data-track-wave="3"] .mt-hex-orbit')).toBeTruthy();
		expect(q('[data-track-wave="3"] .mt-hex-orbit').hasAttribute('data-track-motion')).toBe(false);
		expect(qa('[data-track-motion]').length).toBe(0);

		// motion=true: the active wave's reactor orbit stays off [data-track-motion]
		app.$set({ motion: true });
		await sleep(5);
		expect(qa('[data-track-motion]').length).toBe(1);

		// waiting wave also gets a reactor orbit; failed and done waves do not
		const mixed: LiveTask[] = tasks.map((t) =>
			t.key === 'T4'
				? { ...t, status: 'running', sub_status: 'waiting_user' as const }
				: t.key === 'T5'
					? { ...t, status: 'failed', sub_status: 'failed' as const }
					: t
		);
		app.$set({ tasks: mixed, states: liveStates(mixed) });
		await sleep(5);
		expect(text(q('[data-track-gauge-count="running"]'))).toBe('运行 1');
		expect(text(q('[data-track-gauge-count="needs"]'))).toBe('待你 1');
		expect(text(q('[data-track-gauge-count="failed"]'))).toBe('失败 1');
		expect(q('[data-track-wave="4"] .mt-hex').getAttribute('data-state')).toBe('waiting');
		expect(q('[data-track-wave="4"] .mt-hex-orbit')).toBeTruthy();
		expect(q('[data-track-wave="5"] .mt-hex').getAttribute('data-state')).toBe('failed');
		expect(q('[data-track-wave="5"] .mt-hex-orbit')).toBeFalsy();
		expect(qa('.mt-hex-orbit[data-track-motion]').length).toBe(0);
	});

	it('settles the gauge and shows ARRIVED when completed, and hides the gauge when empty', async () => {
		const doneTasks: LiveTask[] = dev.tasks.map((t) => ({ ...t, status: 'done', sub_status: 'done' as const }));
		const app = await mount({
			tasks: doneTasks,
			states: liveStates(doneTasks),
			members: dev.members,
			phase: 'completed',
			endText: '用时 41m 40s'
		});
		expect(text(q('[data-track-gauge-pct]'))).toContain('100');
		expect(q('[data-track-gauge-wave]')).toBeFalsy();
		expect(qa('[data-track-gauge-count]').length).toBe(0);
		expect(text(q('[data-track-end="done"] .mt-end-tag'))).toBe('ARRIVED');
		expect(text(q('[data-track-end="done"]'))).toContain('全部完成');
		expect(text(q('[data-track-end="done"]'))).toContain('用时 41m 40s');

		app.$set({ tasks: [], states: new Map(), phase: 'running', endText: '' });
		await sleep(5);
		expect(q('[data-track-gauge]')).toBeFalsy();
		expect(q('.mt-spine').hasAttribute('data-empty')).toBe(true);
	});
});
