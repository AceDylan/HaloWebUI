// 协作台: the log and the replay bar, mounted in a DOM. The log shows a note's delivery as it stood
// at the replay cursor; the replay bar only moves a cursor (seek events), it never calls an API.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamEvent } from '$lib/apis/teams';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getTeamTask: vi.fn(),
	sendTeamMessage: vi.fn(),
	retryTeamTask: vi.fn(),
	controlTeam: vi.fn(),
	teamFilePath: (teamId: string, path: string) => `/api/v1/teams/${teamId}/files/${path}`,
	teamFileUrl: (teamId: string, path: string) => `/api/v1/teams/${teamId}/files/${path}`
}));
vi.mock('$lib/apis/teams', () => api);
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ev = (seq: number, partial: Record<string, unknown>) => ({
	id: String(seq),
	seq,
	ts: 1790900000 + seq,
	task_id: 't_1',
	key: 'T1',
	member: 'backend-dev',
	kind: 'x',
	run_id: null,
	type: 'status',
	...partial
});

const EVENTS = [
	ev(1, { type: 'attempt', text: '开始第 1 次执行', status: 'running', sub_status: 'running' }),
	ev(2, { type: 'tool', text: 'npm test', data: { name: 'terminal' } }),
	ev(3, {
		type: 'message',
		who: 'user',
		author: 'Ace',
		text: '接口用 REST',
		data: { comment_id: 1, delivered_seq: 5, delivered_via: 'steer' }
	}),
	ev(4, { type: 'tool', text: 'cat api.md', data: { name: 'read_file' } }),
	ev(5, { type: 'delivery', text: '补充说明已送达运行中的成员' }),
	ev(6, {
		type: 'handoff',
		text: '接口写好了，见 api.md',
		data: { to: [{ task_id: 't_3', key: 'T3', member: 'reviewer' }] }
	})
];

let app: any;
let target: any;

const mount = async (Component: any, props: Record<string, unknown>) => {
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new Component({ target, props });
	await sleep(5);
	return app;
};

beforeEach(() => {
	(globalThis as any).localStorage.token = 'tok';
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
});


describe('NarrativeFeed (log)', () => {
	it('shows the delivery a note had at the replay cursor, and the newest first on request', async () => {
		const { groupNarrative } = await import('./narrative');
		const { default: NarrativeFeed } = await import('./NarrativeFeed.svelte');
		await mount(NarrativeFeed, { teamId: 'team-1', items: groupNarrative(EVENTS.slice(0, 4) as unknown as TeamEvent[], [], { cursorSeq: 4 }) });
		const note = () => target.querySelector('[data-narrative-kind="message"]') as HTMLElement;
		expect(note().textContent).toContain('Ace → backend-dev');
		expect(note().textContent).toContain('排队中，尚未送达');

		app.$set({ items: groupNarrative(EVENTS as unknown as TeamEvent[], [], { cursorSeq: null }) });
		await sleep(5);
		expect(note().textContent).toContain('已送达（运行中注入）');
		// the delivery event itself is not a row of its own: the note carries it
		const kinds = () => Array.from(target.querySelectorAll('li[data-narrative-kind]'), (li: Element) => li.getAttribute('data-narrative-kind'));
		expect(kinds()).toEqual(['status', 'tool_group', 'message', 'tool_group', 'handoff']);
		(target.querySelector('[data-order-toggle]') as HTMLElement).click();
		await sleep(5);
		expect(kinds()[0]).toBe('handoff');
		expect((target.querySelector('[data-narrative-kind="handoff"]') as HTMLElement).textContent).toContain('reviewer');
		// a lifecycle ping is a tick line (time, who, what), not a card
		const tick = target.querySelector('[data-narrative-kind="status"]') as HTMLElement;
		expect(tick.classList.contains('lg-tick')).toBe(true);
		expect(tick.textContent).toContain('开始第 1 次执行');
	});

	it('filters to tool step groups, one line each until opened', async () => {
		const { groupNarrative } = await import('./narrative');
		const { default: NarrativeFeed } = await import('./NarrativeFeed.svelte');
		await mount(NarrativeFeed, { teamId: 'team-1', items: groupNarrative(EVENTS as unknown as TeamEvent[], []) });
		(target.querySelector('[data-log-category="tool"]') as HTMLElement).click();
		await sleep(5);
		const rows = Array.from(target.querySelectorAll('li[data-narrative-kind]')) as HTMLElement[];
		expect(rows.map((li) => li.getAttribute('data-narrative-kind'))).toEqual(['tool_group', 'tool_group']);
		expect(rows[0].querySelector('[data-tool-group-steps]')).toBeFalsy();
		expect((target.querySelector('[data-clear-filters]') as HTMLElement).textContent).toContain('步骤组');
	});
});

