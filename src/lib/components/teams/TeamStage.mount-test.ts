// 协作台 stage rail, mounted in a DOM: every stage says where the team is (计划 → 批准 → 执行 →
// 整理结果 → 验收), what is happening right now, how long it has taken and about how long is left.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getTeam: vi.fn(),
	deployTeamChanges: vi.fn(),
	fillTeamGaps: vi.fn(),
	followUpTeamConclusion: vi.fn(),
	adjustTeam: vi.fn(),
	decideTeamChange: vi.fn(),
	approveTeam: vi.fn(),
	cancelTeam: vi.fn(),
	controlTeam: vi.fn(),
	replanTeam: vi.fn(),
	retryTeamTask: vi.fn(),
	sendTeamMessage: vi.fn(),
	taskDiagnosis: vi.fn(),
	fillGapsSaid: (r: { added?: string[] } | null) => (r?.added?.length ? 'started' : 'thinking'),
	editTeamPlan: vi.fn(),
	getTeamsMeta: vi.fn(),
	PLAN_DOC: '.halo/plan.md',
	teamFileText: vi.fn(),
	getTeamEvents: vi.fn(async () => ({ events: [], next_after: 7, has_more: false, latest_seq: 7, reconcile: [] }))
}));
vi.mock('$lib/apis/teams', () => api);
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowTs = () => Math.floor(Date.now() / 1000);

let app: any;
let target: any;

