// 讨论台: the room renders a running discussion, follows the live socket events (parallel
// turns streaming, the moderator's conclusion split into panels), and drives interjections,
// stop, follow-ups and the hand-off to Hermes.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getDiscussion: vi.fn(),
	askDiscussion: vi.fn(),
	interjectDiscussion: vi.fn(),
	answerDiscussion: vi.fn(),
	pickDiscussionAnswer: vi.fn(),
	keepDiscussionSide: vi.fn(),
	stopDiscussion: vi.fn(),
	concludeDiscussion: vi.fn(),
	continueDiscussion: vi.fn(),
	retryDiscussionTurn: vi.fn(),
	resumeDiscussion: vi.fn(),
	deleteDiscussion: vi.fn(),
	reportBackDiscussion: vi.fn()
}));
vi.mock('$lib/apis/discussions', () => api);
const orbit = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(), getOrbitToday: vi.fn() }));
vi.mock('$lib/apis/hermes', () => orbit);
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('$lib/components/common/CodeEditor.svelte', async () => ({
	default: (await import('$lib/test-support/CodeEditorStub.svelte')).default
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 60000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(25);
	}
};

const seats = [
	{ id: 's1', model: 'm-a', name: 'gpt-chat', label: 'gpt-chat', role: '' },
	{ id: 's2', model: 'm-b', name: 'claude-chat', label: 'claude-chat', role: '怀疑派' }
];
const runningAsk = () => ({
	id: 'ask1',
	executionId: 'worker1',
	userMessageId: 'u1',
	question: '小团队的内部工具用 Postgres 还是 MongoDB？',
	lang: 'zh',
	mode: 'roundtable',
	rounds: 2,
	seats,
	moderator: { model: 'm-b', name: 'claude-chat' },
	status: 'running',
	round: 1,
	turns: [
		{ id: 'r1-s1', round: 1, seat: 's1', status: 'streaming', content: '' },
		{ id: 'r1-s2', round: 1, seat: 's2', status: 'streaming', content: '' }
	],
	interjections: [],
	conclusion: { status: 'waiting', content: '', model: 'm-b', name: 'claude-chat' },
	previousConclusions: [],
	startedAt: Date.now(),
	usage: {}
});
const discussion = (ask: any) => ({
	id: 'chat1',
	title: '新讨论',
	folder_id: null,
	updated_at: 1,
	created_at: 1,
	setup: { mode: 'roundtable', rounds: 2, seats, moderator: { model: 'm-b', name: 'claude-chat' } },
	asks: [ask],
	running: ask.status === 'running'
});

let Room: any;
let app: any;
let stores: any;
let handlers: Record<string, ((e: any) => void)[]>;

const fakeSocket = () => ({
	connected: true,
	on: (name: string, fn: any) => (handlers[name] = [...(handlers[name] ?? []), fn]),
	off: (name: string, fn: any) => (handlers[name] = (handlers[name] ?? []).filter((f) => f !== fn))
});
// the test DOM does not turn a submit button's click into a form submit
const submit = (target: any) =>
	target.querySelector('[data-discuss-dock] form').dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
const emit = (data: any) => (handlers['chat-events'] ?? []).forEach((fn) => fn({ chat_id: 'chat1', message_id: 'ask1', data: { type: 'discuss', data } }));

beforeAll(async () => {
	stores = await import('$lib/stores');
	Room = (await import('./DiscussRoom.svelte')).default;
	// the Markdown renderer loads lazily on first use; warm it so the tests time the room only
	await import('$lib/components/chat/Messages/Markdown.svelte');
}, 120000);

beforeEach(() => {
	handlers = {};
	Object.values(api).forEach((fn: any) => fn.mockReset());
	Object.values(toasts).forEach((fn: any) => fn.mockReset());
	nav.goto.mockReset();
	orbit.getOrbitState.mockReset().mockResolvedValue({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
	orbit.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	stores.models.set([
		{ id: 'a.gpt-chat', name: 'gpt-chat', selection_id: 'm-a' },
		{ id: 'b.claude-chat', name: 'claude-chat', selection_id: 'm-b' },
		{ id: 'h.hermes-agent', name: 'hermes-agent', selection_id: 'm-h', original_id: 'hermes-agent' }
	]);
	stores.config.set({ hermes_agent_model_ids: ['hermes-agent'] } as any);
	stores.socket.set(fakeSocket() as any);
	stores.chatId.set('');
	localStorage.token = 't';
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Room({
		target,
		props: { chatId: 'chat1' },
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	return target;
};

describe('DiscussRoom', () => {
	it('keeps checking a pending stop even with a connected silent socket', async () => {
		api.getDiscussion.mockResolvedValueOnce(discussion(runningAsk())).mockResolvedValue(discussion({ ...runningAsk(), status: 'done' }));
		api.stopDiscussion.mockResolvedValue({ ...discussion(runningAsk()), stopped: false, stop_state: 'accepted' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-stop]'));
		target.querySelector<HTMLButtonElement>('[data-discuss-stop]')!.click();
		await until(() => toasts.info.mock.calls.length > 0);
		expect(toasts.success).not.toHaveBeenCalledWith('已停止');
		expect(target.querySelector('[data-discuss-status]')?.textContent).toContain('等待任务结束');
		await until(() => target.querySelector('[data-discuss-status]')?.getAttribute('data-discuss-status') === 'done', 6000);
		expect(api.stopDiscussion.mock.calls).toEqual([['t', 'chat1', 'ask1', 'worker1']]);
	}, 90000);

	it('refreshes rather than stopping the resumed execution after a stale stop', async () => {
		const resumed = { ...runningAsk(), executionId: 'worker2' };
		api.getDiscussion.mockResolvedValueOnce(discussion(runningAsk())).mockResolvedValue(discussion(resumed));
		api.stopDiscussion.mockRejectedValueOnce(Object.assign(new Error('讨论已变化'), { status: 409 }));
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-stop]'));
		target.querySelector<HTMLButtonElement>('[data-discuss-stop]')!.click();
		await until(() => api.getDiscussion.mock.calls.length === 2);
		expect(api.stopDiscussion.mock.calls).toEqual([['t', 'chat1', 'ask1', 'worker1']]);
		expect(toasts.success).not.toHaveBeenCalled();
		expect(target.querySelector('[data-discuss-status]')?.textContent).not.toContain('已停止');
		// A fresh, explicit click on the refreshed view is required to target worker2.
		api.stopDiscussion.mockResolvedValue({ ...discussion({ ...resumed, status: 'stopped' }), stopped: true });
		target.querySelector<HTMLButtonElement>('[data-discuss-stop]')!.click();
		await until(() => toasts.success.mock.calls.length === 1);
		expect(api.stopDiscussion.mock.calls[1]).toEqual(['t', 'chat1', 'ask1', 'worker2']);
	}, 90000);

	it('updates a finished dispatched discussion when its delivery receipt arrives', async () => {
		const done = {
			...runningAsk(),
			status: 'done',
			origin: { chatId: 'source' },
			conclusion: { model: 'b.claude-chat', name: 'claude-chat', status: 'done', content: '结论：选 Postgres' }
		};
		api.getDiscussion.mockResolvedValue({ ...discussion(done), running: false });
		const target = await mount();
		await until(() => (target.querySelector('[data-discuss-status]')?.textContent ?? '').includes('待送达'));
		api.getDiscussion.mockResolvedValue({
			...discussion(done),
			running: false,
			report: { run_id: done.id, message_id: 'delivered', chat_id: 'source' }
		});
		emit({ kind: 'delivery' });
		await until(() => (target.querySelector('[data-discuss-status]')?.textContent ?? '').includes('已送达'));
	}, 90000);

	it('shows the question and the seats, then streams parallel turns from the socket', async () => {
		api.getDiscussion.mockResolvedValue(discussion(runningAsk()));
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-question]'));
		expect(target.querySelector('[data-discuss-question]')!.textContent).toContain('Postgres 还是 MongoDB');
		expect(target.querySelectorAll('[data-discuss-turn]')).toHaveLength(2);
		expect(target.querySelector('[data-discuss-seat-chip="s2"]')!.textContent).toContain('怀疑派');
		expect(stores.chatId && (await new Promise((r) => stores.chatId.subscribe(r)()))).toBe('chat1');
		// the moderator waits for everyone
		expect(target.querySelector('[data-discuss-conclusion="waiting"]')!.textContent).toContain('claude-chat');
		expect(target.querySelector('[data-discuss-input]')!.getAttribute('placeholder')).toContain('插话');

		emit({ kind: 'delta', chatId: 'chat1', askId: 'ask1', v: 2, parts: [{ t: 'r1-s1', o: 0, x: '选 **Postgres**' }, { t: 'r1-s2', o: 0, x: '先问清数据形状' }] });
		await until(() => (target.querySelector('[data-discuss-turn="r1-s1"]')?.textContent ?? '').includes('Postgres'));
		expect(target.querySelector('[data-discuss-turn="r1-s2"]')!.textContent).toContain('先问清数据形状');
		// another chat's events are ignored
		(handlers['chat-events'] ?? []).forEach((fn) =>
			fn({ chat_id: 'other', data: { type: 'discuss', data: { kind: 'delta', askId: 'ask1', v: 3, parts: [{ t: 'r1-s1', o: 0, x: 'X' }] } } })
		);
		await sleep(50);
		expect(target.querySelector('[data-discuss-turn="r1-s1"]')!.textContent).toContain('Postgres');
	}, 90000);

	it('主持人安排: shows the moderator setting the table, then its format, rounds, seats and why', async () => {
		const planning = { ...runningAsk(), mode: 'roundtable', seats: [], turns: [], round: 0, planning: { status: 'running' } };
		api.getDiscussion.mockResolvedValue({ ...discussion(planning), setup: { ...discussion(planning).setup, seats: [], smart: true } });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-planning]'));
		expect(target.querySelector('[data-discuss-planning]')!.textContent).toContain('正在读题');
		expect(target.querySelectorAll('[data-discuss-seat-chip]')).toHaveLength(0);
		expect(target.querySelectorAll('.dc-round-head')).toHaveLength(0); // no rounds before there is a table

		const planned = {
			...runningAsk(),
			mode: 'debate',
			rounds: 3,
			turns: [],
			round: 0,
			seats: [
				{ ...seats[0], role: '正方', duty: '论证收益' },
				{ ...seats[1], role: '反方', duty: '论证代价' }
			],
			planning: {
				status: 'done',
				reason: '二选一的决策，正反交锋三轮',
				decider: { module: 'discuss', model: 'conn.jev', name: 'jev', kind: 'system_one', used: true, fallback: false, result: { advice: true }, at: 1 }
			},
			matching: { status: 'running' },
			swaps: ['deepseek-chat 已不可用，由主持人的模型 gpt-chat 代席']
		};
		emit({ kind: 'state', chatId: 'chat1', askId: 'ask1', v: 2, ask: planned });
		await until(() => !!target.querySelector('[data-discuss-plan]'));
		expect(target.querySelector('[data-discuss-planning]')).toBeFalsy();
		const plan = target.querySelector('[data-discuss-plan]')!.textContent!.replace(/\s+/g, ' ');
		expect(plan).toContain('正反辩论 · 2 位 · 3 轮');
		expect(plan).toContain('二选一的决策，正反交锋三轮');
		expect(plan).toContain('jev给了参考意见，最后由主持人/调度模型决定');
		expect(target.querySelector('[data-discuss-swap]')!.textContent).toContain('由主持人的模型 gpt-chat 代席');
		expect(target.querySelector('[data-discuss-seat-chip="s1"]')!.textContent).toContain('正方');
		expect(target.querySelector('[data-discuss-seat-assistant="s2"]')!.textContent).toContain('本次职责：论证代价');
		expect(target.querySelector('[data-discuss-matching]')).toBeTruthy();
		expect(target.querySelector('[data-discuss-seat-assistant="s1"]')!.textContent).not.toContain('通用角色'); // not yet matched
	}, 90000);

	it('圆桌: the open points after round 1, or why there was no second one', async () => {
		const ask = runningAsk();
		Object.assign(ask, {
			round: 2,
			turns: [
				...ask.turns.map((t) => ({ ...t, status: 'done', content: 'x' })),
				{ id: 'r2-s1', round: 2, seat: 's1', status: 'streaming', content: '' }
			],
			glance: { status: 'done', agree: false, why: '', points: ['要不要上集群', '备份谁来做'] }
		});
		api.getDiscussion.mockResolvedValue(discussion(ask));
		let target = await mount();
		await until(() => !!target.querySelector('[data-discuss-glance]'));
		expect([...target.querySelectorAll('[data-discuss-glance] li')].map((li) => li.textContent)).toEqual(['要不要上集群', '备份谁来做']);

		api.getDiscussion.mockResolvedValue(
			discussion({
				...runningAsk(),
				status: 'done',
				rounds: 1,
				turns: runningAsk().turns.map((t) => ({ ...t, status: 'done', content: 'x' })),
				conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n用 Postgres' },
				adapt: { kind: 'agreed', round: 1, planned: 2, reason: '都选 Postgres' }
			} as unknown as ReturnType<typeof runningAsk>)
		);
		target = await mount();
		await until(() => !!target.querySelector('[data-discuss-adapt="agreed"]'));
		expect(target.querySelector('[data-discuss-adapt]')!.textContent).toContain('没有开第二轮：都选 Postgres');
		expect(target.querySelector('[data-discuss-continue]')).toBeTruthy(); // 「再讨论一轮」 is still there
	});

	it('what the moderator asks first is answered with one tap; untapped, it says what was assumed', async () => {
		const clarify = {
			status: 'done',
			questions: [
				{ id: 'q1', text: '预算大概多少？', options: ['1000 以内', '1000-3000'], usual: 1, answer: null },
				{ id: 'q2', text: '给谁用？', options: ['自己', '老人'], usual: 0, answer: null }
			]
		};
		const memories = [
			{ id: 'profile:0', text: '手机是折叠屏', source: 'profile' },
			{ id: 'm1', text: '家里有两只猫', pinned: true }
		];
		api.getDiscussion.mockResolvedValue(discussion({ ...runningAsk(), clarify, memories } as unknown as ReturnType<typeof runningAsk>));
		api.answerDiscussion.mockResolvedValue({ ok: true });
		let target = await mount();
		await until(() => !!target.querySelector('[data-discuss-clarify="open"]'));
		expect(target.querySelector('[data-clarify-option="q1.1"]')!.textContent).toContain('常见');
		// which of the user's memories everyone was given
		expect(target.querySelector('[data-discuss-memories-toggle]')!.textContent).toContain('参考了你的画像和 1 条记忆');
		(target.querySelector('[data-discuss-memories-toggle]') as HTMLElement).click();
		await until(() => target.querySelector('[data-discuss-memories]')!.textContent!.includes('家里有两只猫'));
		(target.querySelector('[data-clarify-option="q1.0"]') as HTMLElement).click();
		await until(() => target.querySelector('[data-clarify-option="q1.0"]')?.getAttribute('aria-checked') === 'true');
		expect(api.answerDiscussion.mock.calls[0]).toEqual(['t', 'chat1', 'ask1', 'worker1', 'q1', 0]);
		app.$destroy();
		document.body.innerHTML = '';

		const settled = { ...clarify, questions: [{ ...clarify.questions[0], answer: 0 }, clarify.questions[1]] };
		api.getDiscussion.mockResolvedValue(
			discussion({
				...runningAsk(),
				status: 'done',
				turns: runningAsk().turns.map((t) => ({ ...t, status: 'done', content: 'x' })),
				conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n买 A' },
				clarify: settled
			} as unknown as ReturnType<typeof runningAsk>)
		);
		target = await mount();
		await until(() => !!target.querySelector('[data-discuss-clarify="closed"]'));
		const said = target.querySelector('[data-discuss-clarify]')!.textContent!.replace(/\s+/g, ' ');
		expect(said).toContain('预算大概多少？ 1000 以内');
		expect(said).toContain('你没选，按「自己」谈的');
		expect(target.querySelector('[data-clarify-option]')).toBeFalsy();
	});

	it("a later question's conclusion goes back to the chat when asked to", async () => {
		const doneAsk = (id: string, extra: Record<string, unknown> = {}) => ({
			...runningAsk(), id, status: 'done', turns: runningAsk().turns.map((t) => ({ ...t, status: 'done', content: 'x' })),
			conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n好' }, endedAt: Date.now(), ...extra
		});
		const first = doneAsk('ask1', { origin: { chatId: 'c-9', messageId: 'm' } });
		const room = { ...discussion(first), asks: [first, doneAsk('ask2')], report: { run_id: 'ask1', message_id: 'm1', chat_id: 'c-9' } };
		api.getDiscussion.mockResolvedValue(room);
		api.reportBackDiscussion.mockResolvedValue({ message_id: 'm2' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-send="ready"]'));
		api.getDiscussion.mockResolvedValue({ ...room, report: { run_id: 'ask2', message_id: 'm2', chat_id: 'c-9' } });
		(target.querySelector('[data-discuss-send-back]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-discuss-send="done"]'));
		expect(api.reportBackDiscussion).toHaveBeenCalledWith('t', 'chat1', 'ask2');
		(target.querySelector('[data-discuss-open-result]') as HTMLElement).click();
		expect(nav.goto).toHaveBeenCalledWith('/c/c-9');
	});

	it('a discussion that finishes on screen keeps what was said where it is', async () => {
		api.getDiscussion.mockResolvedValue(discussion(runningAsk()));
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-turn="r1-s1"]'));
		const done = {
			...runningAsk(),
			status: 'done',
			turns: runningAsk().turns.map((t) => ({ ...t, status: 'done', content: 'x' })),
			conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n用 Postgres' }
		};
		emit({ kind: 'state', chatId: 'chat1', askId: 'ask1', v: 2, ask: done });
		await until(() => !!target.querySelector('[data-discuss-conclusion="done"]'));
		const html = target.innerHTML;
		expect(html.indexOf('data-discuss-turn=')).toBeGreaterThan(-1);
		expect(html.indexOf('data-discuss-turn=')).toBeLessThan(html.indexOf('data-discuss-conclusion="done"'));
	});

	it('shows the web notes, links [n] to them and retries a failed seat', async () => {
		const ask = runningAsk();
		const sources = [
			{ n: 1, title: 'PostgreSQL 文档', url: 'https://www.postgresql.org/docs/', excerpt: '关系型数据库……' },
			{ n: 2, title: 'MongoDB 手册', url: 'https://mongodb.com/docs', excerpt: '文档数据库……' }
		];
		Object.assign(ask, {
			status: 'done',
			research: {
				status: 'done',
				queries: ['postgres mongodb'],
				sources,
				lookups: [{ round: 1, queries: ['mongodb 文档'], status: 'done', added: 1 }]
			},
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '选 Postgres [1]', lookup: { query: 'mongodb 文档', status: 'done', added: 1 } },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'error', content: '', error: '429 rate limited' }
			],
			conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n用 Postgres [1]，不用 Mongo [2]。\n## 共识\n- 要备份' }
		});
		api.getDiscussion.mockResolvedValue(discussion(ask));
		api.retryDiscussionTurn.mockResolvedValue(discussion({ ...ask, status: 'running' }));
		const target = await mount();
		await until(() => (target.querySelector('[data-discuss-answer]')?.textContent ?? '').includes('Postgres'));
		expect(target.querySelector('[data-discuss-research="done"]')!.textContent).toContain('资料 · 2 个来源');
		expect(target.querySelector('[data-discuss-research="done"]')!.textContent).toContain('postgresql.org');
		// finished: what was said is folded, and says that one of them did not get through
		expect(target.querySelector('[data-discuss-unfold]')!.textContent).toContain('有没说完的');
		(target.querySelector('[data-discuss-unfold]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-discuss-turn="r1-s1"]'));
		// a seat's 补查 between rounds: on the notes and on its turn
		expect(target.querySelector('[data-discuss-lookup="done"]')!.textContent).toContain('第 1 轮后补查');
		expect(target.querySelector('[data-discuss-lookup="done"]')!.textContent).toContain('新增 1 个来源');
		expect(target.querySelector('[data-discuss-turn-lookup="done"]')!.textContent).toContain('申请补查：mongodb 文档');
		const links = [...target.querySelectorAll('[data-discuss-answer] a')].map((a: any) => [a.textContent.trim(), a.getAttribute('href')]);
		expect(links).toContainEqual(['[1]', 'https://www.postgresql.org/docs/']);
		expect(links).toContainEqual(['[2]', 'https://mongodb.com/docs']);
		await until(() => !!target.querySelector('[data-discuss-turn="r1-s1"] a'));
		expect(target.querySelector('[data-discuss-turn="r1-s1"] a')!.getAttribute('href')).toBe('https://www.postgresql.org/docs/');
		expect(target.querySelector('[data-discuss-conclusion-sources]')!.textContent).toContain('mongodb.com');
		const retry = target.querySelector('[data-discuss-retry="r1-s2"]') as any;
		expect(retry).toBeTruthy();
		expect(target.querySelector('[data-discuss-turn="r1-s2"]')!.textContent).toContain('429 rate limited');
		retry.click();
		await until(() => api.retryDiscussionTurn.mock.calls.length === 1);
		expect(api.retryDiscussionTurn.mock.calls[0].slice(1)).toEqual(['chat1', 'r1-s2']);
	}, 90000);

	it('挑毛病: the checked reply can be opened, the findings keep their own titles, no further round', async () => {
		const ask = runningAsk();
		Object.assign(ask, {
			mode: 'critique',
			critique: { text: '用 SQLite，它支持多写。', model: 'gpt-5', messageId: 'r1' },
			rounds: 1,
			status: 'done',
			turns: ask.turns.map((t) => ({ ...t, status: 'done', content: '「支持多写」是错的' })),
			conclusion: {
				status: 'done',
				model: 'm-b',
				name: 'claude-chat',
				content: '## 哪里错了\n- 「支持多写」是错的\n## 漏了什么\n没有漏掉要紧的内容。'
			}
		});
		api.getDiscussion.mockResolvedValue(discussion(ask));
		const target = await mount();
		await until(() => (target.querySelector('[data-discuss-answer]')?.textContent ?? '').includes('支持多写'));
		expect(target.querySelector('[data-discuss-critique]')!.textContent).toContain('被挑的回答（gpt-5）');
		const conclusion = target.querySelector('[data-discuss-conclusion="done"]')!;
		expect(conclusion.querySelector('.tm-eyebrow')!.textContent).toBe('挑出来的问题');
		const heading = conclusion.querySelector('h3')!;
		expect(heading.textContent).toBe('哪里错了');
		expect(heading.className).not.toContain('sr-only');
		expect(conclusion.textContent).toContain('漏了什么');
		expect(target.querySelector('[data-discuss-continue]')).toBeFalsy();
	});

	it('renders a finished conclusion as an answer plus agreement / disagreement panels', async () => {
		const ask = runningAsk();
		Object.assign(ask, {
			status: 'done',
			turns: ask.turns.map((t) => ({ ...t, status: 'done', content: `${t.seat} 说完了`, startedAt: 1000, endedAt: 13000, usage: { completion_tokens: 1200 } })),
			conclusion: {
				status: 'done',
				model: 'm-b',
				name: 'claude-chat',
				content: '## 结论\n用 **Postgres**。\n## 共识\n- 要备份\n## 分歧\n- 是否需要 JSONB\n## 各方立场\n- **gpt-chat** — 支持',
				startedAt: 1,
				endedAt: 9001
			},
			illustration: { status: 'ready', url: '/api/v1/files/p1/content', model: 'gpt-image', template: '手绘万能图', startedAt: 1 }
		});
		api.getDiscussion.mockResolvedValue({ ...discussion(ask), title: '数据库选型', outcomes: { [ask.id]: { value: 'bad', at: 20000 } } });
		const target = await mount();
		await until(() => (target.querySelector('[data-discuss-answer]')?.textContent ?? '').includes('Postgres'));
		expect(target.querySelector('[data-discuss-title]')!.textContent).toBe('数据库选型');
		// 「后来怎么样」, noted weeks later, beside the conclusion it was about
		expect(target.querySelector('[data-discuss-conclusion]')!.textContent).toContain('后来：照做了，不理想');
		// 带去协作 (copy, 存笔记) stay in sight; the rest is behind 「更多」
		expect(target.querySelector('[data-discuss-copy-conclusion]')).toBeTruthy();
		for (const tucked of ['[data-discuss-to-chat]', '[data-make-card]', '[data-discuss-hermes]', '[data-halo-speak-button]'])
			expect(target.querySelector(`[data-discuss-conclusion] ${tucked}`), tucked).toBeFalsy();
		const more = target.querySelector('[data-discuss-more]') as HTMLElement;
		expect(more.getAttribute('aria-expanded')).toBe('false');
		more.click();
		await until(() => !!target.querySelector('[data-discuss-more-panel]'));
		expect(more.getAttribute('aria-expanded')).toBe('true');
		expect(target.querySelector('[data-make-card]')).toBeTruthy();
		const speakBtn = target.querySelector('[data-discuss-conclusion] [data-halo-speak-button]');
		expect(speakBtn?.className).toContain('max-md:min-h-10');
		expect(speakBtn?.className).toContain('[@media(hover:none)_and_(pointer:coarse)]:min-h-10');
		const kinds = [...target.querySelectorAll('.dc-section')].map((el: any) => el.getAttribute('data-kind'));
		expect(kinds).toEqual(['agree', 'disagree', 'positions']);
		// 结论配图 above the answer, the conclusion's text untouched
		expect(target.querySelector('[data-discuss-conclusion] [data-mode-picture="ready"] img')!.getAttribute('src')).toBe('/api/v1/files/p1/content');
		expect(target.querySelector('[data-discuss-answer] img')).toBeFalsy();
		// a click previews it in place (the file link itself would download it)
		(target.querySelector('[data-mode-picture-open]') as any).click();
		await until(() => !!document.querySelector('.modal img'));
		expect(document.querySelector('.modal img')!.getAttribute('src')).toBe('/api/v1/files/p1/content');
		expect(target.querySelector('[data-discuss-status]')!.getAttribute('data-discuss-status')).toBe('done');
		// the conclusion comes first; what was said is one line under it, a click away
		const html = target.innerHTML;
		expect(html.indexOf('data-discuss-conclusion="done"')).toBeLessThan(html.indexOf('data-discuss-unfold'));
		expect(target.querySelector('[data-discuss-turn]')).toBeFalsy();
		expect(target.querySelector('[data-discuss-unfold]')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('看讨论过程：1 轮 · 2 段发言');
		(target.querySelector('[data-discuss-unfold]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-discuss-turn="r1-s1"]'));
		expect(target.querySelector('[data-discuss-turn="r1-s1"]')!.textContent).toContain('12s · 1.2k tokens');
		expect(target.querySelector('[data-discuss-input]')!.getAttribute('placeholder')).toContain('追问');
		expect(target.querySelector('[data-discuss-continue]')).toBeTruthy();
		expect(target.querySelector('[data-discuss-conclude]')).toBeFalsy();

		// hand-off to Hermes: an editable message, sent only on confirm
		(target.querySelector('[data-discuss-hermes]') as any).click();
		await until(() => !!document.querySelector('[data-discuss-send-hermes]'));
		expect(nav.goto).not.toHaveBeenCalled();
		(document.querySelector('[data-discuss-send-hermes]') as any).click();
		await until(() => nav.goto.mock.calls.length > 0);
		const url = nav.goto.mock.calls[0][0] as string;
		expect(url.startsWith('/?models=m-h&q=')).toBe(true);
		expect(decodeURIComponent(url.split('&q=')[1])).toContain('用 **Postgres**');
	}, 90000);

	it('shows each seat\'s stance, why the rounds changed and the participants\' check of the conclusion', async () => {
		const ask = runningAsk();
		const done = (id: string, round: number, seat: string, stance?: any) => ({ id, round, seat, status: 'done', content: `${seat} 第 ${round} 轮`, stance });
		Object.assign(ask, {
			status: 'done',
			rounds: 2,
			adapt: { kind: 'early', round: 2, planned: 3 },
			turns: [
				done('r1-s1', 1, 's1'),
				done('r1-s2', 1, 's2'),
				done('r2-s1', 2, 's1', { kind: 'agree', text: '用 Postgres' }),
				done('r2-s2', 2, 's2', { kind: 'partial', text: '备份另说' })
			],
			conclusion: {
				status: 'done',
				model: 'm-b',
				name: 'claude-chat',
				content: '## 结论\n用 **Postgres**。\n## 共识\n- 要备份\n## 参与者复核\n- **gpt-chat**：我说的是 15 版',
				startedAt: 1,
				endedAt: 9001
			},
			signoff: {
				status: 'done',
				items: [
					{ seat: 's1', name: 'gpt-chat', status: 'objection', text: '我说的是 15 版' },
					{ seat: 's2', name: 'claude-chat', status: 'ok', text: '' }
				]
			}
		});
		api.getDiscussion.mockResolvedValue({ ...discussion(ask), title: '数据库选型' });
		const target = await mount();
		await until(() => (target.querySelector('[data-discuss-answer]')?.textContent ?? '').includes('Postgres'));
		const expand = target.querySelector('[data-discuss-unfold]') as any;
		if (expand) {
			expand.click();
			await until(() => !!target.querySelector('[data-discuss-turn="r2-s1"]'));
		}
		expect(target.querySelector('[data-discuss-turn="r2-s1"] [data-discuss-stance="agree"]')!.textContent).toBe('同意');
		expect(target.querySelector('[data-discuss-turn="r2-s2"] [data-discuss-stance="partial"]')!.textContent).toBe('有保留');
		expect(target.querySelector('[data-discuss-turn="r1-s1"] [data-discuss-stance]')).toBeFalsy();
		expect(target.querySelector('[data-discuss-adapt="early"]')!.textContent).toContain('提前收尾（原定 3 轮）');
		const kinds = [...target.querySelectorAll('.dc-section')].map((el: any) => el.getAttribute('data-kind'));
		expect(kinds).toEqual(['agree', 'check']);
		expect(target.querySelector('[data-discuss-conclusion]')!.textContent).toContain('1 位参与者提了异议');
	}, 90000);

	it('a conclusion whose picture is still being drawn says so in the header and on the card', async () => {
		const ask = runningAsk();
		Object.assign(ask, {
			status: 'done',
			turns: ask.turns.map((t) => ({ ...t, status: 'done', content: `${t.seat} 说完了`, startedAt: 1000, endedAt: 13000 })),
			conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n用 **Postgres**。', startedAt: 1, endedAt: 9001 },
			illustration: { status: 'generating', step: 'condense', template: '手绘万能图', startedAt: Date.now() - 5000 }
		});
		api.getDiscussion.mockResolvedValue({ ...discussion(ask), title: '数据库选型' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-mode-picture="generating"]'));
		expect(target.querySelector('[data-discuss-status]')!.getAttribute('data-discuss-status')).toBe('drawing');
		expect((target.querySelector('[data-discuss-status]')!.textContent ?? '').trim()).toBe('已有结论 · 配图中');
		expect(target.querySelector('[data-discuss-conclusion]')!.textContent).toContain('正在配图…');
		expect(target.querySelector('[data-mode-picture]')!.textContent).toContain('在提炼图上的要点');
	}, 90000);

	it('interjects while running, stops, and asks a follow-up when settled', async () => {
		api.getDiscussion.mockResolvedValue(discussion(runningAsk()));
		api.interjectDiscussion.mockResolvedValue({ ok: true });
		const stopped = runningAsk();
		Object.assign(stopped, {
			status: 'stopped',
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '观点' },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'stopped', content: '半' }
			]
		});
		api.stopDiscussion.mockResolvedValue({ ...discussion(stopped), stopped: true });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-input]'));
		const input = target.querySelector('[data-discuss-input]') as any;
		input.value = '预算只有 100 元';
		input.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(10);
		submit(target);
		await until(() => api.interjectDiscussion.mock.calls.length === 1);
		expect(api.interjectDiscussion.mock.calls[0].slice(1)).toEqual(['chat1', '预算只有 100 元', 'ask1', 'worker1']);

		await until(() => toasts.success.mock.calls.some((c: any[]) => String(c[0]).startsWith('已插话')));
		await sleep(20);
		target.querySelector<HTMLButtonElement>('[data-discuss-stop]')!.click();
		await until(() => !!target.querySelector('[data-discuss-conclude]'));
		expect(target.querySelector('[data-discuss-status]')!.getAttribute('data-discuss-status')).toBe('stopped');
		expect(target.querySelector('[data-discuss-stop]')).toBeFalsy();

		const follow = runningAsk();
		Object.assign(follow, { id: 'ask2', question: '那备份呢？' });
		api.askDiscussion.mockResolvedValue({ ...discussion(stopped), asks: [stopped, follow], running: true });
		const box = target.querySelector('[data-discuss-input]') as any;
		box.value = '那备份呢？';
		box.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(10);
		submit(target);
		await until(() => target.querySelectorAll('[data-discuss-ask]').length === 2);
		expect(api.askDiscussion.mock.calls[0].slice(1, 3)).toEqual(['chat1', '那备份呢？']);
		expect(target.textContent).toContain('追问 1');
	}, 90000);
	it('举牌: one press under a turn goes to the next round, and is looked back on after the conclusion', async () => {
		const first = { id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '用 Postgres，省心。' };
		const ask = { ...runningAsk(), turns: [first, { id: 'r1-s2', round: 1, seat: 's2', status: 'streaming', content: '才写' }] };
		api.getDiscussion.mockResolvedValue(discussion(ask));
		stores.user.set({ id: 'u1', role: 'user' });
		const note = { text: '对 gpt-chat 第 1 轮的发言：没说服我。', afterRound: 1, at: 1, turnId: 'r1-s1', card: 'doubt' };
		api.interjectDiscussion.mockResolvedValue({ ok: true, interjections: [note] });
		const target = await mount();
		const card = (id: string, kind: string) => target.querySelector(`[data-discuss-turn="${id}"] [data-discuss-raise="${kind}"]`);
		await until(() => !!card('r1-s1', 'doubt'));
		// two lines in, nobody can judge it yet
		expect(card('r1-s2', 'doubt')).toBeFalsy();
		card('r1-s1', 'doubt').click();
		await until(() => card('r1-s1', 'doubt').getAttribute('aria-pressed') === 'true');
		expect(api.interjectDiscussion.mock.calls[0].slice(1)).toEqual([
			'chat1', '对 gpt-chat 第 1 轮的发言：没说服我。请在下一轮先回应这一点，给出依据，或者改口。', 'ask1', 'worker1', { turnId: 'r1-s1', card: 'doubt' }
		]);
		expect(toasts.info.mock.calls[0][0]).toContain('会多用一轮的额度');
		expect(target.querySelector('[data-discuss-raised]').textContent).toContain('已交给下一轮');
		expect(card('r1-s1', 'source').disabled).toBe(false);
		expect(target.textContent).toContain('你举牌');
		// the third card tells nobody
		(target.querySelector('[data-discuss-catch="r1-s1"]') as any).click();
		await until(() => target.querySelector('[data-discuss-catch="r1-s1"]')?.getAttribute('aria-pressed') === 'true');
		expect(api.interjectDiscussion).toHaveBeenCalledTimes(1);
		// the moderator is writing: no more cards, the raised one stays
		emit({ askId: 'ask1', kind: 'state', ask: { ...ask, status: 'concluding', round: 2, interjections: [note], turns: [first, { ...first, id: 'r2-s1', round: 2, content: '依据是它的事务。' }] } });
		await until(() => !card('r1-s1', 'source'));
		expect(card('r1-s1', 'doubt').disabled).toBe(true);
		expect(target.querySelector('[data-discuss-cards]')).toBeFalsy();
		emit({
			askId: 'ask1', kind: 'state',
			ask: { ...ask, status: 'done', endedAt: Date.now(), round: 2, interjections: [note], turns: [first, { ...first, id: 'r2-s1', round: 2, content: '依据是它的事务。' }], conclusion: { status: 'done', content: '## 结论\n用 Postgres', model: 'm-b', name: 'claude-chat' } }
		});
		await until(() => !!target.querySelector('[data-discuss-cards] button'));
		const review = target.querySelector('[data-discuss-cards]');
		expect(review.textContent).toContain('你举了 2 次牌');
		review.querySelector('button').click();
		await until(() => review.textContent.includes('依据是它的事务'));
		expect(review.textContent).toContain('gpt-chat 第 1 轮');
		expect(review.querySelector('[data-discuss-quote="r1-s1"]')?.textContent).toContain('你说「说得好」 · 结论里没找到');
		(Array.from(review.querySelectorAll('.say button')) as HTMLElement[])[0].click();
		await until(() => review.textContent.includes('+40'));
		expect(review.textContent).toContain('1 次说服你了');
		// changing one's mind pays nothing more
		(Array.from(review.querySelectorAll('.say button')) as HTMLElement[])[1].click();
		await sleep(40);
		expect(review.textContent).toContain('0 次说服你了');
		const { get } = await import('svelte/store');
		const { coinsOf, save } = await import('$lib/components/orbit/save');
		expect(coinsOf(get(save))).toBe(40);
		stores.user.set(undefined);
	});

	it('举牌 too late goes into the follow-up box, and 各自回答 has no cards', async () => {
		const spoken = { id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '用 Postgres，省心。' };
		api.getDiscussion.mockResolvedValue(discussion({ ...runningAsk(), rounds: 1, turns: [spoken] }));
		api.interjectDiscussion.mockRejectedValueOnce({ status: 409, message: '主持人正在总结；结束后可以追问' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-raise="source"]'));
		target.querySelector('[data-discuss-raise="source"]').click();
		await until(() => target.querySelector('[data-discuss-input]').value !== '');
		expect(target.querySelector('[data-discuss-input]').value).toBe('对 gpt-chat 第 1 轮的发言：要出处。请说清关键说法有没有来源。');
		expect(api.askDiscussion).not.toHaveBeenCalled();
		app.$destroy();
		app = null;
		api.getDiscussion.mockResolvedValue(discussion({ ...runningAsk(), mode: 'compare', rounds: 1, turns: [spoken] }));
		const other = await mount();
		await until(() => !!other.querySelector('[data-discuss-turn="r1-s1"]'));
		expect(other.querySelector('[data-discuss-raise]')).toBeFalsy();
	});

	describe('蒙眼挑', () => {
		const turn = (seat: string, content: string, more: object = {}) => ({
			id: `r1-${seat}`, round: 1, seat, status: 'done', content, startedAt: 1000, endedAt: seat === 's1' ? 8000 : 31000, usage: { completion_tokens: seat === 's1' ? 777 : 1234 }, ...more
		});
		const done = (more: object = {}) => ({
			...runningAsk(), blind: true, mode: 'compare', rounds: 1, status: 'done', endedAt: Date.now(),
			turns: [turn('s1', '用 Postgres。'), turn('s2', '用 MongoDB。')],
			conclusion: { status: 'done', content: '## 结论\n听 claude-chat 的', model: 'm-b', name: 'claude-chat', best: 's2' },
			...more
		});
		const open = async (ask: object, more: object = {}) => {
			api.getDiscussion.mockResolvedValue({ ...discussion(ask as ReturnType<typeof runningAsk>), ...more });
			stores.user.set({ id: 'u1', role: 'user' });
			const target = await mount();
			await until(() => !!target.querySelector('[data-discuss-turn="r1-s1"]'));
			return target;
		};
		const html = () => document.body.innerHTML;
		afterEach(() => {
			stores.user.set(undefined);
			stores.settings.set({});
		});

		it('shows no name, time or conclusion before a pick, then says who wrote it and what the moderator thought', async () => {
			api.pickDiscussionAnswer.mockImplementation(async (_t: string, _c: string, _a: string, pick: string) => ({ pick, at: Date.now() }));
			const target = await open(done());
			expect(html()).not.toMatch(/gpt-chat|claude-chat|怀疑派|"m-[ab]"|777|1234|\b7s|30s|听 /);
			const letters = (Array.from(target.querySelectorAll('[data-discuss-turn] header')) as HTMLElement[]).map((h) => h.textContent!.trim());
			expect(letters).toEqual(['甲', '乙']);
			expect(target.querySelector('[data-discuss-blind]').getAttribute('data-discuss-blind')).toBe('ready');
			expect(target.textContent).toContain('结论已经写好，挑完就能看');
			target.querySelector('[data-discuss-pick="s1"]').click();
			await until(() => html().includes('你挑的是 gpt-chat 写的'));
			expect(api.pickDiscussionAnswer.mock.calls[0].slice(1)).toEqual(['chat1', 'ask1', 's1']);
			const vote = target.querySelector('[data-halo-blind-vote]').textContent.replace(/\s+/g, ' ');
			expect(vote).toContain('主持人更看好 claude-chat');
			expect(vote).toMatch(/[甲乙] gpt-chat/);
			expect(vote).toContain('+30');
			// nothing folded away under one's finger
			expect(target.querySelector('[data-discuss-turn="r1-s1"] [data-discuss-picked]')).toBeTruthy();
			expect(target.querySelector('[data-discuss-conclusion="done"]').textContent).toContain('听 claude-chat 的');
			expect(target.querySelector('[data-discuss-pick]')).toBeFalsy();
			const { get } = await import('svelte/store');
			const { save } = await import('$lib/components/orbit/save');
			const { tasteOf } = await import('$lib/components/orbit/blind');
			expect([tasteOf(get(save), 'd', 'm-a'), tasteOf(get(save), 'd', 'm-b')]).toEqual([{ shown: 1, won: 1 }, { shown: 1, won: 0 }]);
		});
		it('waits for every answer, and the names can be asked for at any time', async () => {
			api.pickDiscussionAnswer.mockRejectedValue(new Error('offline'));
			const target = await open(done({ status: 'running', endedAt: null, conclusion: { status: 'waiting', content: '', model: 'm-b', name: 'claude-chat' }, turns: [turn('s1', '用 Postgres。'), turn('s2', '才写', { status: 'streaming', endedAt: null })] }));
			expect(target.querySelector('[data-discuss-blind]').getAttribute('data-discuss-blind')).toBe('waiting');
			expect(target.querySelector('[data-discuss-pick]')).toBeFalsy();
			expect(html()).not.toMatch(/gpt-chat|claude-chat/);
			target.querySelector('[data-discuss-blind-peek]').click();
			// not kept on the server, but never in the way
			await until(() => html().includes('gpt-chat'));
			expect(toasts.warning.mock.calls[0][0]).toContain('没存上');
			expect(target.querySelector('[data-halo-blind-vote]')).toBeFalsy();
		});
		it('covers nothing that was picked on another device, that cannot be picked, or with 游戏点缀 off', async () => {
			const names = async (ask: object, more: object = {}) => {
				await open(ask, more);
				const shown = html().includes('gpt-chat') && !document.querySelector('[data-discuss-blind]');
				app.$destroy();
				app = null;
				document.body.innerHTML = '';
				return shown;
			};
			const running = { ...done(), conclusion: { status: 'done', content: '## 结论\n好', model: 'm-b', name: 'claude-chat' }, status: 'error' };
			expect(await names(running, { picks: { ask1: { pick: 'peek', at: Date.now() } } })).toBe(true);
			expect(await names({ ...running, turns: [turn('s1', '用 Postgres。'), turn('s2', '', { status: 'error' })] })).toBe(true);
			stores.settings.set({ playLayer: false });
			expect(await names(running)).toBe(true);
			stores.settings.set({});
			expect(await names(running)).toBe(false);
			expect(await names({ ...running, blind: undefined })).toBe(true);
		});
	});

	it('独立评审 says who A and B are and puts the scores in one place, but not while the names are covered', async () => {
		const turn = (round: number, seat: string, content: string, more: object = {}) => ({ id: `r${round}-${seat}`, round, seat, status: 'done', content, ...more });
		const ask = {
			...runningAsk(), mode: 'review', status: 'done', endedAt: Date.now(),
			turns: [turn(1, 's1', '用 Postgres。'), turn(1, 's2', '用 MongoDB。'), turn(2, 's1', 'A 漏了备份。', { scores: { s2: 6 } }), turn(2, 's2', 'A 说得对。', { scores: { s1: 9 } })],
			conclusion: { status: 'done', content: '## 结论\n好', model: 'm-b', name: 'claude-chat' }
		};
		api.getDiscussion.mockResolvedValue(discussion(ask as unknown as ReturnType<typeof runningAsk>));
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-scores]'));
		const rows = (Array.from(target.querySelectorAll('[data-discuss-scores] li')) as HTMLElement[]).map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
		expect(rows).toEqual(['gpt-chat 9 claude-chat 给 9', 'claude-chat 6 gpt-chat 给 6']);
		target.querySelector('[data-discuss-unfold]').click();
		await until(() => !!target.querySelector('[data-discuss-turn="r2-s1"]'));
		expect(target.querySelector('[data-discuss-turn="r2-s1"] [data-discuss-aliases]').textContent).toBe('这里的 A 是 claude-chat');
		expect(target.querySelector('[data-discuss-turn="r1-s1"] [data-discuss-aliases]')).toBeFalsy();
		app.$destroy();
		app = null;
		document.body.innerHTML = '';
		api.getDiscussion.mockResolvedValue(discussion({ ...ask, blind: true } as unknown as ReturnType<typeof runningAsk>));
		const covered = await mount();
		await until(() => !!covered.querySelector('[data-discuss-blind]'));
		expect(covered.querySelector('[data-discuss-scores]')).toBeFalsy();
		expect(document.body.innerHTML).not.toMatch(/gpt-chat|claude-chat/);
	});

	it('正反辩论 asks where one stands before it and after it, and says who changed one\'s mind', async () => {
		const sided = [{ ...seats[0], role: '正方' }, { ...seats[1], role: '反方' }];
		const turn = (round: number, seat: string) => ({ id: `r${round}-${seat}`, round, seat, status: 'done', content: '说过了' });
		const running = { ...runningAsk(), mode: 'debate', rounds: 2, seats: sided, turns: [turn(1, 's1'), turn(1, 's2')] };
		const note: Record<string, unknown> = { at: Date.now() };
		api.keepDiscussionSide.mockImplementation(async (_t: string, _c: string, _a: string, when: string, side: string, by?: string) => ({ ...Object.assign(note, { [when]: side }, by ? { by } : {}) }));
		stores.user.set({ id: 'u1', role: 'user' });
		try {
			api.getDiscussion.mockResolvedValue(discussion(running as unknown as ReturnType<typeof runningAsk>));
			const target = await mount();
			await until(() => !!target.querySelector('[data-halo-side="before"]'));
			target.querySelector('[data-halo-side-pick="pro"]').click();
			await until(() => !!target.querySelector('[data-halo-side="wait"]'));
			expect(target.querySelector('[data-halo-side-pick="pro"]').getAttribute('aria-pressed')).toBe('true');
			app.$destroy();
			app = null;
			document.body.innerHTML = '';
			const over = { ...running, status: 'done', endedAt: Date.now(), conclusion: { status: 'done', content: '## 结论\n好', model: 'm-b', name: 'claude-chat', winner: 'con' } };
			api.getDiscussion.mockResolvedValue({ ...discussion(over as unknown as ReturnType<typeof runningAsk>), sides: { ask1: { ...note } } });
			const later = await mount();
			await until(() => !!later.querySelector('[data-halo-side="after"]'));
			expect(later.querySelector('[data-discuss-winner]').textContent).toBe('反方更有道理');
			later.querySelector('[data-halo-side-pick="con"]').click();
			await until(() => !!later.querySelector('[data-halo-side="who"]'));
			later.querySelector('[data-halo-side-by="s2"]').click();
			await until(() => !!later.querySelector('[data-halo-side="done"]'));
			const said = later.querySelector('[data-halo-side]').textContent.replace(/\s+/g, ' ');
			expect(said).toContain('你从「偏正方」变成「偏反方」，是 claude-chat 说动的');
			expect(said).toContain('主持人判反方更有道理');
			expect(said).toContain('+30');
			app.$destroy();
			app = null;
			document.body.innerHTML = '';
			// the verdict is no game: it stays when the play layer is off
			stores.settings.set({ playLayer: false });
			const plain = await mount();
			await until(() => !!plain.querySelector('[data-discuss-winner]'));
			expect(plain.querySelector('[data-halo-side]')).toBeFalsy();
		} finally {
			stores.user.set(undefined);
			stores.settings.set({});
		}
	});

	it('retains an interjection draft when another device advanced the question', async () => {
		const old = runningAsk();
		const newer = { ...old, id: 'ask2', executionId: 'worker2' };
		api.getDiscussion.mockResolvedValueOnce(discussion(old)).mockResolvedValue(discussion(newer));
		api.interjectDiscussion.mockRejectedValueOnce({ status: 409, message: '讨论已变化' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-input]'));
		const input = target.querySelector<HTMLTextAreaElement>('[data-discuss-input]')!;
		input.value = '给原问题的一条补充';
		input.dispatchEvent(new Event('input'));
		submit(target);
		await until(() => api.getDiscussion.mock.calls.length >= 2);
		expect(api.interjectDiscussion.mock.calls).toEqual([['t', 'chat1', '给原问题的一条补充', old.id, old.executionId]]);
		expect(input.value).toBe('给原问题的一条补充');
		expect(toasts.success).not.toHaveBeenCalled();
	});
	it('keeps a 409 follow-up draft and never resubmits it as an interjection', async () => {
		const first = { ...runningAsk(), status: 'done' };
		api.getDiscussion.mockResolvedValueOnce(discussion(first)).mockResolvedValue({
			...discussion(first), running: true, asks: [first, { ...runningAsk(), id: 'other-tab' }]
		});
		api.askDiscussion.mockRejectedValue({ status: 409, message: '讨论已有新的追问' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-input]'));
		const box = target.querySelector<HTMLTextAreaElement>('[data-discuss-input]')!;
		box.value = '我自己的追问';
		box.dispatchEvent(new Event('input'));
		submit(target);
		await until(() => target.querySelectorAll('[data-discuss-ask]').length === 2);
		expect(api.askDiscussion).toHaveBeenCalledWith('t', 'chat1', '我自己的追问', undefined, first.id);
		expect(box.value).toBe('我自己的追问');
		expect(target.querySelector('[data-discuss-send]')!.hasAttribute('disabled')).toBe(true);
		submit(target);
		expect(api.interjectDiscussion).not.toHaveBeenCalled();
	});

	it('each question has its console: earlier ones folded to the rail, the latest with its controls', async () => {
		const first = {
			...runningAsk(),
			id: 'ask0',
			status: 'done',
			turns: runningAsk().turns.map((t) => ({ ...t, status: 'done', content: `${t.seat} 说完了` })),
			conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n用 Postgres。' }
		};
		const second = { ...runningAsk(), id: 'ask1', question: '那备份呢？' };
		api.getDiscussion.mockResolvedValue({ ...discussion(second), asks: [first, second] });
		const halted = {
			...second,
			status: 'stopped',
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '先做全量备份' },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'stopped', content: '半' }
			]
		};
		api.stopDiscussion.mockResolvedValue({ ...discussion(halted), asks: [first, halted] });
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-console]').length === 2);
		const older = target.querySelector('[data-discuss-console="ask0"]')!;
		const latest = target.querySelector('[data-discuss-console="ask1"]')!;
		// the earlier question: its head and the rail's summary, unfolded on request
		expect(older.getAttribute('data-sc-compact')).toBe('true');
		expect(older.querySelector('[data-cell]')).toBeFalsy();
		expect(older.querySelector('[data-discuss-seat-chip]')).toBeFalsy();
		expect(older.querySelector('[data-discuss-status]')).toBeFalsy();
		(older.querySelector('[data-discuss-console-toggle]') as any).click();
		await until(() => !older.getAttribute('data-sc-compact'));
		expect(older.querySelector('[data-discuss-seat-chip="s1"]')).toBeTruthy();
		// the latest: the rail the page did not have, its status, and stop where its card has it
		expect(latest.querySelector('[data-step="talk"]')!.getAttribute('data-state')).toBe('active');
		expect(latest.querySelector('[data-discuss-status]')!.getAttribute('data-discuss-status')).toBe('running');
		expect((latest.querySelector('[data-discuss-now]')!.textContent ?? '').trim()).toBe('gpt-chat、claude-chat 在发言');
		expect(latest.querySelector('[data-sc-eyebrow]')!.textContent).toContain('追问 1');
		(latest.querySelector('[data-discuss-console-stop]') as any).click();
		await until(() => api.stopDiscussion.mock.calls.length === 1);
		await until(() => !!latest.querySelector('[data-discuss-conclude-inline]'));
		expect(latest.querySelector('[data-step="talk"]')!.getAttribute('data-state')).toBe('stopped');
		expect(latest.querySelector('[data-discuss-resume-inline]')!.textContent).toContain('从停下的地方继续');
	}, 90000);

	it('carries the conclusion on: into a new chat (not sent) or to a team with it as background', async () => {
		const ask = runningAsk();
		Object.assign(ask, {
			status: 'done',
			research: { status: 'done', queries: ['q'], sources: [{ n: 1, title: 'PG 文档', url: 'https://www.postgresql.org/docs/', excerpt: '…' }, { n: 2, title: '未采用', url: 'https://unused.example/', excerpt: '' }] },
			notes: [{ n: 1, title: '选型', path: '项目/选型.md', excerpt: '工作笔记', verificationStatus: 'ai_draft' }],
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '选 Postgres' },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'done', content: '同意' }
			],
			conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n用 Postgres [1]。参见《选型》。' }
		});
		api.getDiscussion.mockResolvedValue({ ...discussion(ask), title: '数据库选型' });
		stores.config.set({ hermes_agent_model_ids: ['hermes-agent'], features: { enable_agent_teams: true } } as never);
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-next]'));
		expect(target.querySelector('[data-discuss-to-team]')).toBeTruthy();
		(target.querySelector('[data-discuss-more]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-discuss-to-chat]'));
		expect(target.querySelector('[data-discuss-next]')!.textContent).toContain('带去新对话');
		expect(target.querySelector('[data-discuss-hermes]')).toBeTruthy();

		target.querySelector<HTMLButtonElement>('[data-discuss-to-chat]')!.click();
		expect(nav.goto).toHaveBeenLastCalledWith('/');
		const toChat = JSON.parse(sessionStorage.getItem('halo.handoff')!);
		expect(toChat.to).toBe('chat');
		expect(toChat.text).toContain('问题：小团队的内部工具用 Postgres 还是 MongoDB？');
		expect(toChat.text).toContain('用 Postgres [1]。');
		expect(toChat.send).toBe(false);
		expect(toChat.text).toContain('[1] PG 文档 https://www.postgresql.org/docs/');
		expect(toChat.text).not.toContain('unused.example');
		expect(toChat.text).toContain('《选型》 · AI 整理 · 待核实');
		expect(target.querySelector('[data-vault-review]')?.textContent).toBe('AI 整理 · 待核实');

		target.querySelector<HTMLButtonElement>('[data-discuss-to-answer]')!.click();
		expect(nav.goto).toHaveBeenLastCalledWith('/answer');
		const toAnswer = JSON.parse(sessionStorage.getItem('halo.handoff')!);
		expect(toAnswer).toMatchObject({ to: 'answer', send: false, text: ask.question });
		expect(toAnswer.context).toContain('[1] PG 文档 https://www.postgresql.org/docs/');
		expect(toAnswer.context).not.toContain('unused.example');
		expect(toAnswer.context).toContain('《选型》 · AI 整理 · 待核实');
		expect(toChat.from).toEqual({ kind: 'discuss', id: 'chat1', title: '数据库选型' });

		target.querySelector<HTMLButtonElement>('[data-discuss-to-team]')!.click();
		expect(nav.goto).toHaveBeenLastCalledWith('/teams');
		const toTeam = JSON.parse(sessionStorage.getItem('halo.handoff')!);
		expect(toTeam).toMatchObject({ to: 'teams', text: '按讨论结论去做：小团队的内部工具用 Postgres 还是 MongoDB？' });
		expect(toTeam.context).toContain('讨论结论：\n## 结论\n用 Postgres [1]。');
		expect(toTeam.context).toContain('[1] PG 文档 https://www.postgresql.org/docs/');
		expect(toTeam.context).not.toContain('unused.example');
		expect(toTeam.context).toContain('《选型》 · AI 整理 · 待核实 · 项目/选型.md');
		expect(toTeam.send).toBe(false);
		sessionStorage.removeItem('halo.handoff');
		const navigations = nav.goto.mock.calls.length;
		vi.stubGlobal('sessionStorage', {setItem() { throw new Error('private storage blocked'); }});
		try {
			(target.querySelector('[data-discuss-to-team]') as HTMLButtonElement).click();
			await until(() => !!target.querySelector('[data-unsent-handoff]'));
			expect(nav.goto.mock.calls.length).toBe(navigations);
			expect((target.querySelector('[data-unsent-handoff] textarea') as HTMLTextAreaElement).value).toContain('Postgres');
		} finally { vi.unstubAllGlobals(); }

	}, 90000);

	it('shows a rate-limited call waiting to be made again, a stand-in moderator, and resumes a failed question', async () => {
		const ask = runningAsk();
		Object.assign(ask, {
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'streaming', content: '' },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'streaming', content: '' }
			]
		});
		api.getDiscussion.mockResolvedValue(discussion(ask));
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-turn]').length === 2);
		emit({
			kind: 'turn',
			chatId: 'chat1',
			askId: 'ask1',
			v: 2,
			turn: { id: 'r1-s1', status: 'waiting', retry: { n: 1, of: 3, reason: '限流', until: Date.now() + 20000 } }
		});
		await until(() => !!target.querySelector('[data-discuss-retry-wait="r1-s1"]'));
		expect(target.querySelector('[data-discuss-turn="r1-s1"]')!.textContent).toMatch(/限流，\d+ 秒后重试（1\/3）/);
		app.$destroy();
		document.body.innerHTML = '';

		// the moderator stayed rate-limited: a seat wrote the conclusion
		const done = runningAsk();
		Object.assign(done, {
			status: 'done',
			turns: done.turns.map((t) => ({ ...t, status: 'done', content: `${t.seat} 说完了` })),
			conclusion: {
				status: 'done',
				model: 'm-a',
				name: 'gpt-chat',
				content: '## 结论\n照常去。',
				standIn: { for: 'claude-chat', reason: '限流' }
			}
		});
		api.getDiscussion.mockResolvedValue(discussion(done));
		const second = await mount();
		await until(() => !!second.querySelector('[data-discuss-stand-in]'));
		expect(second.querySelector('[data-answer-attribution]')!.textContent).toContain('代写结论 · gpt-chat');
		expect(second.querySelector('[data-discuss-stand-in]')!.textContent).toContain('主持人 claude-chat 暂时写不了（限流），由 gpt-chat 代写');
		expect(second.querySelector('[data-discuss-resume]')).toBeFalsy();
		app.$destroy();
		document.body.innerHTML = '';

		// every try failed: the step can be restarted from where it broke
		const failed = runningAsk();
		Object.assign(failed, {
			status: 'error',
			error: 'exceeded token rate limit',
			turns: failed.turns.map((t) => ({ ...t, status: 'done', content: `${t.seat} 说完了` })),
			conclusion: { status: 'error', model: 'm-b', name: 'claude-chat', content: '', error: 'exceeded token rate limit' }
		});
		api.getDiscussion.mockResolvedValue(discussion(failed));
		api.resumeDiscussion.mockResolvedValue(discussion({ ...failed, status: 'concluding' }));
		const third = await mount();
		await until(() => !!third.querySelector('[data-discuss-resume]'));
		expect(third.querySelector('[data-discuss-resume]')!.textContent).toContain('从出错处继续');
		expect(third.querySelector('[data-discuss-failure="error"]')).toBeTruthy();
		// why it ended: the console's read-out, as on its card in a chat
		expect(third.querySelector('[data-discuss-now]')!.textContent).toContain('exceeded token rate limit');
		expect(third.querySelector('[data-discuss-rewrite]')).toBeTruthy();
		expect(third.querySelector('[data-discuss-conclusion="error"] .dc-skeleton')).toBeFalsy();
		(third.querySelector('[data-discuss-resume-inline]') as HTMLButtonElement).click();
		await until(() => api.resumeDiscussion.mock.calls.length === 1);
		expect(api.resumeDiscussion.mock.calls[0].slice(1)).toEqual(['chat1', failed.id, failed.executionId]);
	}, 90000);

	it('renders live research progress and partial-completion note in the room', async () => {
		const searching = {
			...runningAsk(),
			turns: [],
			round: 0,
			matching: { status: 'running' },
			research: {
				status: 'running',
				queries: ['postgres vs mongodb 2026'],
				found: 4,
				sources: [],
				startedAt: Date.now()
			}
		};
		api.getDiscussion.mockResolvedValue(discussion(searching));
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-research="running"]'));
		expect(target.querySelector('[data-discuss-research="running"]')!.textContent).toContain('已找到 4 篇');
		expect(target.querySelector('[data-discuss-research="running"]')!.textContent).toContain('postgres vs mongodb 2026');
		expect(target.querySelector('[data-step="research"]')!.textContent).toContain('已找到 4 篇');

		const finished = {
			...runningAsk(),
			status: 'done',
			research: {
				status: 'done',
				queries: ['postgres vs mongodb 2026'],
				found: 4,
				note: '1 个搜索词超时，已用查到的资料',
				sources: [{ n: 1, title: 'PostgreSQL 文档', url: 'https://www.postgresql.org/docs/', excerpt: '关系型数据库…' }]
			},
			turns: runningAsk().turns.map((t) => ({ ...t, status: 'done', content: `${t.seat} 发言` })),
			conclusion: { status: 'done', model: 'm-b', name: 'claude-chat', content: '## 结论\n用 Postgres [1]。' }
		};
		emit({ kind: 'state', chatId: 'chat1', askId: 'ask1', v: 2, ask: finished });
		await until(() => !!target.querySelector('[data-discuss-research-note]'));
		expect(target.querySelector('[data-discuss-research-note]')!.textContent).toBe('1 个搜索词超时，已用查到的资料');
		expect(target.querySelector('[data-step="research"]')!.textContent).toContain('1 个来源 · 部分未查完');
	}, 90000);
});

