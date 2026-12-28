import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readable } from 'svelte/store';
import type { ComponentType, SvelteComponent } from 'svelte';
import type { LiveTask, TeamEvent } from '$lib/apis/teams';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getTeamConclusion: vi.fn(),
	getTeam: vi.fn(),
	getTeamEvents: vi.fn(),
	getTeamTask: vi.fn(),
	getTeamsMeta: vi.fn(),
	checkRunners: vi.fn(),
	approveTeam: vi.fn(),
	cancelTeam: vi.fn(),
	controlTeam: vi.fn(),
	editTeamPlan: vi.fn(),
	fillTeamGaps: vi.fn(),
	replanTeam: vi.fn(),
	adjustTeam: vi.fn(),
	decideTeamChange: vi.fn(),
	retryTeamTask: vi.fn(),
	sendTeamMessage: vi.fn(),
	taskDiagnosis: vi.fn(),
	markTeamAssistantReverted: vi.fn(),
	teamFilePath: (teamId: string, path: string) => `/api/v1/teams/${teamId}/files/${path}`,
	teamFileUrl: (teamId: string, path: string) => `/api/v1/teams/${teamId}/files/${path}`
}));
vi.mock('$lib/apis/teams', () => api);
vi.mock('$lib/apis/assistant-library', () => ({ undoAssistantRun: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const ev = (seq: number, partial: Record<string, unknown> = {}) => ({
	id: String(seq),
	seq,
	ts: 1790900000 + seq * 4,
	task_id: 't_1',
	key: 'T1',
	member: 'dev-a',
	kind: 'code',
	run_id: 1,
	type: 'status',
	...partial
});

const SAMPLE_TASKS = [
	{
		id: 't_1',
		key: 'T1',
		seq: 1,
		title: '设计接口',
		member: 'dev-a',
		executor: 'officlaude',
		status: 'done',
		sub_status: 'done',
		parents: [],
		children: ['t_2'],
		created_at: 1790900000,
		started_at: 1790900001,
		completed_at: 1790900025,
		attempts: 1,
		current_run: null,
		result: 'done',
		block_reason: '',
		consecutive_failures: 0
	},
	{
		id: 't_2',
		key: 'T2',
		seq: 2,
		title: '实现测试',
		member: 'dev-b',
		executor: 'codex',
		status: 'running',
		sub_status: 'waiting_user',
		parents: ['t_1'],
		children: [],
		created_at: 1790900000,
		started_at: 1790900026,
		completed_at: null,
		attempts: 1,
		current_run: null,
		result: '',
		block_reason: '',
		consecutive_failures: 0
	}
];

const SAMPLE_EVENTS = [
	ev(1, { type: 'attempt', text: '开始第 1 次执行', status: 'running', sub_status: 'running' }),
	ev(2, { type: 'tool', text: 'cat api.md', data: { name: 'read_file' } }),
	ev(3, { type: 'tool', text: 'edit src/routes.ts', data: { name: 'edit_file' } }),
	ev(4, {
		type: 'handoff',
		text: '完成 api.md，请接手',
		data: { to: [{ task_id: 't_2', key: 'T2', member: 'dev-b' }] }
	}),
	ev(5, {
		type: 'runner',
		task_id: 't_2',
		key: 'T2',
		member: 'dev-b',
		data: { runner: 'codex', phase: 'question' },
		text: '需要兼容旧版字段吗？'
	}),
	ev(6, {
		type: 'status',
		task_id: 't_2',
		key: 'T2',
		member: 'dev-b',
		status: 'failed',
		sub_status: 'failed',
		text: '测试失败'
	})
];

let app: SvelteComponent;
/** The mount point: its queries return elements (a missing one fails the test where it is used). */
type Root = {
	querySelector(selectors: string): HTMLElement;
	querySelectorAll(selectors: string): NodeListOf<HTMLElement>;
} & HTMLElement;
let target: Root;
const inside = (root: Element, sel: string) => root.querySelector(sel) as HTMLElement;
const q = (sel: string) => target.querySelector(sel) as HTMLElement;
const EVENTS = SAMPLE_EVENTS as unknown as TeamEvent[];
const TASKS = SAMPLE_TASKS as unknown as LiveTask[];

const mount = async (Component: ComponentType, props: Record<string, unknown>) => {
	target = document.createElement('div') as unknown as Root;
	document.body.appendChild(target);
	app = new Component({
		target,
		props,
		context: new Map([['i18n', readable({ t: (s: string) => s })]])
	});
	await sleep(10);
	return app;
};

beforeEach(() => {
	localStorage.token = 'tok';
	for (const fn of Object.values(api)) {
		if (vi.isMockFunction(fn)) fn.mockReset();
	}
	api.getTeamTask.mockResolvedValue({
		task_id: 't_1',
		key: 'T1',
		member: 'dev-a',
		executor: 'officlaude',
		title: '设计接口',
		body: '',
		status: 'done',
		result: 'ok',
		attempts: [],
		comments: [],
		log: null
	});
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
});

describe('NarrativeFeed', () => {
	it('collapses tool steps, toggles expansion, and supports inline reply & retry', async () => {
		api.sendTeamMessage.mockResolvedValue({ comment_id: 9, delivery: 'queued' });
		api.retryTeamTask.mockResolvedValue({ ok: true });
		const { buildStages, groupNarrative } = await import('./narrative');
		const { default: NarrativeFeed } = await import('./NarrativeFeed.svelte');
		const items = groupNarrative(EVENTS, TASKS);
		await mount(NarrativeFeed, {
			teamId: 'team-1',
			items,
			stages: buildStages(TASKS, new Map()),
			members: [
				{ name: 'dev-a', role: '后端' },
				{ name: 'dev-b', role: '测试' }
			]
		});

		const rows = Array.from(target.querySelectorAll('li[data-narrative-kind]')) as HTMLElement[];
		expect(rows.map((r) => r.getAttribute('data-narrative-kind'))).toEqual([
			'status',
			'tool_group',
			'handoff',
			'approval',
			'fail'
		]);
		expect(
			Array.from(target.querySelectorAll('[data-narrative-stage]'), (el: Element) =>
				el.getAttribute('data-narrative-stage')
			)
		).toEqual(['layer-0', 'layer-1']);
		expect(rows[2].textContent).toContain('dev-b');
		expect(rows[2].textContent).toContain('T2');
		expect(rows[3].classList.contains('is-actionable')).toBe(true);

		// Tool group collapsed by default, expands on click
		const tgId = rows[1].getAttribute('data-narrative-id');
		expect(target.querySelector(`[data-tool-group-steps="${tgId}"]`)).toBeFalsy();
		q(`[data-tool-group-toggle="${tgId}"]`).click();
		await sleep(5);
		const expandedSteps = target.querySelector(`[data-tool-group-steps="${tgId}"]`);
		expect(expandedSteps).toBeTruthy();
		expect(expandedSteps.textContent).toContain('cat api.md');
		expect(expandedSteps.textContent).toContain('edit src/routes.ts');
		expect(expandedSteps.textContent).toContain('02');

		// Inline approval reply
		const replyForm = q('[data-inline-reply]');
		const input = replyForm.querySelector('input') as HTMLInputElement;
		input.value = '需要兼容';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await sleep(5);
		replyForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await sleep(15);
		expect(api.sendTeamMessage).toHaveBeenCalledWith('tok', 'team-1', 't_2', '需要兼容');

		// Inline retry on fail card
		const retryBtn = q('[data-inline-retry] button');
		retryBtn.click();
		await sleep(15);
		expect(api.retryTeamTask).toHaveBeenCalledWith('tok', 'team-1', 't_2');

		// Once live states mark t_2 as done, stale approval/fail controls disappear
		app.$set({ states: new Map([['t_2', { status: 'done', sub_status: 'done' }]]) });
		await sleep(10);
		expect(target.querySelector('[data-inline-reply]')).toBeFalsy();
		expect(target.querySelector('[data-inline-retry]')).toBeFalsy();
		expect(rows[3].classList.contains('is-actionable')).toBe(false);
	});
});

describe('NarrativeFeed sections & pin', () => {
	it('keeps lead chatter in the open stage and expanding a pinned tool group keeps the pin', async () => {
		const { buildStages, groupNarrative } = await import('./narrative');
		const { default: NarrativeFeed } = await import('./NarrativeFeed.svelte');
		const events = [
			...SAMPLE_EVENTS.slice(0, 5),
			ev(7, { type: 'message', task_id: null, key: null, member: null, who: 'lead', text: '我在跟进' }),
			SAMPLE_EVENTS[5]
		];
		const items = groupNarrative(events as unknown as TeamEvent[], TASKS);
		const toolItem = items.find((item) => item.kind === 'tool_group')!;
		await mount(NarrativeFeed, {
			teamId: 'team-1',
			items,
			stages: buildStages(TASKS, new Map()),
			members: [
				{ name: 'dev-a', role: '后端' },
				{ name: 'dev-b', role: '测试' }
			],
			focusId: toolItem.id,
			focusSource: 'feed',
			focusPin: true
		});
		expect(
			Array.from(target.querySelectorAll('[data-narrative-stage]'), (el: Element) =>
				el.getAttribute('data-narrative-stage')
			)
		).toEqual(['layer-0', 'layer-1']);

		const focused: unknown[] = [];
		app.$on('focus', (e: CustomEvent) => focused.push(e.detail));
		q(`[data-tool-group-toggle="${toolItem.id}"]`).click();
		await sleep(5);
		expect(target.querySelector(`[data-tool-group-steps="${toolItem.id}"]`)).toBeTruthy();
		expect(focused).toEqual([]);

		// Folding a stage hides its rows behind a one-line summary.
		q('[data-stage-toggle="layer-0"]').click();
		await sleep(5);
		expect(target.querySelector(`[data-narrative-id="${toolItem.id}"]`)).toBeFalsy();
		const summary = target.querySelector('[data-narrative-stage="layer-0"] [data-stage-summary]');
		expect(summary.textContent).toContain('交接 1');
		expect(summary.textContent).toContain('2 步');
		// A pin from the track opens the section it lands in; folding it again sticks.
		const list = target.querySelector('[data-narrative-feed] ol');
		const scrolled: unknown[] = [];
		list.scrollTo = (options: unknown) => scrolled.push(options);
		app.$set({ focusSource: 'track' });
		await sleep(10);
		expect(target.querySelector(`[data-narrative-id="${toolItem.id}"]`)).toBeTruthy();
		expect(scrolled).toHaveLength(1);
		q('[data-stage-toggle="layer-0"]').click();
		await sleep(10);
		expect(target.querySelector(`[data-narrative-id="${toolItem.id}"]`)).toBeFalsy();
		q('[data-stage-toggle="layer-0"]').click();
		await sleep(5);
		// 折叠阶段 folds everything but the newest record's stage.
		q('[data-stages-toggle]').click();
		await sleep(5);
		const folded = (id: string) =>
			target.querySelector(`[data-narrative-stage="${id}"]`).classList.contains('is-folded');
		expect([folded('layer-0'), folded('layer-1')]).toEqual([true, false]);
		q('[data-stages-toggle]').click();
		await sleep(5);
		expect([folded('layer-0'), folded('layer-1')]).toEqual([false, false]);
	});
});

const teamFixture = () => ({
	team: {
		id: 'team-1',
		chat_id: null,
		title: '协作台升级',
		goal: '升级协作台',
		status: 'running',
		phase: 'running',
		plan: {
			title: '协作台升级',
			members: [
				{ name: 'dev-a', role: '后端', executor: 'officlaude' },
				{ name: 'dev-b', role: '测试', executor: 'codex' }
			],
			tasks: []
		},
		error: null,
		board: 'b1',
		created_at: 1790900000,
		updated_at: 1790900000,
		approved_at: 1790900001,
		finished_at: null,
		member_count: 2,
		task_count: 2,
		executors: ['officlaude', 'codex']
	},
	live: {
		team: {
			team_id: 'team-1',
			board: 'b1',
			title: '协作台升级',
			goal: '升级协作台',
			summary: '',
			chat_id: '',
			workspace: '/tmp/ws',
			state: 'running',
			archived: false,
			phase: 'running',
			created_at: 1790900000,
			approved_at: 1790900001,
			completed_at: null,
			stopped_at: null,
			max_parallel: 2,
			lead: { name: 'team-lead', role: '负责人', status: 'coordinating' }
		},
		members: [
			{ name: 'dev-a', role: '后端', executor: 'officlaude', status: 'done', task_ids: ['t_1'], current_task: null },
			{ name: 'dev-b', role: '测试', executor: 'codex', status: 'waiting_user', task_ids: ['t_2'], current_task: 't_2' }
		],
		tasks: SAMPLE_TASKS,
		counts: { done: 1, running: 1, total: 2 },
		latest_seq: 6,
		generated_at: 1790900030
	},
	live_error: null,
	stage: null
});

const EVENTS_PAGE = { events: SAMPLE_EVENTS, next_after: 6, has_more: false, latest_seq: 6, reconcile: [] };
const kinds = () =>
	Array.from(target.querySelectorAll('[data-narrative-feed] li[data-narrative-kind]'), (li: Element) => li.getAttribute('data-narrative-id'));

describe('TeamWorkbench (mission track + log)', () => {
	it('a fresh visit shows unconfirmed members and retries only their stop', async () => {
		const data = teamFixture();
		const pending = [{ task_id: 't_2', runner: 'codex', runner_run_id: 'run-42' }];
		api.getTeam.mockResolvedValue({ ...data, live: { ...data.live,
			team: { ...data.live.team, state: 'stopped', phase: 'attention', stop_confirmed: false, unconfirmed_tasks: pending }
		} });
		api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
		const { default: Workbench } = await import('./TeamWorkbench.svelte');
		await mount(Workbench, { teamId: 'team-1' });
		await vi.waitFor(() => expect(target.querySelector('[data-stop-unconfirmed]')?.textContent).toContain('run-42'));
		api.controlTeam.mockResolvedValue({ state: 'stopped', stop_confirmed: true });
		api.getTeam.mockResolvedValue({ ...data, live: { ...data.live,
			team: { ...data.live.team, state: 'stopped', phase: 'stopped', stop_confirmed: true, unconfirmed_tasks: [] }
		} });
		q('[data-stop-unconfirmed] button').click();
		await vi.waitFor(() => expect(target.querySelector('[data-stop-unconfirmed]')).toBeFalsy());
		expect(api.controlTeam).toHaveBeenCalledWith('tok', 'team-1', 'stop');
		// every member confirmed: what is kept, and one press to go on
		await vi.waitFor(() => expect(q('[data-team-stopped]')).toBeTruthy());
		expect(q('[data-team-stopped]').textContent).toMatch(/做完的 \d+ 个任务保留，还有 \d+ 个没做完/);
		expect(target.querySelector('[data-team-stopped] a')?.getAttribute('href')).toBe('/teams?again=team-1');
		api.controlTeam.mockResolvedValue({ state: 'running', changed: true, continued: ['T2'], waiting: ['T3'] });
		api.getTeam.mockResolvedValue(data);
		q('[data-team-continue]').click();
		await vi.waitFor(() => expect(target.querySelector('[data-team-stopped]')).toBeFalsy());
		expect(api.controlTeam).toHaveBeenLastCalledWith('tok', 'team-1', 'continue');
	});

	it('opens on the track beside the log: a pod picked filters the log, its details open in a drawer', async () => {
		api.getTeam.mockResolvedValue(teamFixture());
		api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
		const { default: TeamWorkbench } = await import('./TeamWorkbench.svelte');
		await mount(TeamWorkbench, { teamId: 'team-1' });
		await sleep(40);

		expect(target.querySelector('[data-workbench-orbit]').hasAttribute('data-split')).toBe(true);
		expect(target.querySelector('[data-mission-track]')).toBeTruthy();
		expect(target.querySelector('[data-narrative-feed]')).toBeTruthy();
		// the swimlane, the dependency board and the old filter bar are gone
		expect(target.querySelector('[data-swimlane-tree], [data-team-board], [data-workbench-filter]')).toBeFalsy();
		expect(Array.from(target.querySelectorAll('[data-view-tab]'), (b: Element) => b.getAttribute('data-view-tab'))).toEqual([
			'track',
			'conclusion'
		]);
		expect(target.querySelector('[data-replay-wave] .wave-played').getAttribute('d')).toMatch(/^M0 10L0 /);

		// T1 done, T2 waits for your answer: the question and the way to it on its pod
		expect(target.querySelector('[data-track-pod="t_1"]').getAttribute('data-tone')).toBe('done');
		const t2 = target.querySelector('[data-track-pod="t_2"]');
		expect(t2.getAttribute('data-tone')).toBe('user');
		expect(inside(t2, '[data-track-need="reply"]').textContent).toContain('需要兼容旧版字段吗？');
		expect(inside(t2, '[data-track-run]').textContent).toContain('codex');

		// pointing at T2 lights what it waits on
		t2.dispatchEvent(new Event('pointerenter'));
		await sleep(5);
		expect(target.querySelector('[data-track-pod="t_1"]').getAttribute('data-related')).toBe('up');
		t2.dispatchEvent(new Event('pointerleave'));
		await sleep(5);
		expect(target.querySelector('[data-track-pod="t_1"]').hasAttribute('data-related')).toBe(false);

		// picking T2 shows only its records (the handoff to it included); again shows everything
		const all = kinds();
		const pick = target.querySelector('[data-track-pick="t_2"]');
		pick.click();
		await sleep(10);
		expect(pick.getAttribute('aria-pressed')).toBe('true');
		expect(kinds()).not.toContain('ev-1');
		expect(kinds()).toContain('ev-4');
		expect(kinds()).toContain('ev-5');
		expect(target.querySelector('[data-clear-filters]').textContent).toContain('T2');
		pick.click();
		await sleep(10);
		expect(kinds()).toEqual(all);

		// the lead's node filters to its coordination
		const leadBtn = target.querySelector('[data-track-lead-filter]');
		leadBtn.click();
		await sleep(10);
		expect(leadBtn.getAttribute('aria-pressed')).toBe('true');
		expect(target.querySelector('[data-clear-filters]').textContent).toContain('team-lead');
		target.querySelector('[data-clear-filters]').click();
		await sleep(10);
		expect(leadBtn.getAttribute('aria-pressed')).toBe('false');

		// 详情 opens the drawer; the track and the log stay
		target.querySelector('[data-track-inspect="t_1"]').click();
		await sleep(20);
		expect(target.querySelector('[data-inspector-drawer]')).toBeTruthy();
		expect(target.querySelector('[data-mission-track]')).toBeTruthy();
		expect(target.querySelector('[data-narrative-feed]')).toBeTruthy();
		// ambient motion where it is allowed: the pod that needs you has its edge glint
		expect(target.querySelector('[data-mission-track]').hasAttribute('data-motion')).toBe(true);
		expect(target.querySelector('[data-track-pod="t_2"] [data-track-motion]')).toBeTruthy();
	});

	it('a narrow deck takes turns — 进度 / 记录 / 结论, with words — and 去回复 lands on the question', async () => {
		const stores = await import('$lib/stores');
		stores.mobile.set(true);
		try {
			api.getTeam.mockResolvedValue(teamFixture());
			api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
			const { default: TeamWorkbench } = await import('./TeamWorkbench.svelte');
			await mount(TeamWorkbench, { teamId: 'team-1' });
			await sleep(40);
			const tabs = Array.from(target.querySelectorAll('[data-view-tab]')) as HTMLElement[];
			expect(tabs.map((b) => (b.textContent ?? '').trim())).toEqual(['进度', '记录', '结论']);
			expect(target.querySelector('[data-mission-track]')).toBeTruthy();
			expect(target.querySelector('[data-narrative-feed]')).toBeFalsy();
			// no ambient motion on a phone
			expect(target.querySelector('[data-mission-track]').hasAttribute('data-motion')).toBe(false);
			expect(target.querySelectorAll('[data-track-motion]').length).toBe(0);

			target.querySelector('[data-track-need="reply"] button').click();
			await sleep(30);
			expect(target.querySelector('[data-view-tab="log"]').getAttribute('aria-selected')).toBe('true');
			expect(target.querySelector('[data-mission-track]')).toBeFalsy();
			expect(target.querySelector('[data-clear-filters]').textContent).toContain('T2');
			expect(target.querySelector('[data-inline-reply]')).toBeTruthy();

			target.querySelector('[data-view-tab="track"]').click();
			await sleep(10);
			expect(target.querySelector('[data-track-pod="t_2"]').hasAttribute('data-selected')).toBe(true);
		} finally {
			stores.mobile.set(false);
		}
	});

	it('a narrow head drops whole read-outs, lowest priority first — never one cut in half', async () => {
		const at = Date.now() / 1000;
		const fixture = teamFixture() as unknown as { live: { team: Record<string, unknown> }; stage: unknown };
		fixture.stage = { key: 'running', label: '成员执行中', now: 'dev-b 在写测试', at, started_at: at - 2260, eta: { seconds: 900, high: 1500 } };
		fixture.live.team.strategy = { preset_label: '深度多模型', review: { text: '原作者修 · 复审 1 轮', fix_by: 'author', rounds: 1 } };
		api.getTeam.mockResolvedValue(fixture);
		api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
		const { default: TeamWorkbench } = await import('./TeamWorkbench.svelte');
		const { fitReadouts } = await import('./deck/fit');
		await mount(TeamWorkbench, { teamId: 'team-1' });
		await sleep(40);
		const row = q('[data-mission-readouts]');
		// a read-out, or the wrapper around one (目录 only shows from a tablet up)
		const nameOf = (c: Element) => c.getAttribute('data-readout') ?? c.querySelector('[data-readout]')?.getAttribute('data-readout') ?? '';
		expect(Array.from(row.children, nameOf)).toEqual(['tasks', 'spent', 'eta', 'strategy', 'workspace']);
		// lay the row out as a phone would: these widths, 14px between, nothing wraps
		const width: Record<string, number> = { tasks: 58, spent: 98, eta: 124, strategy: 108, workspace: 80 };
		const shown = () => Array.from(row.children).filter((c) => !c.hasAttribute('data-fit-hidden'));
		Object.defineProperty(row, 'scrollWidth', {
			configurable: true,
			get: () => shown().reduce((sum, c) => sum + (width[nameOf(c)] ?? 0) + 14, -14)
		});
		const fitAt = (px: number) => {
			Object.defineProperty(row, 'clientWidth', { configurable: true, value: px });
			fitReadouts(row);
			return shown().map(nameOf);
		};
		expect(fitAt(220)).toEqual(['tasks', 'spent']); // a 390 phone beside three icons
		expect(fitAt(160)).toEqual(['tasks']); // a 373 outer screen beside four
		expect(fitAt(330)).toEqual(['tasks', 'spent', 'eta']);
		expect(fitAt(450)).toEqual(['tasks', 'spent', 'eta', 'strategy']);
		expect(fitAt(600)).toEqual(['tasks', 'spent', 'eta', 'strategy', 'workspace']);
		// the first read-out always stays
		expect(fitAt(20)).toEqual(['tasks']);
	});

	it('keeps the track still on touch-only screens such as a foldable inner screen', async () => {
		api.getTeam.mockResolvedValue(teamFixture());
		api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
		const win = window as unknown as { matchMedia: (query: string) => unknown };
		const original = win.matchMedia;
		const queries: string[] = [];
		win.matchMedia = (query: string) => {
			queries.push(query);
			return {
				matches: query.includes('pointer: coarse'),
				addEventListener: () => {},
				removeEventListener: () => {}
			};
		};
		try {
			const { default: TeamWorkbench } = await import('./TeamWorkbench.svelte');
			await mount(TeamWorkbench, { teamId: 'team-1' });
			await sleep(40);
			expect(queries.some((q) => q.includes('(hover: none) and (pointer: coarse)'))).toBe(true);
			expect(target.querySelectorAll('[data-track-pod]').length).toBe(2);
			expect(target.querySelector('[data-mission-track]').hasAttribute('data-motion')).toBe(false);
			expect(target.querySelectorAll('[data-track-motion]').length).toBe(0);
		} finally {
			win.matchMedia = original;
		}
	});

	it('opens the standalone /work result page with measured times and actual reassignments', async () => {
		const fixture = teamFixture();
		api.getTeam.mockResolvedValue({
			...fixture, team: { ...fixture.team, workflow: 'work', finished_at: 1790901000 },
			live: { ...fixture.live,
				team: { ...fixture.live.team, workflow: 'work', phase: 'completed', completed_at: 1790900151 },
				tasks: SAMPLE_TASKS.map((t, i) => ({ ...t, status: 'done', sub_status: 'done',
					started_at: 1790900001, completed_at: i ? 1790900145 : 1790900095,
					attempts: i + 1, trail: i ? [{ from: 'hermes', to: 'codex', phase: 'user' }] : [] })) }
		});
		api.getTeamConclusion.mockResolvedValue({ status: 'none', tasks: [], files: [], markdown: '' });
		const { default: Page } = await import('./ConclusionPage.svelte');
		await mount(Page, { teamId: 'team-1' });
		await vi.waitFor(() => expect(q('[data-work-recap]')?.textContent).toContain('2m 30s'));
		const card = q('[data-work-recap]');
		expect(card.textContent).toContain('T2 · 实现测试');
		expect(card.textContent).toContain('2m 24s');
		expect(card.querySelector('details li')?.textContent).toContain('重跑 1 次');
		expect(card.querySelector('details li')?.textContent).toContain('Hermes → codex');
		expect(q('[data-readout="took"]')).toBeFalsy();
		expect(api.getTeam).toHaveBeenCalledWith('tok', 'team-1');
	});

	it('opens the same /work recap from the workbench conclusion tab', async () => {
		const f = teamFixture();
		api.getTeam.mockResolvedValue({
			...f, team: { ...f.team, workflow: 'work', finished_at: 1790900601 },
			live: { ...f.live,
				team: { ...f.live.team, workflow: 'work', phase: 'completed', completed_at: 1790900101 },
				tasks: SAMPLE_TASKS.map((t) => ({ ...t, status: 'done', sub_status: 'done',
					completed_at: t.completed_at ?? 1790900100, attempts: 2, trail: [] })) }
		});
		api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
		api.getTeamConclusion.mockResolvedValue({ status: 'none', tasks: [], files: [], markdown: '' });
		const { default: Workbench } = await import('./TeamWorkbench.svelte');
		await mount(Workbench, { teamId: 'team-1' });
		await vi.waitFor(() => expect(q('[data-hud="time"]')?.textContent).toContain('1m 40s'));
		q('[data-view-tab="conclusion"]').click();
		await vi.waitFor(() => expect(q('[data-work-recap]')?.textContent).toContain('T2 · 实现测试'));
		expect(q('[data-work-recap]')?.textContent).toContain('1m 14s');
	});

	it('a finished team shows how it ended at a glance', async () => {
		const fixture = teamFixture() as unknown as {
			team: Record<string, unknown>;
			live: { team: Record<string, unknown>; tasks: unknown[] };
		};
		fixture.team.finished_at = 1790900601;
		fixture.live.team.phase = 'completed';
		fixture.live.tasks = SAMPLE_TASKS.map((task) => ({ ...task, status: 'done', sub_status: 'done', completed_at: task.completed_at ?? 1790900600 }));
		fixture.live.team.conclusion = {
			status: 'ready',
			model: 'gpt-chat',
			acceptance: {
				status: 'ready',
				verdict: 'partial',
				summary: '还差上线',
				gaps: [{ title: '未上线', detail: '需要部署后核实' }]
			},
			vault_archive: { status: 'saved', action: 'update', path: '项目/协作台.md' }
		};
		api.getTeam.mockResolvedValue(fixture);
		api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
		const { default: TeamWorkbench } = await import('./TeamWorkbench.svelte');
		await mount(TeamWorkbench, { teamId: 'team-1' });
		await sleep(40);

		const hud = target.querySelector('[data-completed-banner] [data-done-hud]');
		expect(inside(hud, '[data-hud="tasks"]').textContent).toContain('2/2');
		expect(inside(hud, '[data-hud="time"]').textContent).toContain('用时');
		const verdict = inside(hud, '[data-hud="acceptance"]');
		expect(verdict.getAttribute('data-tone')).toBe('warn');
		expect(verdict.textContent).toContain('部分达成');
		expect(verdict.textContent).toContain('1 处缺口');
		expect(inside(hud, '[data-hud="archive"]').textContent).toContain('已写入');
		// the check against the goal is one line until opened; then its gaps and the way to fill them
		const accept = target.querySelector('[data-acceptance="partial"]');
		expect(accept.textContent).toContain('还差上线');
		expect(accept.textContent).not.toContain('未上线');
		target.querySelector('[data-acceptance-toggle]').click();
		await sleep(10);
		expect(target.querySelector('[data-acceptance="partial"]').textContent).toContain('未上线');
		expect(target.querySelector('[data-fill-gaps]')).toBeTruthy();
		expect(target.querySelector('[data-vault-archive="saved"]').textContent).toContain('项目/协作台.md');

		// the track ends: the stations after the tasks, then the closing ring
		expect(target.querySelector('[data-track-station="accept"]').textContent).toContain('部分达成 · 1 处缺口');
		expect(target.querySelector('[data-track-station="archive"]').textContent).toContain('协作台');
		expect(target.querySelector('[data-track-end="done"]')).toBeTruthy();
		// a finished team's 对负责人说 is one line until asked for
		const open = target.querySelector('[data-lead-desk-open]');
		expect(open.textContent).toContain('对负责人说');
		open.click();
		await sleep(10);
		expect(target.querySelector('[data-lead-desk-open]')).toBeFalsy();
	});

	it('a release held by the acceptance says so on the head and asks what to do about it', async () => {
		const fixture = teamFixture() as unknown as { stage: unknown; live: { team: Record<string, unknown>; tasks: unknown[] } };
		fixture.stage = { key: 'done', label: '发布被扣下，等你决定', release: { state: 'held', label: '发布被扣下，等你决定', reason: '验收未通过',
			gaps: [{ title: '导出成 PDF', result: 'fail', detail: '只有图片导出' }], gaps_total: 1 } };
		fixture.live.team.phase = 'completed';
		fixture.live.team.deploy = { status: 'skipped', by: 'auto', hold: 'acceptance', steps: [], error: '验收未通过' };
		fixture.live.tasks = SAMPLE_TASKS.map((task) => ({ ...task, status: 'done', sub_status: 'done', completed_at: 1790900600 }));
		fixture.live.team.conclusion = {
			status: 'ready',
			acceptance: {
				status: 'ready',
				verdict: 'partial',
				items: [
					{ title: '导出按钮', result: 'pass', evidence: [{ kind: 'test', text: '12 passed' }] },
					{ title: '导出成 PDF', result: 'fail', grade: 'missing', detail: '只有图片导出' }
				],
				gaps: [{ title: '导出成 PDF', detail: '只有图片导出', grade: 'missing' }]
			}
		};
		api.getTeam.mockResolvedValue(fixture);
		api.getTeamEvents.mockResolvedValue(EVENTS_PAGE);
		const { default: TeamWorkbench } = await import('./TeamWorkbench.svelte');
		await mount(TeamWorkbench, { teamId: 'team-1' });
		await sleep(40);
		expect(inside(target, '[data-hud="acceptance"]').textContent).toContain('1/2 项通过');
		const decision = inside(target, '[data-workbench-release] [data-release-decision="held"]');
		expect(decision.textContent).toContain('导出成 PDF');
		expect(target.querySelector('[data-release-fill]')).toBeTruthy();
		expect(target.querySelector('[data-release-ship]')).toBeTruthy();
		expect([...target.querySelectorAll('[data-status="waiting_user"]')].some((e) => e.textContent?.includes('发布被扣下，等你决定'))).toBe(true);
		// what did not pass is said once; the whole list is one click away
		expect(target.querySelector('[data-acceptance-report]')).toBeFalsy();
		target.querySelector('[data-acceptance-toggle]').click();
		await sleep(10);
		expect(target.querySelectorAll('[data-acceptance-report] [data-result]').length).toBe(2);
		expect(target.querySelector('[data-fill-gaps]')).toBeFalsy();
	});
});