describe('ReplayBar', () => {
	it('starts a replay from the first event, plays forward, and goes back to live — only seek events', async () => {
		const { default: ReplayBar } = await import('./ReplayBar.svelte');
		const quick = EVENTS.map((e) => ({ ...e, ts: 1790900000 }));
		await mount(ReplayBar, { events: quick, index: null });
		const seeks: (number | null)[] = [];
		app.$on('seek', (e: CustomEvent) => {
			seeks.push(e.detail);
			app.$set({ index: e.detail });
		});
		expect(target.textContent).toContain('实时');
		const replayButton = Array.from(target.querySelectorAll('button')).find((b: any) =>
			b.textContent.includes('回放')
		) as any;
		replayButton.click();
		await sleep(5);
		expect(seeks[0]).toBe(0);
		expect(target.textContent).toContain('回放中');
		const fast = Array.from(target.querySelectorAll('button[role="radio"]')).find(
			(b: any) => b.textContent.trim() === '4×'
		) as any;
		fast.click();
		await sleep(400);
		expect(seeks[seeks.length - 1]).toBeGreaterThan(1);
		expect(seeks).toEqual([...seeks].sort((a, b) => (a as number) - (b as number)));
		const pause = Array.from(target.querySelectorAll('button')).find((b: any) =>
			b.textContent.includes('暂停回放')
		) as any;
		if (pause) pause.click();
		const live = Array.from(target.querySelectorAll('button')).find((b: any) =>
			b.textContent.includes('回到实时')
		) as any;
		live.click();
		await sleep(5);
		expect(seeks[seeks.length - 1]).toBeNull();
		for (const fn of Object.values(api))
			if (vi.isMockFunction(fn)) expect(fn).not.toHaveBeenCalled();
	});
});

describe('Inspector (member)', () => {
	it('sends a note to the task the selected member is on, and is read-only in a replay', async () => {
		api.sendTeamMessage.mockResolvedValue({
			comment_id: 7,
			delivery: 'queued',
			expect: '成员正在执行：会在它当前这批工具调用结束后读到'
		});
		const { default: Inspector } = await import('./Inspector.svelte');
		const tasks = [
			{
				id: 't_1',
				key: 'T1',
				seq: 1,
				title: '写接口',
				member: 'backend-dev',
				executor: 'hermes',
				status: 'done',
				sub_status: 'done',
				parents: [],
				children: [],
				attempts: 1
			},
			{
				id: 't_2',
				key: 'T2',
				seq: 2,
				title: '写测试',
				member: 'backend-dev',
				executor: 'hermes',
				status: 'running',
				sub_status: 'running',
				parents: [],
				children: [],
				attempts: 1
			}
		];
		const states = new Map(
			tasks.map((t) => [t.id, { status: t.status, sub_status: t.sub_status }])
		);
		const members = [
			{ name: 'backend-dev', role: '后端开发', executor: 'hermes', status: 'running' }
		];
		await mount(Inspector, {
			teamId: 'team-1',
			memberName: 'backend-dev',
			tasks,
			states,
			members,
			events: []
		});
		expect(target.querySelectorAll('[data-member-note]').length).toBe(1);
		expect(target.textContent).toContain('正在做的 #T2');
		const textarea = target.querySelector('[data-member-note] textarea') as any;
		textarea.value = '加上错误处理';
		textarea.dispatchEvent(new (globalThis as any).Event('input', { bubbles: true }));
		await sleep(5);
		(target.querySelector('[data-member-note]') as any).dispatchEvent(
			new (globalThis as any).Event('submit', { bubbles: true, cancelable: true })
		);
		await sleep(20);
		expect(api.sendTeamMessage).toHaveBeenCalledWith('tok', 'team-1', 't_2', '加上错误处理');
		app.$set({ replay: true });
		await sleep(5);
		expect(target.querySelectorAll('[data-member-note]').length).toBe(0);
	});
});