it('archives only this round’s actual citations with an 8000 character question', async () => {
	const source = {
		...runningAsk(), id: 'selected', question: '问'.repeat(8000), status: 'done',
		research: { status: 'done', queries: [], sources: [{ n: 4, title: '原文', url: 'https://example.org/doc', excerpt: 'x' }] },
		notes: [{ n: 1, title: '选型', path: 'A/选型.md' }, { n: 2, title: '选型', path: 'B/选型.md' }],
		conclusion: { status: 'done', content: '使用 [4]。另参见《选型》。', model: 'm-b', name: 'm-b' }
	};
	api.getDiscussion.mockResolvedValue(discussion(source));
	let prior: unknown;
	stores.user.subscribe((u: unknown) => (prior = u))();
	const requests: Record<string, unknown>[] = [];
	const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
		if (!String(url).endsWith('/vault/save')) throw new Error('not a vault save');
		requests.push(JSON.parse(String(init?.body)));
		return new Response(JSON.stringify({ ok: true, archive_protocol: 3, path: 'test.md', label: '知识库', action: 'created' }));
	});
	try {
		stores.user.set({ id: 'admin', role: 'admin' });
		const target = await mount();
		const click = async (selector: string) => {
			await until(() => !!target.querySelector(selector), 6000);
			(target.querySelector(selector) as HTMLElement).click();
		};
		await click('[data-save-vault]');
		await click('[data-save-vault-cat="knowledge"]');
		await until(() => requests.length === 1);
		expect(requests[0]).toMatchObject({ question: source.question, source_id: 'chat1:selected', archive_protocol: 3,
			evidence: { web: [{ n: 4, title: '原文', url: 'https://example.org/doc' }], notes: [], omitted: true } });
	} finally {
		spy.mockRestore();
		stores.user.set(prior);
	}
}, 30000);