const mount = async (props: Record<string, unknown>) => {
	const { default: StageRail } = await import('./StageRail.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new StageRail({ target, props });
	await sleep(5);
	return app;
};

const steps = (active: number) =>
	['plan', 'approve', 'run', 'conclude', 'check'].map((key, i) => ({
		key,
		state: i < active ? 'done' : i === active ? 'active' : 'pending'
	}));

const text = (sel: string) => (target.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();

afterEach(() => {
	app?.$destroy();
	app = null;
	target?.remove();
});

describe('StageRail', () => {
	it('planning: the lead’s current step, time spent and about how long is left', async () => {
		const at = nowTs();
		await mount({
			stage: {
				key: 'planning',
				label: '负责人制定计划',
				now: '负责人（gpt-chat）在理解目标、挑选成员、拆分带依赖的任务',
				started_at: at - 12,
				at,
				eta: { seconds: 33, high: 60, basis: '按本机最近 10 次做计划的用时估算' },
				steps: steps(0)
			}
		});
		const rail = target.querySelector('[data-stage]');
		expect(rail.getAttribute('data-stage')).toBe('planning');
		expect(rail.classList.contains('tm-live')).toBe(true);
		expect(target.querySelector('[data-step="plan"]').getAttribute('aria-current')).toBe('step');
		expect(target.querySelector('[data-step="run"]').getAttribute('data-state')).toBe('pending');
		expect(text('[data-stage-now]')).toContain('gpt-chat');
		// time spent and about how long is left: two read-outs now
		expect(text('[data-stage-clock]')).toMatch(/^已用 1\ds$/);
		expect(text('[data-stage-eta]')).toBe('还要约 1 分钟');
		expect(text('[data-cell="eta"]')).toBe('预计 还要约 1 分钟');
		expect(text('[data-stage-basis]')).toContain('本机最近 10 次');
	});

	it('running: each member at work, its time against what such tasks usually take', async () => {
		const at = nowTs();
		await mount({
			stage: {
				key: 'running',
				label: '成员执行中',
				now: '#T1 researcher：搜索 · 看板工具（另有 1 个成员在并行）',
				started_at: at - 200,
				at,
				eta: { seconds: 420, high: 600, basis: '按本机最近 8 次 hermes 调研任务的用时估算' },
				steps: steps(2),
				done: 1,
				total: 4,
				running: [
					{ key: 'T1', member: 'researcher', text: '搜索 · 看板工具', since: at - 150, typical: 500, typical_high: 600 },
					{ key: 'T2', member: 'writer', text: '写文件 · advice.md', since: at - 30, typical: 120 }
				]
			}
		});
		// the tasks done as a real count on the 执行 step and as a read-out
		expect(text('[data-step="run"] [data-step-label]')).toBe('执行');
		expect(target.querySelector('[data-step="run"] [data-step-meter]').getAttribute('data-step-meter')).toBe('1/4');
		expect(text('[data-cell="tasks"]')).toBe('任务 1/4');
		expect(text('[data-stage-eta]')).toBe('还要约 7–10 分钟');
		const lines = target.querySelectorAll('[data-stage-lines] li');
		expect(lines.length).toBe(2);
		expect(lines[0].textContent).toContain('搜索 · 看板工具');
		expect(lines[0].textContent).toContain('通常 8–10 分钟');
		expect(text('[data-stage-basis]')).toContain('含整理结果和验收');
	});

	it('approval: no clock, but how long the plan takes once approved', async () => {
		await mount({
			stage: {
				key: 'approval',
				label: '等你批准',
				now: '计划好了：看一下成员和任务，批准后才开始执行',
				at: nowTs(),
				after_approval: { seconds: 540, high: 760, basis: '按本机最近 8 次 hermes 调研任务的用时估算' },
				steps: steps(1)
			}
		});
		const rail = target.querySelector('[data-stage]');
		expect(rail.classList.contains('tm-live')).toBe(false);
		expect(rail.getAttribute('data-tone')).toBe('waiting');
		expect(text('[data-stage-clock]')).toBe('批准后预计 约 9–13 分钟 出结果');
		expect(text('[data-stage-clock]')).not.toContain('已用');
	});

	it('a member needs you: says who and why, promises no time', async () => {
		await mount({
			stage: {
				key: 'attention',
				label: '需要你处理',
				now: '#T2 writer 停下来问你：要不要附上来源',
				at: nowTs(),
				steps: steps(2),
				done: 1,
				total: 3
			}
		});
		expect(target.querySelector('[data-stage]').getAttribute('data-tone')).toBe('attention');
		expect(text('[data-stage-now]')).toContain('停下来问你');
		expect(target.querySelector('[data-stage-clock]')).toBeFalsy();
	});

	it('a stopped team shows the step it stopped at, not a step at work', async () => {
		await mount({
			stage: { key: 'stopped', label: '已停止', now: '你停下了团队', at: nowTs(), steps: steps(2), done: 2, total: 5 }
		});
		expect(target.querySelector('[data-stage]').getAttribute('data-tone')).toBe('ended');
		expect(target.querySelector('[data-step="run"]').getAttribute('data-state')).toBe('stopped');
		expect(target.querySelector('[data-step="plan"]').getAttribute('data-state')).toBe('done');
		expect(target.querySelector('[data-stage]').classList.contains('tm-live')).toBe(false);
	});

	it('writing the result past its usual time says so instead of counting below zero', async () => {
		const at = nowTs() - 400;
		await mount({
			stage: {
				key: 'concluding',
				label: '整理完整结果',
				now: '负责人（gpt-chat）在把 3 个任务的成果整合成完整结果',
				started_at: at,
				at,
				eta: { seconds: 40, high: 60 },
				steps: steps(3)
			}
		});
		expect(text('[data-stage-eta]')).toBe('比平时久一些，应该快好了');
	});
});

describe('TeamChatCard (派发方式「协作台」 in a chat)', () => {
	let stores: typeof import('$lib/stores');

	beforeEach(async () => {
		stores = await import('$lib/stores');
		stores.chatId.set('chat-1');
		stores.pendingMessageReveal.set(null);
		nav.goto.mockClear();
	});

	afterEach(() => {
		stores.chatId.set('');
		stores.pendingMessageReveal.set(null);
	});

	it('shows the team’s stage live, then where its result is', async () => {
		const at = nowTs();
		const responses = [
			{
				team: { id: 'team-c', title: '戒烟计划', status: 'planning', member_count: 0, task_count: 0 },
				live: null,
				stage: {
					key: 'planning',
					label: '负责人制定计划',
					now: '负责人（gpt-chat）在理解目标、挑选成员、拆分带依赖的任务',
					started_at: at - 5,
					at,
					eta: { seconds: 40, high: 70 },
					steps: steps(0)
				}
			},
			{
				team: { id: 'team-c', title: '戒烟计划', status: 'running', phase: 'completed', member_count: 2, task_count: 3 },
				live: {},
				stage: { key: 'done', label: '已完成', now: '完整结果已经整理好', at, steps: steps(5) }
			}
		];
		api.getTeam.mockImplementation(async () => responses.shift() ?? responses[0]);
		const { default: TeamChatCard } = await import('./TeamChatCard.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		(globalThis as any).localStorage.token = 'tok';
		app = new TeamChatCard({ target, props: { teamId: 'team-c' } });
		const until = async (check: () => boolean) => {
			const end = Date.now() + 15000;
			while (!check()) {
				if (Date.now() > end) throw new Error('timed out');
				await sleep(20);
			}
		};
		await until(() => !!target.querySelector('[data-stage="planning"]'));
		expect(target.querySelector('[data-team-chat-card]').textContent).toContain('戒烟计划');
		expect(target.querySelector('[data-team-chat-open]').getAttribute('href')).toBe('/teams/team-c');
		expect(text('[data-stage-now]')).toContain('gpt-chat');
		expect(api.getTeam.mock.calls[0].slice(1)).toEqual(['team-c']);
	});

	const card = async (props: { teamId: string; history?: { messages: Record<string, any> } }) => {
		const { default: TeamChatCard } = await import('./TeamChatCard.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		(globalThis as any).localStorage.token = 'tok';
		app = new TeamChatCard({ target, props });
		const end = Date.now() + 15000;
		while (target.querySelector('[data-team-chat-state="loading"]')) {
			if (Date.now() > end) throw new Error('timed out');
			await sleep(20);
		}
	};
	it('talks to the lead from the chat while the team works', async () => {
		const running = (change: any = null) => ({
			team: { id: 'team-r', title: '迁移数据库', status: 'running', phase: 'running', member_count: 2, task_count: 4 },
			live: { team: { phase: 'running', state: 'running', change } },
			stage: { key: 'running', label: '团队执行', now: '2/4 个任务完成', at: nowTs(), steps: steps(2) }
		});
		api.getTeam.mockResolvedValue(running());
		api.adjustTeam.mockResolvedValue({ id: 'ch1', status: 'thinking', text: '再加一个回滚演练', requested_at: 1 });
		await card({ teamId: 'team-r' });
		expect(target.querySelectorAll('[data-lead-desk]').length).toBe(0);
		(target.querySelector('[data-team-chat-talk]') as any).click();
		await sleep(10);
		const box = target.querySelector('[data-lead-desk] textarea') as any;
		box.value = '再加一个回滚演练';
		box.dispatchEvent(new (window as any).Event('input'));
		api.getTeam.mockResolvedValue(
			running({ id: 'ch1', status: 'thinking', text: '再加一个回滚演练', requested_at: 1 })
		);
		const enter = new (window as any).Event('keydown') as any;
		enter.key = 'Enter';
		box.dispatchEvent(enter);
		const end = Date.now() + 8000;
		while (!target.querySelector('[data-lead-proposal]')) {
			if (Date.now() > end) throw new Error('timed out');
			await sleep(20);
		}
		expect(api.adjustTeam).toHaveBeenCalledWith('tok', 'team-r', '再加一个回滚演练');
		expect(target.querySelector('[data-lead-proposal]').getAttribute('data-change-status')).toBe('thinking');
	});

	it('shows the lead’s open answer without being asked, and no desk once the team stopped', async () => {
		api.getTeam.mockResolvedValue({
			team: { id: 'team-s', title: '周报', status: 'running', phase: 'completed', member_count: 1, task_count: 1 },
			live: {
				team: {
					phase: 'completed',
					state: 'running',
					change: {
						id: 'ch2',
						status: 'answered',
						text: '结论里的数字对吗',
						requested_at: 1,
						proposal: { reply: '核对过，数字来自 3 号任务的输出。', add_members: [], add_tasks: [], edit_tasks: [], cancel_tasks: [] }
					}
				}
			},
			stage: { key: 'done', label: '已完成', at: nowTs(), steps: steps(5) }
		});
		await card({ teamId: 'team-s' });
		expect(target.querySelector('[data-lead-reply]').textContent).toContain('核对过');
		app.$destroy();
		target.remove();
		api.getTeam.mockResolvedValue({
			team: { id: 'team-t', title: '周报', status: 'running', phase: 'stopped', member_count: 1, task_count: 1 },
			live: { team: { phase: 'stopped', state: 'stopped', change: null } },
			stage: { key: 'stopped', label: '已停止', at: nowTs(), steps: steps(2) }
		});
		await card({ teamId: 'team-t' });
		expect(target.querySelectorAll('[data-team-chat-talk]').length).toBe(0);
		expect(target.querySelectorAll('[data-lead-desk]').length).toBe(0);
		expect(target.querySelector('[data-team-continue]')).toBeFalsy(); // not confirmed that everyone stopped
		app.$destroy();
		target.remove();
		const stopped = {
			team: { id: 'team-t', title: '周报', status: 'running', phase: 'stopped', member_count: 1, task_count: 2 },
			live: {
				team: { phase: 'stopped', state: 'stopped', stop_confirmed: true, change: null },
				members: [],
				tasks: [
					{ id: 'a', key: 'T1', status: 'done', sub_status: 'done', parents: [], children: ['b'] },
					{ id: 'b', key: 'T2', status: 'blocked', sub_status: 'stopped', parents: ['a'], children: [] }
				]
			},
			stage: { key: 'stopped', label: '已停止', at: nowTs(), steps: steps(2) }
		};
		api.getTeam.mockResolvedValue(stopped);
		await card({ teamId: 'team-t' });
		expect(target.querySelector('[data-team-stopped]').textContent).toContain('做完的 1 个任务保留，还有 1 个没做完');
		api.controlTeam.mockResolvedValue({ state: 'running', changed: true, continued: ['T2'], waiting: [] });
		target.querySelector('[data-team-continue]').click();
		await vi.waitFor(() => expect(api.controlTeam).toHaveBeenLastCalledWith('tok', 'team-t', 'continue'));
		api.controlTeam.mockClear();
	});

	const doneTeam = {
		team: {
			id: 'team-d',
			title: '看板调研',
			status: 'running',
			phase: 'completed',
			member_count: 2,
			task_count: 3,
			roster: [
				{ name: 'researcher', role: '调研' },
				{ name: 'writer', role: '写作' }
			],
			inputs: ['需求.pdf']
		},
		live: {},
		stage: { key: 'done', label: '已完成', at: nowTs(), steps: steps(5) }
	};

	it('done, with the result in this chat: one click down to it, the rest on the 协作台', async () => {
		api.getTeam.mockResolvedValue(doneTeam);
		const history = {
			messages: {
				n1: {
					id: 'n1',
					role: 'user',
					timestamp: 1,
					childrenIds: ['r1'],
					hermes_notice: { source: 'team', run_id: 'team:team-d:100' }
				},
				n2: {
					id: 'n2',
					role: 'user',
					timestamp: 2,
					childrenIds: ['r2'],
					hermes_notice: { source: 'team', run_id: 'team:team-d:200' }
				},
				r2: { id: 'r2', role: 'assistant', parentId: 'n2', content: '最新协作结论' },
				other: {
					id: 'other',
					role: 'user',
					timestamp: 3,
					childrenIds: ['r3'],
					hermes_notice: { source: 'team', run_id: 'team:another:300' }
				}
			}
		};
		await card({ teamId: 'team-d', history });
		const el = target.querySelector('[data-team-chat-card]');
		expect(el.getAttribute('data-team-chat-state')).toBe('done');
		expect(el.textContent).toContain('负责人 + 2 位成员');
		expect(el.textContent).toContain('附带 1 个文件');
		expect(target.querySelector('[data-team-chat-bring]')).toBeFalsy();
		// The reply may be outside the rendered window or on another branch. Ask the
		// chat to reveal the newest result through its shared navigation boundary.
		target.querySelector('[data-team-chat-jump]').click();
		expect(get(stores.pendingMessageReveal)).toEqual({ chatId: 'chat-1', messageId: 'r2' });
		expect(nav.goto).not.toHaveBeenCalled();
		const links = [...target.querySelectorAll('[data-team-result-link]')].map((a: any) => [
			a.getAttribute('data-team-result-link'),
			a.getAttribute('href'),
			a.getAttribute('target')
		]);
		expect(links).toEqual([
			['page', '/teams/team-d/conclusion', null],
			['files', '/teams/team-d/conclusion#files', null],
			['process', '/teams/team-d/conclusion#process', null]
		]);
	});

	it.each([true, false])('done, with a server-reported result (loaded in history: %s)', async (loaded) => {
		api.getTeam.mockResolvedValue({
			...doneTeam,
			team: {
				...doneTeam.team,
				outputs: { chat_posted: { message_id: 'r-new' } }
			}
		});
		const messages: Record<string, any> = {
			n1: {
				id: 'n1',
				role: 'user',
				childrenIds: ['r-old'],
				hermes_notice: { source: 'team', run_id: 'team:team-d:100' }
			},
			'r-old': { id: 'r-old', role: 'assistant', parentId: 'n1', content: '旧结论' }
		};
		if (loaded) messages['r-new'] = { id: 'r-new', role: 'assistant', content: '最新协作结论' };
		await card({ teamId: 'team-d', history: { messages } });
		expect(target.querySelector('[data-team-chat-bring]')).toBeFalsy();
		target.querySelector('[data-team-chat-jump]').click();
		if (loaded) {
			expect(get(stores.pendingMessageReveal)).toEqual({ chatId: 'chat-1', messageId: 'r-new' });
			expect(nav.goto).not.toHaveBeenCalled();
		} else {
			expect(get(stores.pendingMessageReveal)).toBeNull();
			expect(nav.goto).toHaveBeenCalledWith('/teams/team-d/conclusion');
		}
	});

	it('done, but the release is held back: says so, lists what did not pass, and ships only after asking again', async () => {
		const gaps = [
			{ title: '导出按钮', result: 'fail', detail: '只有图片导出' },
			{ title: '手机排版', result: 'unverified' }
		];
		api.getTeam.mockResolvedValue({
			team: { ...doneTeam.team, auto_deploy: true },
			live: { team: { phase: 'completed', state: 'completed', deploy: { status: 'skipped', hold: 'acceptance', error: '验收未通过' } } },
			stage: { key: 'done', label: '发布被扣下，等你决定', at: nowTs(), steps: steps(5),
				release: { state: 'held', label: '发布被扣下，等你决定', reason: '验收未通过', gaps, gaps_total: 2 } }
		});
		await card({ teamId: 'team-d' });
		const el = target.querySelector('[data-team-chat-card]');
		expect(target.querySelector('[data-status]').textContent.trim()).toBe('发布被扣下，等你决定');
		expect(el.textContent).not.toContain('已完成');
		const rows = [...target.querySelectorAll('[data-release-decision] li')].map((li: Element) => li.textContent?.replace(/\s+/g, ' ').trim());
		expect(rows).toEqual(['✕ 导出按钮没做到只有图片导出', '– 手机排版没验证']);
		expect(target.querySelector('[data-team-chat-redeploy]')).toBeFalsy(); // no second, unasked way to ship
		api.deployTeamChanges.mockClear();
		api.deployTeamChanges.mockResolvedValue({});
		target.querySelector('[data-release-ship]').click();
		await sleep(20);
		expect(api.deployTeamChanges).not.toHaveBeenCalled();
		const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1) as HTMLElement;
		expect(dialog.textContent).toContain('「导出按钮」、「手机排版」');
		([...document.querySelectorAll('[role="dialog"] button')] as HTMLElement[]).find((b) => b.textContent?.trim() === '仍然发布')?.click();
		await sleep(20);
		expect(api.deployTeamChanges).toHaveBeenCalledWith('tok', 'team-d', true);
		expect(text('[data-release-fill-hint]')).toContain('只补上面这 2 条');
		api.fillTeamGaps.mockResolvedValue({ applied: true, reopened: true, added: ['T8', 'T9'] });
		target.querySelector('[data-release-fill]').click();
		await sleep(20);
		expect(api.fillTeamGaps).toHaveBeenCalledWith('tok', 'team-d');
	});

	it('done says so once: the chip, then only what it does not say (tasks, time, the check), the release folded', async () => {
		api.getTeam.mockResolvedValue({
			team: { ...doneTeam.team, approved_at: 1000, finished_at: 1000 + 51 * 60, auto_deploy: true, project: { name: 'HaloWebUI', path: '/x' } },
			live: {
				team: {
					phase: 'completed',
					state: 'running',
					conclusion: { status: 'ready', acceptance: { status: 'ready', verdict: 'partial', gaps: [{ title: 'a', detail: 'b' }] } },
					deploy: {
						status: 'succeeded',
						sha: '4f1e7e00a2',
						steps: [
							{ key: 'merge', label: '合并到主分支', status: 'done' },
							{ key: 'push', label: '推送 origin', status: 'done' },
							{ key: 'deploy', label: '拉取并部署', status: 'done' }
						]
					}
				},
				tasks: []
			},
			stage: { key: 'done', label: '已完成', now: '完整结果已经整理好', at: nowTs(), steps: steps(5), done: 3, total: 3 }
		});
		await card({ teamId: 'team-d', history: { messages: {} } });
		const el = target.querySelector('[data-team-chat-card]');
		// 「已完成」 once (the chip); no stage cell, no 「完成 · 完整结果已经整理好」 cell
		expect((el.textContent.match(/已完成/g) ?? []).length).toBe(1);
		expect(target.querySelector('[data-stage-label], [data-stage-now]')).toBeFalsy();
		const reads = [...target.querySelectorAll('[data-team-chat-readouts] [data-readout]')].map((d: Element) => (d.textContent ?? '').replace(/\s+/g, ''));
		expect(reads).toEqual(['任务3/3', '用时51分', '验收部分达成']);
		// one line for the result, and the release rail folded to its summary, a tap to open
		expect(text('[data-team-chat-done]')).toContain('完整结果已整理好');
		const dep = target.querySelector('[data-team-chat-deploy="succeeded"]');
		expect(dep.querySelector('.sc-rail').hasAttribute('data-dense')).toBe(true);
		dep.querySelector('[data-team-chat-deploy-toggle]').click();
		await sleep(10);
		expect(dep.querySelector('.sc-rail').hasAttribute('data-dense')).toBe(false);
		expect(dep.querySelector('[data-team-chat-deploy-toggle]').getAttribute('aria-expanded')).toBe('true');
	});

	it('done, with the result not in this chat yet: brings it here', async () => {
		api.getTeam.mockResolvedValue(doneTeam);
		api.followUpTeamConclusion.mockResolvedValue({ chat_id: 'chat-elsewhere', created: false, posted: true });
		await card({ teamId: 'team-d', history: { messages: {} } });
		target.querySelector('[data-team-chat-bring]').click();
		const end = Date.now() + 5000;
		while (!nav.goto.mock.calls.length && Date.now() < end) await sleep(10);
		expect(api.followUpTeamConclusion.mock.calls[0].slice(1)).toEqual(['team-d']);
		// posted into the team's own chat, which is not the one on screen: go there
		expect(nav.goto).toHaveBeenCalledWith('/c/chat-elsewhere');
	});

	it('on screen, the card tells Hermes the team is being watched (no Telegram notice for it)', async () => {
		api.getTeamEvents.mockClear();
		api.getTeam.mockResolvedValue({
			team: { id: 'team-w', title: '周报', status: 'running', phase: 'running', member_count: 1, task_count: 2 },
			live: {},
			stage: { key: 'running', label: '执行中', at: nowTs(), steps: steps(2) }
		});
		await card({ teamId: 'team-w' });
		const end = Date.now() + 5000;
		while (!api.getTeamEvents.mock.calls.length && Date.now() < end) await sleep(10);
		// visible=true: Hermes' "the page is in front of the user"; one event at most, from the start
		expect(api.getTeamEvents.mock.calls[0].slice(1)).toEqual(['team-w', 0, 1, true]);
		app.$destroy();
		app = null;
		target.remove();

		// finished an hour ago: nothing left to announce, nothing to say
		api.getTeamEvents.mockClear();
		api.getTeam.mockResolvedValue({
			...doneTeam,
			team: { ...doneTeam.team, id: 'team-old', finished_at: nowTs() - 3600 }
		});
		await card({ teamId: 'team-old', history: { messages: {} } });
		await sleep(80);
		expect(api.getTeamEvents).not.toHaveBeenCalled();
	});

	it('approves the plan right in the chat, or asks the lead for another', async () => {
		const ready = {
			team: {
				id: 'team-p',
				title: '重构登录',
				status: 'plan_ready',
				member_count: 2,
				task_count: 3,
				plan: {
					title: '重构登录',
					summary: '先梳理现有登录流程，再拆成两个成员并行改造',
					members: [
						{ name: 'coder', role: '开发', executor: 'codex', runner: 'codex' },
						{ name: 'tester', role: '测试', executor: 'hermes', runner: null }
					],
					tasks: [
						{ key: 'T1', title: '梳理', description: '', member: 'coder', depends_on: [] },
						{ key: 'T2', title: '改造', description: '', member: 'coder', depends_on: ['T1'] },
						{ key: 'T3', title: '测试', description: '', member: 'tester', depends_on: ['T2'] }
					]
				}
			},
			live: null,
			stage: { key: 'approval', label: '等你批准', now: '计划好了', at: nowTs(), steps: steps(1) }
		};
		api.getTeam.mockResolvedValue(ready);
		api.approveTeam.mockResolvedValue({});
		api.replanTeam.mockResolvedValue({});
		await card({ teamId: 'team-p' });
		const plan = target.querySelector('[data-team-chat-plan]');
		expect(plan.textContent).toContain('先梳理现有登录流程');
		expect(plan.textContent).toContain('2 位成员 · 3 个任务');
		expect(target.querySelector('[data-team-chat-plan-blocked]').textContent).toContain('1 位成员');
		expect(text('[data-team-chat-open]')).toBe('细看计划 ↗');
		(target.querySelector('[data-team-chat-replan-toggle]') as any).click();
		await sleep(10);
		const box = target.querySelector('[data-team-chat-replan-text]') as any;
		box.value = '测试交给 codex';
		box.dispatchEvent(new (window as any).Event('input'));
		(target.querySelector('[data-team-chat-replan]') as any).click();
		await sleep(20);
		expect(api.replanTeam).toHaveBeenCalledWith('tok', 'team-p', '测试交给 codex');
		(target.querySelector('[data-team-chat-approve]') as any).click();
		await sleep(20);
		expect(api.approveTeam).toHaveBeenCalledWith('tok', 'team-p');
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('changes a member\'s runner and the lead\'s recommended model right in the card', async () => {
		const plan = (model: string, source: string) => ({
			team: {
				id: 'team-m',
				title: '整理接口',
				status: 'plan_ready',
				member_count: 2,
				task_count: 2,
				plan: {
					title: '整理接口',
					summary: '两个人分工',
					members: [
						{ name: 'coder', role: '开发', executor: 'codex', runner: 'codex', recommended: 'codex' },
						{
							name: 'writer', role: '文档', executor: 'hermes', runner: 'hermes',
							model, model_source: source, model_recommended: 'deepseek-chat'
						}
					],
					tasks: [
						{ key: 'T1', title: '改', description: '', member: 'coder', depends_on: [] },
						{ key: 'T2', title: '写', description: '', member: 'writer', depends_on: ['T1'] }
					]
				}
			},
			live: null,
			stage: { key: 'approval', label: '等你批准', now: '计划好了', at: nowTs(), steps: steps(1) }
		});
		api.getTeam.mockResolvedValue(plan('deepseek-chat', 'lead'));
		api.getTeamsMeta.mockResolvedValue({
			hermes_models: [
				{ model: 'gpt-chat', default: true, hint: '' },
				{ model: 'deepseek-chat', default: false, hint: '' }
			],
			registry: {
				runners: [
					{ name: 'hermes', available: true },
					{ name: 'codex', available: true },
					{ name: 'agy', available: false }
				],
				kinds: [],
				order: ['codex', 'hermes', 'agy'],
				cache_seconds: 60
			}
		});
		api.editTeamPlan.mockResolvedValue({});
		await card({ teamId: 'team-m' });
		expect(text('[data-team-chat-plan-members]')).toContain('Hermes · deepseek-chat');
		expect(target.querySelector('[data-team-chat-adjust]')).toBeFalsy();
		(target.querySelector('[data-team-chat-adjust-toggle]') as any).click();
		await sleep(20);
		expect(api.getTeamsMeta).toHaveBeenCalledTimes(1);
		const model = target.querySelector('[data-team-chat-model="writer"]') as any;
		const labels = Array.from(model.querySelectorAll('option')).map((o: any) => o.textContent.trim());
		expect(labels).toEqual(['gpt-chat · 默认', 'deepseek-chat · 推荐']);
		// codex members have no model to pick: Hermes does not run them
		expect(target.querySelector('[data-team-chat-model="coder"]')).toBeFalsy();
		const runner = target.querySelector('[data-team-chat-runner="coder"]') as any;
		expect(Array.from(runner.querySelectorAll('option')).map((o: any) => o.textContent.trim())).toEqual([
			'codex · 推荐', 'Hermes 代理', 'agy（不可用）'
		]);

		// a refused change: the select shows the plan's model again
		api.editTeamPlan.mockRejectedValueOnce(new Error('计划已经开始了'));
		model.value = 'gpt-chat';
		model.dispatchEvent(new (window as any).Event('change'));
		await sleep(30);
		const again = target.querySelector('[data-team-chat-model="writer"]') as any;
		expect(again).not.toBe(model);
		const selected = Array.from(again.querySelectorAll('option')).find((o: any) => o.selected) as any;
		expect(selected.value).toBe('deepseek-chat');

		api.getTeam.mockResolvedValue(plan('gpt-chat', 'user'));
		const picked = target.querySelector('[data-team-chat-model="writer"]') as any;
		picked.value = 'gpt-chat';
		picked.dispatchEvent(new (window as any).Event('change'));
		await sleep(30);
		expect(api.editTeamPlan).toHaveBeenLastCalledWith('tok', 'team-m', [
			{ name: 'writer', model: 'gpt-chat', model_source: 'user' }
		]);
		expect(text('[data-team-chat-plan-members]')).toContain('Hermes · gpt-chat');
		(target.querySelector('[data-team-chat-model-reset="writer"]') as any).click();
		await sleep(20);
		expect(api.editTeamPlan).toHaveBeenLastCalledWith('tok', 'team-m', [
			{ name: 'writer', model_source: 'auto' }
		]);

		const runnerNow = target.querySelector('[data-team-chat-runner="coder"]') as any;
		runnerNow.value = 'hermes';
		runnerNow.dispatchEvent(new (window as any).Event('change'));
		await sleep(20);
		expect(api.editTeamPlan).toHaveBeenLastCalledWith('tok', 'team-m', [
			{ name: 'coder', executor: 'hermes', source: 'user' }
		]);
		// the panel stays open across the card's reloads, the meta is read once
		expect(target.querySelector('[data-team-chat-adjust]')).toBeTruthy();
		expect(api.getTeamsMeta).toHaveBeenCalledTimes(1);
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('answers a member and retries a failed task without leaving the chat', async () => {
		const task = (over: Record<string, unknown>) => ({
			id: 't1', key: 'T1', seq: 1, title: '确认接口', member: 'coder', executor: 'codex',
			status: 'running', sub_status: 'waiting_user', parents: [], children: [], created_at: 1,
			started_at: 1, completed_at: null, attempts: 1, current_run: null, result: '',
			block_reason: '要不要保留旧接口？', consecutive_failures: 0, ...over
		});
		api.getTeam.mockResolvedValue({
			team: { id: 'team-a', title: '迁移', status: 'running', phase: 'attention', member_count: 2, task_count: 2 },
			live: {
				team: { phase: 'attention', state: 'running', change: null },
				tasks: [
					task({}),
					task({ id: 't2', key: 'T2', title: '跑测试', member: 'tester', sub_status: 'failed', block_reason: '' })
				]
			},
			stage: { key: 'attention', label: '需要你处理', now: 'coder 在等你回答', at: nowTs(), steps: steps(2) }
		});
		api.sendTeamMessage.mockResolvedValue({ comment_id: 1, delivery: 'live', expect: '' });
		api.retryTeamTask.mockResolvedValue({ retried: true });
		await card({ teamId: 'team-a' });
		expect(target.querySelectorAll('[data-team-chat-need]').length).toBe(2);
		expect(target.querySelector('[data-team-chat-need="waiting_user"]').textContent).toContain('要不要保留旧接口？');
		const box = target.querySelector('[data-team-chat-reply-text="t1"]') as any;
		box.value = '保留，标记废弃';
		box.dispatchEvent(new (window as any).Event('input'));
		await sleep(5);
		(target.querySelector('[data-team-chat-reply="t1"]') as any).click();
		await sleep(20);
		expect(api.sendTeamMessage).toHaveBeenCalledWith('tok', 'team-a', 't1', '保留，标记废弃');
		(target.querySelector('[data-team-chat-retry="t2"]') as any).click();
		await sleep(20);
		expect(api.retryTeamTask).toHaveBeenCalledWith('tok', 'team-a', 't2');
		// stopping takes a second press
		api.controlTeam.mockResolvedValue({ state: 'stopped', changed: true });
		(target.querySelector('[data-team-chat-stop]') as any).click();
		await sleep(10);
		expect(api.controlTeam).not.toHaveBeenCalled();
		(target.querySelector('[data-team-chat-stop]') as any).click();
		await sleep(20);
		expect(api.controlTeam).toHaveBeenCalledWith('tok', 'team-a', 'stop');
	});

	it('the plan the team works by can be read once it is final', async () => {
		const task = (key: string, status: string) => ({
			id: `t_${key}`, key, seq: 1, title: key, member: 'planner', executor: 'codex', status, sub_status: status,
			parents: [], children: [], created_at: 1, started_at: 1, completed_at: null, attempts: 1, current_run: null,
			result: '', block_reason: '', consecutive_failures: 0
		});
		const answer = (review: string) => ({
			team: {
				id: 'team-p', title: '迁移', status: 'running', phase: 'running', member_count: 1, task_count: 2,
				plan: { members: [], tasks: [{ key: 'T1', step: 'plan' }, { key: 'T2', step: 'plan_review' }] }
			},
			live: { team: { phase: 'running', state: 'running', change: null }, tasks: [task('T1', 'done'), task('T2', review)] },
			stage: { key: 'running', label: '成员执行中', now: 'planner', at: nowTs(), steps: steps(2) }
		});
		api.getTeam.mockResolvedValue(answer('running'));
		await card({ teamId: 'team-p' });
		expect(target.querySelector('[data-team-plan-doc]')).toBeFalsy();
		app.$destroy();
		target.remove();
		api.getTeam.mockResolvedValue(answer('done'));
		api.teamFileText.mockResolvedValue('# 规划\n改三个文件');
		await card({ teamId: 'team-p' });
		expect(text('[data-team-chat-plan-doc="done"]')).toContain('规划已定稿');
		(target.querySelector('[data-team-plan-doc]') as HTMLElement).click();
		await sleep(30);
		expect(api.teamFileText).toHaveBeenCalledWith('tok', 'team-p', '.halo/plan.md');
		expect(document.querySelector('[data-team-plan-doc-view]')).toBeTruthy();
	});

	it("a member's question with options is answered by picking them, with the recommended one marked", async () => {
		api.getTeam.mockResolvedValue({
			team: { id: 'team-q', title: '整理配置', status: 'running', phase: 'attention', member_count: 1, task_count: 1 },
			live: {
				team: { phase: 'attention', state: 'running', change: null },
				tasks: [
					{
						id: 't1', key: 'T1', seq: 1, title: '整理配置', member: 'coder', executor: 'codex',
						status: 'running', sub_status: 'waiting_user', parents: [], children: [], created_at: 1,
						started_at: 1, completed_at: null, attempts: 1, result: '', block_reason: '', consecutive_failures: 0,
						current_run: { id: 1, question: 'QUESTION:\n1. 旧配置怎么处理？\n   - A. 保留（推荐）：随时能退回\n   - B. 清理' }
					}
				]
			},
			stage: { key: 'attention', label: '需要你处理', now: 'coder 在等你回答', at: nowTs(), steps: steps(2) }
		});
		api.sendTeamMessage.mockResolvedValue({ comment_id: 1, delivery: 'live', expect: '' });
		await card({ teamId: 'team-q' });
		const need = target.querySelector('[data-team-chat-questions="t1"]') as HTMLElement;
		expect(need.textContent).toContain('推荐');
		expect(need.textContent).toContain('随时能退回');
		expect(target.querySelector('[data-team-chat-reply-text="t1"]')).toBeFalsy();
		const buttons = Array.from(need.querySelectorAll('button')).map((b) => (b.textContent ?? '').trim());
		expect(buttons).toEqual(['就这样回答']); // a member has nothing to release
		const radios = Array.from(need.querySelectorAll('input')) as HTMLInputElement[];
		radios[1].dispatchEvent(new Event('change'));
		await sleep(5);
		(need.querySelector('button') as HTMLButtonElement).click();
		await sleep(20);
		const sent = api.sendTeamMessage.mock.calls.at(-1)!;
		expect(sent.slice(0, 3)).toEqual(['tok', 'team-q', 't1']);
		expect(sent[3]).toContain('→ B. 清理');
	});

	// a /work team the plugin built and ran (work_strategy.build → create_team → dispatch → snapshot):
	// offiagy was down so the planner moved to agy; cchclaude was down and the frontend step, set to
	// pause, stopped for you to pick another runner
	it('a /work team: the review loop in the chain, who is at work on what, the strategy a tap away', async () => {
		const fx = (await import('./deck/work-live.fixture.json')).default;
		api.getTeam.mockResolvedValue({
			team: { id: 'team-w', title: '订单导出改版', status: 'running', phase: 'running', member_count: 5, task_count: 11, workflow: 'work' },
			live: fx.dev,
			stage: { key: 'running', label: '成员执行中', now: 'codex-dev 在写后端', at: nowTs(), steps: steps(2) }
		});
		await card({ teamId: 'team-w' });
		const labels = [...target.querySelectorAll('[data-team-chat-pipeline] [data-pipe-node]')].map((n: Element) =>
			n.querySelector('.dk-stop-label span')?.textContent?.trim()
		);
		expect(labels).toEqual(['规划', '规划审阅', '后端开发', '前端开发', '审阅', '修复·1', '复审·1', '修复·2', '复审·2']);
		const now = target.querySelector('[data-team-chat-now-task="T3"]');
		expect(now.textContent).toContain('codex-dev');
		expect(now.textContent).toContain('gpt-6.2-astra (xhigh)');
		expect(target.querySelector('[data-team-chat-strategy] [data-strategy-toggle]').textContent).toContain('原作者修 · 前后端分开修 · 复审 2 轮');
		target.querySelector('[data-team-chat-strategy] [data-strategy-toggle]').click();
		await sleep(10);
		expect(target.querySelector('[data-strategy-role="frontend"] [data-strategy-pause]')).toBeTruthy();
	});

	it('a /work step stopped for a runner: it needs you, says why, and offers its backup in one tap', async () => {
		const fx = (await import('./deck/work-live.fixture.json')).default;
		api.getTeam.mockResolvedValue({
			team: { id: 'team-w', title: '订单导出改版', status: 'running', phase: 'attention', member_count: 5, task_count: 11, workflow: 'work' },
			live: fx.frontend_paused,
			stage: { key: 'attention', label: '需要你处理', now: 'frontend-dev 等你换执行来源', at: nowTs(), steps: steps(2) }
		});
		api.retryTeamTask.mockResolvedValue({ retried: true });
		await card({ teamId: 'team-w' });
		const need = target.querySelector('[data-team-chat-need="runner"]');
		expect(need.getAttribute('data-tone')).toBe('user');
		expect(need.textContent).toContain('等你换执行来源');
		expect(need.textContent).toContain('备用可选 anyclaude');
		expect(need.querySelector('[data-team-chat-need-run]').textContent).toContain('opus (high)');
		const t4 = fx.frontend_paused.tasks.find((t) => t.key === 'T4');
		need.querySelector('[data-team-chat-backup="anyclaude"]').click();
		await sleep(20);
		expect(api.retryTeamTask).toHaveBeenCalledWith('tok', 'team-w', t4?.id, 'anyclaude');
		// the chain: that step waits for you
		expect(target.querySelector('[data-team-chat-pipeline] [data-pipe-node="layer-3"]').getAttribute('data-state')).toBe('waiting');
	});

	it('a team deleted on the 协作台 leaves a quiet line, and the card stops asking', async () => {
		api.getTeam.mockReset();
		api.getTeam.mockRejectedValue(Object.assign(new Error('协作任务不存在'), { status: 404 }));
		await card({ teamId: 'team-x' });
		expect(target.querySelector('[data-team-chat-card]').getAttribute('data-team-chat-state')).toBe('gone');
		expect(text('[data-team-chat-gone]')).toContain('已经在协作台删除');
		expect(target.querySelector('[data-team-chat-open]')).toBeFalsy();
		expect(api.getTeam).toHaveBeenCalledTimes(1);
	});

	it('shows workflow badge, current_run.question for approval gate, switch-runner retry, and deploy progress with retry', async () => {
		const task = (over: Record<string, unknown>) => ({
			id: 't4',
			key: 'T4',
			seq: 4,
			title: '汇总对比并拍板',
			member: 'claude-lead',
			executor: 'officlaude',
			status: 'running',
			sub_status: 'waiting_user',
			parents: [],
			children: [],
			created_at: 1,
			started_at: 1,
			completed_at: null,
			attempts: 1,
			current_run: { question: '请从方案 A（星核三卡片）和方案 B 中拍板选择' },
			result: '',
			block_reason: '等待确认',
			consecutive_failures: 0,
			...over
		});
		api.getTeam.mockResolvedValue({
			team: {
				id: 'team-wf',
				title: '多模型研发测试',
				status: 'running',
				phase: 'attention',
				workflow: 'work',
				work_preset: 'fast',
				promoted_from: 'auto',
				member_count: 2,
				task_count: 4
			},
			live: {
				team: {
					phase: 'attention',
					state: 'running',
					workflow: 'work',
					work_preset: 'fast',
					promoted_from: 'auto',
					change: null,
					deploy: {
						status: 'failed',
						error: 'docker pull timeout',
						ci_url: 'https://github.com/AceDylan/HaloWebUI/actions/runs/999',
						steps: [
							{ key: 'merge', label: '合并', status: 'done' },
							{ key: 'deploy', label: '部署', status: 'failed' }
						]
					}
				},
				tasks: [
					task({}),
					task({
						id: 't8',
						key: 'T8',
						title: '实现后端接口',
						member: 'codex-dev',
						executor: 'codex',
						sub_status: 'failed',
						current_run: null,
						block_reason: '额度耗尽'
					})
				]
			},
			stage: { key: 'attention', label: '需要你处理', now: 'T4 等待拍板', at: nowTs(), steps: steps(2) }
		});
		api.retryTeamTask.mockResolvedValue({ retried: true });
		api.deployTeamChanges.mockResolvedValue({ deploy: { status: 'running' } });

		await card({ teamId: 'team-wf' });
		expect(text('[data-team-chat-workflow]')).toBe('工作流 · 快速精简 · 自动晋升');
		expect(target.querySelector('[data-team-chat-need="waiting_user"]').textContent).toContain(
			'请从方案 A（星核三卡片）和方案 B 中拍板选择'
		);

		// Switch runner and retry failed task directly in chat card
		const sw = target.querySelector('[data-team-chat-switch-select="t8"]') as any;
		sw.value = 'anyclaude';
		sw.dispatchEvent(new (window as any).Event('change'));
		await sleep(10);
		(target.querySelector('[data-team-chat-switch-apply="t8"]') as any).click();
		await sleep(20);
		expect(api.retryTeamTask).toHaveBeenCalledWith('tok', 'team-wf', 't8', 'anyclaude');

		// Deploy progress strip + CI link + retry deploy button
		const dep = target.querySelector('[data-team-chat-deploy]');
		expect(dep.getAttribute('data-team-chat-deploy')).toBe('failed');
		expect(dep.textContent).toContain('docker pull timeout');
		// the pipeline's own steps as a second, smaller rail: only what the server reported
		expect(
			[...dep.querySelectorAll('[data-step]')].map((li: any) => `${li.getAttribute('data-step')}:${li.getAttribute('data-state')}`)
		).toEqual(['merge:done', 'deploy:failed']);
		// the card is the team's console: its sigil and eyebrow, not an avatar
		expect(text('[data-sc-eyebrow]')).toBe('TEAM · #teamwf');
		expect(target.querySelector('[data-team-chat-ci]').getAttribute('href')).toContain('/runs/999');
		(target.querySelector('[data-team-chat-redeploy]') as any).click();
		await sleep(20);
		expect(api.deployTeamChanges).toHaveBeenCalledWith('tok', 'team-wf', true);
	});
});