describe('Inspector (question)', () => {
	it("offers the options of a Hermes member's question, which is why its task is blocked", async () => {
		api.sendTeamMessage.mockResolvedValue({ comment_id: 8, delivery: 'queued', expect: '' });
		const { default: Inspector } = await import('./Inspector.svelte');
		const asked = '写哪个季节？A. 春天 B. 冬天（推荐）。选好再写。';
		const task = {
			id: 't_1', key: 'T1', seq: 1, title: '写诗', member: 'poet', executor: 'hermes',
			status: 'blocked', sub_status: 'waiting_user', parents: [], children: [], attempts: 1,
			block_reason: asked, current_run: null
		};
		await mount(Inspector, {
			teamId: 'team-1', taskId: 't_1', tasks: [task],
			states: new Map([['t_1', { status: 'blocked', sub_status: 'waiting_user' }]]),
			members: [{ name: 'poet', role: '诗人', executor: 'hermes', status: 'waiting' }],
			events: []
		});
		const card = target.querySelector('[data-team-task-questions]') as HTMLElement;
		expect(card.textContent).toContain('春天');
		expect(card.textContent).toContain('冬天');
		expect(target.textContent!.split(asked).length).toBe(2); // said once, not again as an error
	});
});

describe('PlanReview', () => {
	it('lets each member be run by Hermes or any runner', async () => {
		const { default: PlanReview } = await import('./PlanReview.svelte');
		const team = {
			id: 'team-1',
			status: 'plan_ready',
			plan: {
				title: '小工具',
				members: [{ name: 'backend-dev', role: '后端开发', executor: 'hermes' }],
				tasks: [{ key: 'T1', title: '写接口', member: 'backend-dev', depends_on: [] }],
				layers: [['T1']],
				widest_layer: 1
			}
		};
		await mount(PlanReview, { team });
		const picked: any[] = [];
		app.$on('executor', (e: any) => picked.push(e.detail));
		const select = target.querySelector('select') as any;
		expect(Array.from(select.querySelectorAll('option')).map((o: any) => o.value)).toEqual([
			'officlaude',
			'cchclaude',
			'anyclaude',
			'reclaude',
			'codex',
			'offiagy',
			'agy',
			'hermes'
		]);
		select.value = 'codex';
		select.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true }));
		await sleep(5);
		expect(picked).toEqual([{ name: 'backend-dev', executor: 'codex', source: 'user' }]);
		expect(target.querySelector('[data-plan-effort]')).toBeFalsy();
	});

	it('says how many members the host really runs at once', async () => {
		const { default: PlanReview } = await import('./PlanReview.svelte');
		const members = ['a', 'b', 'c', 'd'].map((name) => ({ name, role: name, executor: 'hermes' }));
		const team = {
			id: 'team-1', status: 'plan_ready',
			plan: {
				title: '四路调研', members, layers: [['T1', 'T2', 'T3', 'T4']], widest_layer: 4,
				tasks: members.map((m, i) => ({ key: `T${i + 1}`, title: m.name, member: m.name, depends_on: [] }))
			}
		};
		await mount(PlanReview, { team });
		expect(target.textContent.replace(/\s+/g, ' ')).toContain('最多 3 可并行 4 个，本机上限 3');
		app.$set({ parallelCap: 2 });
		await sleep(5);
		expect(target.textContent.replace(/\s+/g, ' ')).toContain('最多 2 可并行 4 个，本机上限 2');
	});

	it('on a phone starts with what will be done and whether it ships; members and models open on a tap', async () => {
		const { default: PlanReview } = await import('./PlanReview.svelte');
		const team = {
			id: 'team-1', status: 'plan_ready', auto_deploy: true,
			plan: {
				title: '改首页', project: { path: '/root/halowebui', name: 'HaloWebUI', branch: 'main' },
				members: [{ name: 'dev', role: '开发', executor: 'codex', runner: null, runner_note: '额度用完' }],
				tasks: [
					{ key: 'T1', title: '改首页布局', member: 'dev', depends_on: [], description: '' },
					{ key: 'T2', title: '补测试', member: 'dev', depends_on: ['T1'], description: '' }
				],
				layers: [['T1'], ['T2']], widest_layer: 1
			}
		};
		await mount(PlanReview, { team });
		const glance = target.querySelector('[data-plan-glance]');
		expect((Array.from(glance.querySelectorAll('li')) as HTMLElement[]).map((li) => li.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['1 改首页布局', '2 补测试']);
		expect(glance.textContent).toContain('在 HaloWebUI 里做');
		expect(target.querySelector('[data-plan-glance-ship]').textContent).toContain('完成后自动审查并部署');
		expect(target.querySelector('[data-plan-glance-blocked]').textContent).toContain('1 位成员现在没有可用的执行来源');
		// the rest is folded by the narrow layout alone: a wide screen always has it
		expect(target.querySelector('[data-plan-review]').getAttribute('data-more')).toBe('false');
		expect(target.querySelector('#plan-details [data-plan-member="dev"]')).toBeTruthy();
		const toggle = target.querySelector('[data-plan-more]');
		toggle.click();
		await sleep(5);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(target.querySelector('[data-plan-review]').getAttribute('data-more')).toBe('true');
	});

	it('挑一遍: other models look only when asked, and the lead plans again with what is ticked', async () => {
		const { default: PlanReview } = await import('./PlanReview.svelte');
		const tasks = ['查资料', '写方案', '再评审一次'].map((title, i) => ({ key: `T${i + 1}`, title, member: 'a', depends_on: [] }));
		const plan = { title: '方案', members: [{ name: 'a', role: '调研', executor: 'hermes' }], tasks, layers: [['T1', 'T2', 'T3']], widest_layer: 3 };
		const team = { id: 'team-1', status: 'plan_ready', plan };
		await mount(PlanReview, { team });
		const asked: string[] = [];
		const feedback: string[] = [];
		app.$on('critique', () => asked.push('look'));
		app.$on('replan', (e: CustomEvent<string>) => feedback.push(e.detail));
		target.querySelector('[data-plan-critique-start]').click();
		expect(asked).toEqual(['look']);

		app.$set({ team: { ...team, plan_critique: { status: 'running', reviewers: ['claude-opus', 'gemini-pro'], items: [] } } });
		await sleep(5);
		expect(target.querySelector('[data-plan-critique="running"]').textContent).toContain('claude-opus、gemini-pro 正在对着目标看这份计划');
		expect(target.querySelector('[data-plan-critique-start]')).toBeFalsy();

		const items = [
			{ id: '1', kind: 'extra', task: 'T3', problem: '只有一页，不用再评审', fix: '去掉', by: ['claude-opus', 'gemini-pro'] },
			{ id: '2', kind: 'missing', task: '', problem: '没人算总价', fix: '', by: ['gemini-pro'] }
		];
		app.$set({ team: { ...team, plan_critique: { status: 'done', reviewers: ['claude-opus', 'gemini-pro'], items } } });
		await sleep(5);
		const apply = target.querySelector('[data-plan-critique-apply]');
		expect(apply.hasAttribute('disabled')).toBe(true);
		const boxes = Array.from(target.querySelectorAll('[data-plan-critique-item] input')) as HTMLInputElement[];
		expect(boxes).toHaveLength(2);
		boxes[0].checked = true;
		boxes[0].dispatchEvent(new Event('change', { bubbles: true }));
		await sleep(5);
		expect(apply.textContent).toContain('按勾选的 1 条重做计划');
		apply.click();
		expect(feedback).toEqual(['按下面几条改计划，其他保持不变：\n1. 多余（T3）：只有一页，不用再评审。改法：去掉']);

		// a fixed /work flow, or two tasks: nothing to look at
		app.$set({ team: { ...team, plan: { ...plan, workflow: 'work' } } });
		await sleep(5);
		expect(target.querySelector('[data-plan-critique-start]')).toBeFalsy();
		app.$set({ team: { ...team, plan: { ...plan, tasks: tasks.slice(0, 2), layers: [['T1', 'T2']] } } });
		await sleep(5);
		expect(target.querySelector('[data-plan-critique-start]')).toBeFalsy();
	});

	it('says when the lead read the goal as a quick answer', async () => {
		const { default: PlanReview } = await import('./PlanReview.svelte');
		const team = {
			id: 'team-1',
			status: 'plan_ready',
			plan: {
				title: '核查开播状态',
				effort: 'quick',
				members: [{ name: 'researcher', role: '调研', executor: 'hermes', kind: 'research' }],
				tasks: [{ key: 'T1', title: '核实当前开播状态', member: 'researcher', depends_on: [] }],
				layers: [['T1']],
				widest_layer: 1
			}
		};
		await mount(PlanReview, { team });
		const chip = target.querySelector('[data-plan-effort="quick"]') as any;
		expect(chip?.textContent?.trim()).toBe('快答');
		expect(chip?.getAttribute('title')).toContain('几分钟出结果');
	});

	it('shows auto-promoted /work fast badge and skips release-review copy while waiting for approval', async () => {
		const { default: PlanReview } = await import('./PlanReview.svelte');
		const team = {
			id: 'team-promo',
			status: 'plan_ready',
			plan: {
				title: '工作：修复按钮',
				workflow: 'work',
				work_preset: 'fast',
				promoted_from: 'auto',
				codex_review: false,
				repo_change: true,
				project: { name: 'HaloWebUI', path: '/root/HaloWebUI', branch: 'main' },
				members: [{ name: 'agy-planner', role: 'AGY 规划', executor: 'offiagy', runner: 'offiagy' }],
				tasks: [{ key: 'T1', title: 'AGY 出规划', member: 'agy-planner', depends_on: [] }],
				layers: [['T1']],
				widest_layer: 1
			}
		};
		await mount(PlanReview, { team });
		expect(target.querySelector('[data-plan-workflow="work"]')?.textContent?.trim()).toBe(
			'工作流 · 快速精简 · 自动晋升'
		);
		expect(target.querySelector('[data-plan-auto-deploy-note]')?.textContent?.trim()).toBe(
			'有代码改动时完成后自动发布部署，无改动自动清理'
		);
		expect(target.textContent).toContain('批准并开始');

		// Even when plan enables codex_review=true, repo deploy_profile.codex_review=false takes effect
		await mount(PlanReview, {
			team: {
				...team,
				plan: {
					...team.plan,
					codex_review: true,
					project: { ...team.plan.project, deploy_profile: { codex_review: false } }
				}
			}
		});
		expect(target.querySelector('[data-plan-auto-deploy-note]')?.textContent?.trim()).toBe(
			'有代码改动时完成后自动发布部署，无改动自动清理'
		);
	});

	it("a Hermes member comes with the lead's model, which you can change and put back", async () => {
		const { default: PlanReview } = await import('./PlanReview.svelte');
		const models = [
			{ model: 'gpt-chat', default: true, hint: '综合最强' },
			{ model: 'claude-chat', default: false, hint: '写作和长文' },
			{ model: 'deepseek-chat', default: false, hint: '快而省' }
		];
		const plan = {
			title: '小工具',
			members: [
				{
					name: 'writer',
					role: '写作',
					executor: 'hermes',
					model: 'claude-chat',
					model_source: 'lead',
					model_recommended: 'claude-chat'
				},
				{
					name: 'coder',
					role: '后端',
					executor: 'cchclaude',
					runner: 'cchclaude',
					model: 'gpt-chat',
					model_source: 'default'
				},
				{
					name: 'fixer',
					role: '修复',
					executor: 'hermes',
					model: 'deepseek-chat',
					model_source: 'user',
					model_recommended: 'gpt-chat'
				}
			],
			tasks: [
				{ key: 'T1', title: '写', member: 'writer', depends_on: [] },
				{ key: 'T2', title: '改', member: 'coder', depends_on: [] },
				{ key: 'T3', title: '修', member: 'fixer', depends_on: [] }
			],
			layers: [['T1', 'T2', 'T3']],
			widest_layer: 3
		};
		await mount(PlanReview, { team: { id: 'team-1', status: 'plan_ready', plan }, models });
		const picked: any[] = [];
		app.$on('model', (e: any) => picked.push(e.detail));
		const row = (name: string) =>
			target.querySelector(`[data-plan-member="${name}"] [data-member-model]`) as any;
		// a runner member runs on its own model: no picker
		expect(row('coder')).toBeFalsy();
		const writer = row('writer');
		expect(writer.getAttribute('data-member-model')).toBe('claude-chat');
		expect(writer.textContent).toContain('负责人推荐');
		const select = writer.querySelector('select') as any;
		expect(Array.from(select.querySelectorAll('option')).map((o: any) => o.textContent)).toEqual([
			'gpt-chat · 默认',
			'claude-chat · 推荐',
			'deepseek-chat'
		]);
		select.value = 'deepseek-chat';
		select.dispatchEvent(new (globalThis as any).Event('change', { bubbles: true }));
		await sleep(5);
		expect(picked).toEqual([{ name: 'writer', model: 'deepseek-chat', source: 'user' }]);
		// your own pick says so and can go back to the lead's
		const fixer = row('fixer');
		expect(fixer.textContent).toContain('你手动指定');
		fixer.querySelector('[data-model-reset]').click();
		await sleep(5);
		expect(picked[1]).toEqual({ name: 'fixer', model: '', source: 'auto' });
	});
});

describe('Inspector (runner member)', () => {
	it('tells the user a runner member gets the note after its current run', async () => {
		const { default: Inspector } = await import('./Inspector.svelte');
		const tasks = [
			{
				id: 't_1',
				key: 'T1',
				seq: 1,
				title: '写接口',
				member: 'coder',
				executor: 'codex',
				status: 'running',
				sub_status: 'running',
				parents: [],
				children: [],
				attempts: 1
			}
		];
		const states = new Map(
			tasks.map((t) => [t.id, { status: t.status, sub_status: t.sub_status }])
		);
		const members = [{ name: 'coder', role: '开发', executor: 'codex', status: 'running' }];
		await mount(Inspector, {
			teamId: 'team-1',
			memberName: 'coder',
			tasks,
			states,
			members,
			events: []
		});
		const textarea = target.querySelector('[data-member-note] textarea') as any;
		expect(textarea.getAttribute('placeholder')).toContain('codex 运行中收不到消息');
		expect(target.querySelector('[data-member-profile]').textContent).toContain('codex');
	});
});