it('offers the identical downloadable Markdown when the full transcript cannot be copied', async () => {
	const ask = runningAsk();
	ask.status = 'stopped';
	ask.turns[0].content = '部分发言';
	ask.turns[0].status = 'stopped';
	api.getDiscussion.mockResolvedValue(discussion(ask));
	const target = await mount();
	await until(() => target.textContent?.includes('部分发言') === true);
	const old = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
	const writeText = vi.fn().mockRejectedValue(new Error('blocked'));
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
	let copiedBlob: Blob | undefined;
	const makeUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
		copiedBlob = blob as Blob;
		return 'blob:discussion';
	});
	const menu = async () => {
		target.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!.click();
		await until(() => !!target.querySelector('[role="menu"]'));
	};
	const item = (name: string) => Array.from(target.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(b => b.textContent === name)!;
	try {
		await menu(); item('复制整个讨论').click();
		await until(() => toasts.error.mock.calls.some(call => String(call[0]).includes('下载 Markdown')));
		expect(toasts.success).not.toHaveBeenCalledWith('已复制整个讨论（Markdown）');
		await menu(); item('下载 Markdown 文件').click();
		expect(makeUrl).toHaveBeenCalledOnce();
		expect(await copiedBlob!.text()).toBe(writeText.mock.calls[0][0]);
	} finally {
		makeUrl.mockRestore();
		if (old) Object.defineProperty(navigator, 'clipboard', old);
		else Reflect.deleteProperty(navigator, 'clipboard');
	}
});
