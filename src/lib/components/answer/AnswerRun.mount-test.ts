// 精答 run page: the relay of steps, the assistant introduced (new / upgraded, with its prompt
// and the undo), the answer streaming from the socket, retry, and the hand-offs afterwards.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/answer/chat1');

const api = vi.hoisted(() => ({
	getAnswer: vi.fn(),
	stopAnswer: vi.fn(),
	retryAnswer: vi.fn(),
	revertAnswerUpgrade: vi.fn(),
	deleteAnswer: vi.fn(),
	makeAnswerCard: vi.fn(),
	makeAnswerPicture: vi.fn(),
	reportBackAnswer: vi.fn(),
	getAnswerExcerpts: vi.fn(),
	keepAnswerCheck: vi.fn()
}));
vi.mock('$lib/apis/answers', () => api);
const orbit = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(), getOrbitToday: vi.fn() }));
vi.mock('$lib/apis/hermes', () => orbit);
const service = vi.hoisted(() => ({ refreshModels: vi.fn(async () => []) }));
vi.mock('$lib/services/models', () => service);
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

const routing = () => ({
	id: 'm1',
	executionId: 'worker1',
	userMessageId: 'u1',
	question: '租房合同里押金条款有什么风险？',
	lang: 'zh',
	status: 'routing',
	planner: { model: 'm-claude', name: 'claude-chat' },
	webAllowed: true,
	plan: { status: 'running', startedAt: Date.now() },
	assistant: null,
	research: null,
	answer: { status: 'waiting', content: '' },
	startedAt: Date.now()
});
const created = (over: any = {}) => ({
	...routing(),
	status: 'answering',
	plan: { status: 'done', action: 'create', reason: '合同问题需要律师视角', change: '能逐条审查合同风险', webSearch: false, note: '' },
	assistant: {
		id: 'answer-1',
		name: '合同审查',
		emoji: '⚖️',
		description: '逐条找合同风险',
		action: 'create',
		saved: true,
		baseName: 'deepseek-chat',
		system: '你是一名合同审查律师。'
	},
	answer: { status: 'streaming', content: '', startedAt: Date.now() },
	...over
});
const detail = (run: any, over: any = {}) => ({
	id: 'chat1',
	title: '新精答',
	folder_id: null,
	updated_at: 1,
	created_at: 1,
	run,
	running: true,
	followups: 0,
	messageId: 'm1',
	...over
});

let Run: any;
let app: any;
let stores: any;
let handlers: Record<string, ((e: any) => void)[]>;

const fakeSocket = () => ({
	connected: true,
	on: (name: string, fn: any) => (handlers[name] = [...(handlers[name] ?? []), fn]),
	off: (name: string, fn: any) => (handlers[name] = (handlers[name] ?? []).filter((f) => f !== fn))
});
const emit = (data: any, chat = 'chat1') =>
	(handlers['chat-events'] ?? []).forEach((fn) => fn({ chat_id: chat, message_id: 'm1', data: { type: 'answer', data } }));
const text = (target: any, sel: string) => (target.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ');

beforeAll(async () => {
	stores = await import('$lib/stores');
	Run = (await import('./AnswerRun.svelte')).default;
	await import('$lib/components/chat/Messages/Markdown.svelte');
}, 120000);

beforeEach(() => {
	handlers = {};
	Object.values(api).forEach((fn: any) => fn.mockReset());
	api.keepAnswerCheck.mockResolvedValue({});
	Object.values(toasts).forEach((fn: any) => fn.mockReset());
	service.refreshModels.mockClear();
	nav.goto.mockReset();
	orbit.getOrbitState.mockReset().mockResolvedValue({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
	orbit.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	stores.models.set([{ id: 'f.claude-chat', name: 'claude-chat', selection_id: 'm-claude' }]);
	stores.config.set({ features: { enable_agent_teams: true } } as any);
	stores.socket.set(fakeSocket() as any);
	stores.chatId.set('');
	sessionStorage.removeItem('halo.handoff');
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
	app = new Run({ target, props: { chatId: 'chat1' }, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	return target;
};

describe('AnswerRun', () => {
	it('keeps checking a pending stop even with a connected silent socket', async () => {
		api.getAnswer.mockResolvedValueOnce(detail(routing())).mockResolvedValue(detail({ ...routing(), status: 'done' }, { running: false }));
		api.stopAnswer.mockResolvedValue({ ...detail(routing()), stopped: false, stop_state: 'accepted' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-stop]'));
		target.querySelector<HTMLButtonElement>('[data-answer-stop]')!.click();
		await until(() => toasts.info.mock.calls.length > 0);
		expect(toasts.success).not.toHaveBeenCalledWith('已停止');
		expect(target.querySelector('[data-answer-status]')?.textContent).toContain('等待任务结束');
		await until(() => target.querySelector('[data-answer-status]')?.getAttribute('data-answer-status') === 'done', 6000);
		expect(api.stopAnswer).toHaveBeenCalledTimes(1);
		expect(api.stopAnswer.mock.calls[0].slice(1)).toEqual(['chat1', 'worker1']);
	}, 90000);

	it('updates a finished dispatched answer when its delivery receipt arrives', async () => {
		const done = created({ status: 'done', origin: { chatId: 'source' } });
		api.getAnswer.mockResolvedValue(detail(done, { running: false }));
		const target = await mount();
		await until(() => text(target, '[data-answer-status]').includes('待送达'));
		api.getAnswer.mockResolvedValue(detail(done, {
			running: false, report: { run_id: done.id, message_id: 'delivered', chat_id: 'source' }
		}));
		emit({ kind: 'delivery' });
		await until(() => text(target, '[data-answer-status]').includes('已送达'));
	});

	it('a dispatched answer: the same steps as its card, ending with the result back in its chat', async () => {
		const done = created({
			status: 'done',
			origin: { chatId: 'source', messageId: 'r1' },
			answer: { status: 'done', content: '要写清。', startedAt: 1000, endedAt: 9000 }
		});
		api.getAnswer.mockResolvedValue(detail(done, { running: false }));
		api.reportBackAnswer.mockResolvedValue({ chat_id: 'source', posted: true, duplicate: false, message_id: 'delivered' });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-console]'));
		const steps = () =>
			[...target.querySelectorAll('[data-answer-stage]')].map((li: any) => `${li.getAttribute('data-answer-stage')}:${li.getAttribute('data-state')}`);
		expect(steps()).toEqual(['route:done', 'assistant:done', 'answer:done', 'report:active']);
		expect(text(target, '[data-sc-eyebrow]')).toContain('ANSWER · #chat1');
		// how long it worked, from its parts' own times
		expect(text(target, '[data-answer-clock]').trim()).toBe('用时 8s');
		// it did not arrive by itself: put it there from here, then open it there
		(target.querySelector('[data-answer-bring]') as any).click();
		await until(() => api.reportBackAnswer.mock.calls.length === 1);
		expect(api.reportBackAnswer.mock.calls[0][1]).toBe('chat1');
		api.getAnswer.mockResolvedValue(detail(done, { running: false, report: { run_id: done.id, message_id: 'delivered', chat_id: 'source' } }));
		emit({ kind: 'delivery' });
		await until(() => !!target.querySelector('[data-answer-open-result]'));
		expect(steps().at(-1)).toBe('report:done');
		(target.querySelector('[data-answer-open-result]') as any).click();
		expect(nav.goto).toHaveBeenLastCalledWith('/c/source');
		expect(await new Promise((r) => stores.pendingMessageReveal.subscribe(r)())).toEqual({ chatId: 'source', messageId: 'delivered' });
		stores.pendingMessageReveal.set(null);
	}, 90000);

	it('shows the attachments kept with the question', async () => {
		api.getAnswer.mockResolvedValue(
			detail(
				created({
					files: [
						{ id: 'doc', name: '合同.txt', type: 'file' },
						{ id: 'pic', name: '截图.png', type: 'image' }
					]
				})
			)
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-files]'));
		expect(text(target, '[data-answer-files]')).toContain('合同.txt');
		expect(target.querySelector('[data-answer-files] img')!.getAttribute('src')).toContain('/files/pic/content');
		expect(target.querySelector('[data-answer-files] a')!.getAttribute('href')).toContain('/files/doc/content');
	});

	it('shows the notes of the knowledge base it read with the question', async () => {
		api.getAnswer.mockResolvedValue(
			detail(created({ notes: [{ n: 1, path: '项目/租房.md', title: '租房', excerpt: '押金按月租两个月。' }] }))
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-vault-notes]'));
		expect(text(target, '[data-vault-notes]')).toContain('笔记库 · 1 篇');
		(target.querySelector('[data-vault-notes-toggle]') as HTMLButtonElement).click();
		await until(() => !!target.querySelector('[data-vault-notes-list]'));
		expect(text(target, '[data-vault-notes-list]')).toContain('押金按月租两个月。');
	});

	it('shows what the assistant was told about the user', async () => {
		api.getAnswer.mockResolvedValue(detail(created({ memories: [{ id: 'profile:0', text: '手机是折叠屏', source: 'profile' }] })));
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-memories-toggle]'));
		expect(text(target, '[data-discuss-memories-toggle]')).toContain('参考了你的画像');
		(target.querySelector('[data-discuss-memories-toggle]') as HTMLButtonElement).click();
		await until(() => text(target, '[data-discuss-memories]').includes('手机是折叠屏'));
		expect(text(target, '[data-discuss-memories]')).toContain('回答的助手看到了');
	});

	it('shows the dispatcher at work, then the new assistant, then streams its answer', async () => {
		api.getAnswer.mockResolvedValue(detail(routing()));
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-question]'));
		expect(text(target, '[data-answer-question]')).toContain('押金条款');
		expect(target.querySelector('[data-answer-stage="route"]')!.getAttribute('data-state')).toBe('active');
		expect(text(target, '[data-answer-stage="route"]')).toContain('claude-chat 正在读你的助手库');
		expect(target.querySelector('[data-answer-assistant]')).toBeFalsy();
		expect(target.querySelector('[data-answer-stop]')).toBeTruthy();

		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', v: 2, run: created() });
		await until(() => !!target.querySelector('[data-answer-assistant="create"]'));
		expect(text(target, '[data-answer-assistant]')).toContain('合同审查');
		expect(text(target, '[data-answer-assistant]')).toContain('新建');
		expect(text(target, '[data-answer-reason]')).toContain('新建了「合同审查」：合同问题需要律师视角');
		expect(text(target, '[data-answer-change]')).toContain('能逐条审查合同风险');
		expect(target.querySelector('[data-answer-stage="assistant"]')!.getAttribute('data-state')).toBe('done');
		// a new assistant is fetched into the model list once
		await until(() => service.refreshModels.mock.calls.length === 1);
		(target.querySelector('[data-answer-show-prompt]') as any).click();
		await until(() => !!target.querySelector('[data-answer-prompt]'));
		expect(text(target, '[data-answer-prompt]')).toContain('合同审查律师');
		// a family member who can't open the assistant manager gets no link to it
		expect(target.querySelector('[data-answer-edit]')).toBeFalsy();
		const previousUser = get(stores.user);
		stores.user.set({ role: 'admin', id: 'u1' } as never);
		await until(() => !!target.querySelector('[data-answer-edit]'));
		expect(target.querySelector('[data-answer-edit]')!.getAttribute('href')).toBe('/workspace/models/edit?id=answer-1');
		stores.user.set(previousUser as never);

		emit({ kind: 'delta', chatId: 'chat1', runId: 'm1', v: 3, offset: 0, text: '押金**退还期限**' });
		emit({ kind: 'delta', chatId: 'chat1', runId: 'm1', v: 4, offset: 10, text: '要写清。' });
		await until(() => text(target, '[data-answer-body]').includes('要写清'));
		expect(target.querySelector('[data-answer-answer]')!.getAttribute('data-state')).toBe('streaming');
		// another chat's events change nothing
		emit({ kind: 'delta', chatId: 'other', runId: 'm1', v: 5, offset: 0, text: 'X' }, 'other');
		await sleep(50);
		expect(text(target, '[data-answer-body]')).toContain('退还期限');
		expect(stores.chatId && (await new Promise((r) => stores.chatId.subscribe(r)()))).toBe('chat1');
	}, 90000);

	it('after the answer: follow up in the chat, hand it to a discussion, undo an upgrade', async () => {
		const done = created({
			status: 'done',
			plan: { status: 'done', action: 'update', reason: '同一领域', change: '会审劳动合同', webSearch: false },
			assistant: { id: 'answer-1', name: '合同审查', emoji: '⚖️', action: 'update', saved: true, baseName: 'deepseek-chat', system: '升级后的设定' },
			answer: { status: 'done', content: '竞业限制要有补偿。', startedAt: 1000, endedAt: 9000, usage: { total_tokens: 1500 } }
		});
		api.getAnswer.mockResolvedValue(detail(done, { running: false, followups: 2 }));
		api.revertAnswerUpgrade.mockResolvedValue(detail({ ...done, assistant: { ...done.assistant, reverted: true } }, { running: false }));
		const target = await mount();
		await until(() => text(target, '[data-answer-body]').includes('补偿'));
		expect(text(target, '[data-answer-answer]')).toContain('用时 8s');
		const follow = target.querySelector('[data-answer-followup]')!;
		expect(follow.getAttribute('href')).toBe('/c/chat1');
		expect(follow.textContent).toContain('已追问 2 次');

		(target.querySelector('[data-answer-revert]') as any).click();
		await until(() => api.revertAnswerUpgrade.mock.calls.length === 1);
		await until(() => text(target, '[data-answer-assistant]').includes('已撤销升级'));
		expect(target.querySelector('[data-answer-revert]')).toBeFalsy();

		(target.querySelector('[data-answer-to-discuss]') as any).click();
		await until(() => nav.goto.mock.calls.length === 1);
		expect(nav.goto.mock.calls[0][0]).toBe('/discuss');
		const handed = JSON.parse(sessionStorage.getItem('halo.handoff')!);
		expect(handed.to).toBe('discuss');
		expect(handed.text).toBe('租房合同里押金条款有什么风险？');
		expect(handed.context).toContain('「合同审查」的回答：\n竞业限制要有补偿。');
		expect(handed.from).toEqual({ kind: 'answer', id: 'chat1', title: '新精答' });

		(target.querySelector('[data-answer-to-teams]') as HTMLElement).click();
		expect(nav.goto).toHaveBeenLastCalledWith('/teams');
		const team = JSON.parse(sessionStorage.getItem('halo.handoff')!);
		expect(team).toMatchObject({ to: 'teams', from: handed.from, send: false,
			text: '按这个回答去做：租房合同里押金条款有什么风险？', context: '「合同审查」的回答：\n竞业限制要有补偿。' });
		const navigations = nav.goto.mock.calls.length;
		vi.stubGlobal('sessionStorage', {setItem() { throw new Error('private storage blocked'); }});
		try {
			(target.querySelector('[data-answer-to-discuss]') as HTMLButtonElement).click();
			await until(() => !!target.querySelector('[data-unsent-handoff]'));
			expect(nav.goto.mock.calls.length).toBe(navigations);
			expect((target.querySelector('[data-unsent-handoff] textarea') as HTMLTextAreaElement).value).toContain('合同');
		} finally { vi.unstubAllGlobals(); }

	}, 90000);

	it('a finished answer shows its picture being drawn, then the picture (结论配图)', async () => {
		const done = created({
			status: 'done',
			answer: { status: 'done', content: '押金要约定退还期限。', startedAt: 1000, endedAt: 9000 }
		});
		api.getAnswer.mockResolvedValue(detail(done, { running: false }));
		stores.config.set({ features: { enable_image_generation: true } } as never);
		stores.user.set({ id: 'u1', role: 'admin' } as never);
		const target = await mount();
		await until(() => text(target, '[data-answer-body]').includes('退还期限'));
		expect(target.querySelector('[data-mode-picture]')).toBeFalsy();

		emit({
			kind: 'state',
			chatId: 'chat1',
			runId: 'm1',
			run: { ...done, illustration: { status: 'generating', step: 'draw', template: '手绘万能图', startedAt: Date.now() } }
		});
		await until(() => !!target.querySelector('[data-mode-picture="generating"]'));
		expect(text(target, '[data-mode-picture]')).toContain('「手绘万能图」· 在画图');
		// answered but not finished: the header and the steps say a picture is being drawn
		expect(target.querySelector('[data-answer-status]')!.getAttribute('data-answer-status')).toBe('drawing');
		expect(text(target, '[data-answer-status]').trim()).toBe('已答完 · 配图中');
		expect(target.querySelector('[data-answer-stage="picture"]')!.getAttribute('data-state')).toBe('active');
		expect(text(target, '[data-answer-answer]')).toContain('正在配图…');

		emit({
			kind: 'state',
			chatId: 'chat1',
			runId: 'm1',
			run: { ...done, illustration: { status: 'ready', url: '/api/v1/files/p1/content', model: 'gpt-image', template: '手绘万能图', startedAt: 1 } }
		});
		await until(() => !!target.querySelector('[data-mode-picture="ready"]'));
		expect(target.querySelector('[data-mode-picture] img')!.getAttribute('src')).toBe('/api/v1/files/p1/content');
		expect(text(target, '[data-mode-picture]')).toContain('配图：手绘万能图 · gpt-image · 已存进生图图库');
		expect(text(target, '[data-answer-status]').trim()).toBe('已答完');
		expect(target.querySelector('[data-answer-stage="picture"]')!.getAttribute('data-state')).toBe('done');
		// a click previews it in place (the file link itself would download it)
		(target.querySelector('[data-mode-picture-open]') as any).click();
		await until(() => !!document.querySelector('.modal img'));
		expect(document.querySelector('.modal img')!.getAttribute('src')).toBe('/api/v1/files/p1/content');
		// the answer itself stays as written
		expect(text(target, '[data-answer-body]')).toContain('押金要约定退还期限');

		// 「重画」, with what should be different: the picture there is stays until the new one is ready
		const ready = { status: 'ready' as const, url: '/api/v1/files/p1/content', model: 'gpt-image', template: '手绘万能图', startedAt: 1 };
		api.makeAnswerPicture.mockResolvedValue({
			run: { ...done, illustration: { status: 'generating', step: 'condense', startedAt: Date.now(), wish: '字少一点', before: { url: ready.url, template: ready.template } } }
		});
		(target.querySelector('[data-mode-picture-again]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-mode-picture-form]'));
		const line = target.querySelector('[data-mode-picture-form] input') as HTMLInputElement;
		line.value = ' 字少一点 ';
		line.dispatchEvent(new Event('input'));
		target.querySelector('[data-mode-picture-form]')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => !!target.querySelector('[data-mode-picture="generating"]'));
		expect(api.makeAnswerPicture).toHaveBeenCalledWith('t', 'chat1', '字少一点');
		expect(text(target, '[data-mode-picture="generating"]')).toContain('正在重画');
		expect(text(target, '[data-mode-picture-wish]')).toBe('这次的要求：字少一点');
		expect(target.querySelector('[data-mode-picture="ready"] img')!.getAttribute('src')).toBe(ready.url);
		expect(target.querySelector('[data-mode-picture-again]')).toBeFalsy();
		// one that fails leaves the one there was, and says so
		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', run: { ...done, illustration: { ...ready, error: '配图超时' } } });
		await until(() => !!target.querySelector('[data-mode-picture-lost]'));
		expect(text(target, '[data-mode-picture-lost]')).toBe('没重画成：配图超时。上面还是原来那张。');
		expect(target.querySelector('[data-mode-picture-again]')).toBeTruthy();

		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', run: { ...done, illustration: { status: 'failed', error: '生图没有返回图片' } } });
		await until(() => !!target.querySelector('[data-mode-picture="failed"]'));
		expect(text(target, '[data-mode-picture]')).toContain('配图没画成：生图没有返回图片');
		stores.user.set(undefined);
	}, 90000);

	it('a failed answer offers to answer again with the same assistant', async () => {
		const failed = created({ status: 'error', error: '429 rate limited', answer: { status: 'error', content: '', startedAt: 1, error: '429 rate limited' } });
		api.getAnswer.mockResolvedValue(detail(failed, { running: false }));
		api.retryAnswer.mockResolvedValue(detail(created()));
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-failure="error"]'));
		// why it ended: the console's read-out, as on its card in a chat
		expect(text(target, '[data-answer-now]')).toContain('429 rate limited');
		const retry = target.querySelector('[data-answer-retry]') as any;
		expect(retry.textContent).toContain('让「合同审查」重新回答');
		retry.click();
		await until(() => api.retryAnswer.mock.calls.length === 1);
		await until(() => !!target.querySelector('[data-answer-stop]'));
		expect(target.querySelector('[data-answer-failure]')).toBeFalsy();
	}, 90000);

	it('shows a finished answer as its card once designed, the text until then', async () => {
		const done = (card: any) =>
			detail(
				created({
					status: 'done',
					answer: { status: 'done', content: '## 押金\n\n- 写清退还期限\n- 约定扣款情形', startedAt: 1000, endedAt: 9000 },
					card
				}),
				{ running: false }
			);
		api.getAnswer.mockResolvedValue(done({ status: 'designing', startedAt: Date.now() }));
		const target = await mount();
		await until(() => text(target, '[data-answer-body]').includes('写清退还期限'));
		expect(target.querySelector('[data-conclusion-card]')).toBeFalsy();
		expect(target.textContent).toContain('正在排版卡片');
		emit({
			kind: 'state',
			chatId: 'chat1',
			runId: 'm1',
			v: 9,
			run: done({ status: 'ready', html: '<section class="hv"><h1 class="hv-title">押金风险</h1></section>' }).run
		});
		await until(() => !!target.querySelector('[data-conclusion-card] [data-halo-inline-html-preview]'));
		expect(target.textContent).not.toContain('正在排版卡片');
	}, 90000);

	it('a finished answer gets its card only when asked for (生成 HTML 卡片)', async () => {
		const done = created({
			status: 'done',
			answer: { status: 'done', content: '## 押金\n\n- 写清退还期限', startedAt: 1000, endedAt: 9000 }
		});
		api.getAnswer.mockResolvedValue(detail(done, { running: false }));
		api.makeAnswerCard.mockResolvedValue({ card: { status: 'designing', startedAt: Date.now() } });
		const target = await mount();
		await until(() => text(target, '[data-answer-body]').includes('写清退还期限'));
		const chip = () => target.querySelector('[data-make-card]') as any;
		expect(chip().getAttribute('data-make-card')).toBe('idle');
		expect(chip().textContent).toContain('生成 HTML 卡片');
		chip().click();
		await until(() => api.makeAnswerCard.mock.calls.length === 1);
		expect(api.makeAnswerCard.mock.calls[0][1]).toBe('chat1');
		await until(() => chip()?.getAttribute('data-make-card') === 'designing');
		expect(text(target, '[data-answer-answer]')).toContain('正在排版卡片');
		await sleep(100); // the click's own answer has landed
		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', v: 9, run: { ...done, card: { status: 'failed', reason: 'timeout', startedAt: Date.now() } } });
		await until(() => chip()?.getAttribute('data-make-card') === 'failed');
		expect(chip().textContent).toContain('重试 HTML 卡片');
		expect(chip().getAttribute('title')).toContain('AGY 超时了');
		emit({
			kind: 'state',
			chatId: 'chat1',
			runId: 'm1',
			v: 10,
			run: { ...done, card: { status: 'ready', html: '<section class="hv"><h1 class="hv-title">押金</h1></section>' } }
		});
		await until(() => !!target.querySelector('[data-conclusion-card] [data-halo-inline-html-preview]'));
		expect(chip()).toBeFalsy();
	}, 90000);

	it('renders read-only local inspect evidence panel and toggles detail view', async () => {
		const withInspect = created({
			status: 'done',
			localInspectAllowed: true,
			localInspect: {
				status: 'done',
				summary: 'nginx 监听 3001，反代 127.0.0.1:3000，凭据已脱敏。',
				sources: [
					{ kind: 'file', path: '/etc/nginx/sites-enabled/halowebui.conf' },
					{ kind: 'command', path: 'docker ps' }
				]
			},
			answer: { status: 'done', content: '根据本机取证，反代配置正常。', startedAt: 1000, endedAt: 5000 }
		});
		api.getAnswer.mockResolvedValue(detail(withInspect, { running: false }));
		const target = await mount();
		await until(() => !!target.querySelector('[data-local-inspect="done"]'));
		expect(text(target, '[data-answer-attribution]')).toContain('作答 · deepseek-chat');
		expect(text(target, '[data-answer-attribution]')).toContain('已使用本机取证');
		expect(text(target, '[data-local-inspect-toggle]')).toContain('本机取证 · 2 项（只读已脱敏）');
		expect(target.querySelector('[data-local-inspect-detail]')).toBeFalsy();
		target.querySelector<HTMLButtonElement>('[data-local-inspect-toggle]')!.click();
		await until(() => !!target.querySelector('[data-local-inspect-detail]'));
		expect(text(target, '[data-local-inspect-detail]')).toContain('nginx 监听 3001');
	}, 90000);

	it('renders live research queries and found count, then partial-completion note once done', async () => {
		const longQuery = '这是一条用于测试窄屏截断的回退原问题搜索词'.repeat(6);
		const researching = created({
			status: 'researching',
			plan: { status: 'done', action: 'use', reason: '需要最新规定', webSearch: true },
			research: {
				status: 'running',
				queries: ['租房押金 法律规定', longQuery],
				found: 3,
				sources: [],
				startedAt: Date.now()
			},
			answer: { status: 'waiting', content: '' }
		});
		api.getAnswer.mockResolvedValue(detail(researching));
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-research="running"]'));
		const panel = target.querySelector('[data-discuss-research="running"]')!;
		expect(text(target, '[data-discuss-research="running"]')).toContain('已找到 3 篇');
		expect(text(target, '[data-discuss-research="running"]')).toContain('租房押金 法律规定');
		expect(text(target, '[data-answer-stage="research"]')).toContain('已找到 3 篇');
		const chips = [...panel.querySelectorAll('.dc-chip')];
		expect(chips).toHaveLength(2);
		expect(chips[1].getAttribute('title')).toBe(longQuery);
		expect(chips[1].className).toContain('max-w-full');
		expect(chips[1].className).toContain('truncate');
		expect(target.querySelector('[data-discuss-research-note]')).toBeFalsy();

		const doneWithNote = created({
			status: 'done',
			plan: { status: 'done', action: 'use', reason: '需要最新规定', webSearch: true },
			research: {
				status: 'done',
				queries: ['租房押金 法律规定'],
				found: 3,
				note: '时间不够，跳过二次补查',
				sources: [{ n: 1, title: '民法典租赁条款', url: 'https://law.example/lease', excerpt: '押金约定…' }]
			},
			answer: { status: 'done', content: '退还期限建议写清 [1]。', startedAt: 1000, endedAt: 5000 }
		});
		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', v: 2, run: doneWithNote });
		await until(() => !!target.querySelector('[data-discuss-research="done"]'));
		expect(text(target, '[data-discuss-research-note]')).toBe('时间不够，跳过二次补查');
		expect(text(target, '[data-answer-stage="research"]')).toContain('1 个来源 · 部分未查完');

		emit({
			kind: 'state',
			chatId: 'chat1',
			runId: 'm1',
			v: 3,
			run: { ...doneWithNote, research: { ...doneWithNote.research, note: null } }
		});
		await until(() => !target.querySelector('[data-discuss-research-note]'));
		expect(text(target, '[data-answer-stage="research"]')).toContain('1 个来源');
		expect(text(target, '[data-answer-stage="research"]')).not.toContain('部分未查完');
	}, 90000);
});

it('asks before saving an illustrated revision from the finished answer', async () => {
	const bodies: Record<string, unknown>[] = [];
	const cert = 'a'.repeat(64);
	const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
		if (!String(url).endsWith('/vault/save')) throw new Error('unexpected test request');
		const body = JSON.parse(String(init?.body));
		bodies.push(body);
		const change = Boolean(body.illustration_url);
		const accepted = body.confirm_revision === cert;
		return new Response(JSON.stringify({
			archive_protocol: 3, ok: !change || accepted,
			path: accepted ? '知识库/新版.md' : '知识库/原版.md', category: 'knowledge', label: '知识库',
			action: change && !accepted ? 'confirmation_required' : 'created',
			...(change && !accepted ? { confirmation: cert } : {})
		}), { status: 200 });
	});
	let oldUser: unknown;
	stores.user.subscribe((value: unknown) => (oldUser = value))();
	try {
		stores.user.set({ role: 'admin', id: 'u1' });
		const longQuestion = '问'.repeat(8000);
		const done = created({ question: longQuestion, status: 'done', answer: { status: 'done', content: '第一版 [3]，参见《选型》。', endedAt: 8000 },
			research: { status: 'done', queries: [], sources: [
				{ n: 2, title: '其他', url: 'https://other.example', excerpt: '' },
				{ n: 3, title: '原文', url: 'https://example.org', excerpt: '' }
			] }, notes: [{ n: 1, title: '选型', path: '项目/选型.md', verificationStatus: 'ai_draft' }] });
		api.getAnswer.mockResolvedValue(detail(done, { running: false }));
		const root = await mount();
		const click = async (sel: string) => {
			await until(() => !!root.querySelector(sel), 5000);
			(root.querySelector(sel) as HTMLElement).click();
		};
		const save = async () => { await click('[data-save-vault]'); await click('[data-save-vault-cat="knowledge"]'); };
		await save();
		await until(() => root.querySelector('[data-save-vault]')?.getAttribute('data-save-vault') === 'saved', 5000);
		const speakBtn = root.querySelector('[data-halo-speak-button]');
		expect(speakBtn?.className).toContain('max-md:min-h-10');
		expect(speakBtn?.className).toContain('[@media(hover:none)_and_(pointer:coarse)]:min-h-10');
		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', v: 2, run: { ...done, illustration: {
			status: 'ready', url: '/api/v1/files/p1/content', model: 'test', startedAt: 1
		} } });
		await save();
		await until(() => !!root.querySelector('[data-save-vault-revision]'), 5000);
		expect(bodies).toHaveLength(2);
		expect(bodies[1]).toMatchObject({ source_kind: 'answer', source_id: 'chat1', archive_protocol: 3,
			illustration_url: '/api/v1/files/p1/content' });
		expect(bodies[1]).toMatchObject({ question: longQuestion, evidence: {
			web: [{ n: 3, title: '原文', url: 'https://example.org' }],
			background: [{ title: '其他', url: 'https://other.example' }],
			notes: [{ title: '选型', path: '项目/选型.md', verificationStatus: 'ai_draft' }]
		} });
		expect(bodies[1].confirm_revision).toBeUndefined();
		await click('[data-save-vault-revision] button:last-child'); // Cancel must not write.
		expect(bodies).toHaveLength(2);
		await save();
		await click('[data-save-vault-revision] button:first-of-type');
		await until(() => !!root.querySelector('[data-save-vault="saved"]'), 5000);
		expect(bodies[3]).toMatchObject({ confirm_revision: cert, illustration_url: '/api/v1/files/p1/content' });
		expect(toasts.success).toHaveBeenCalledWith('已存进笔记库：知识库/新版.md');
	} finally {
		stores.user.set(oldUser);
		fetcher.mockRestore();
	}
}, 30000);

describe('抽查出处', () => {
	const page = (n: number, excerpt: string) => ({ n, title: `网页 ${n}`, url: `https://p${n}.example/a`, excerpt });
	const content = ['第一年出货量增长 37%，创下新高 [1]。', '均价在 3,999 元上下浮动 [2]。', '第三年回落到 90 万台 [9]。'].join('\n');
	const finished = (over: object = {}) =>
		created({
			status: 'done',
			endedAt: Date.now(),
			answer: { status: 'done', content, startedAt: 1000, endedAt: 9000 },
			research: { status: 'done', queries: [], sources: [page(1, '去年出货量增长了 35%，创下新高。'), page(2, '目前均价为 3999 元。')] },
			...over
		});
	const dialog = () => document.querySelector('[data-answer-check]') as HTMLElement;
	const press = (sel: string) => (dialog().querySelector(sel) as HTMLElement).click();
	const words = () => dialog().textContent!.replace(/\s+/g, ' ');

	it('one judges first, is told about the figures afterwards, and takes what is wrong into the chat unsent', async () => {
		stores.user.set({ id: 'u1', role: 'user' });
		localStorage.setItem('chat-input-chat1::u1', JSON.stringify({ prompt: '已有草稿', files: [{ id: 'x' }] }));
		api.getAnswer.mockResolvedValue(detail(finished(), { running: false }));
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-check-open]'));
		expect(text(target, '[data-answer-check-open]')).toBe('抽查 3 句');
		expect(target.querySelector('[data-answer-check-card]')).toBeTruthy();
		(target.querySelector('[data-answer-check-open]') as HTMLElement).click();
		await until(() => !!dialog());
		expect(words()).toContain('第一年出货量增长 37%，创下新高。');
		expect(words()).toContain('去年出货量增长了 35%');
		expect(words()).not.toContain('没找到');
		expect(Array.from(dialog().querySelectorAll('mark')).map((m) => m.textContent)).toContain('年出货量增长');
		window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: '2' }));
		await until(() => !!dialog().querySelector('[data-answer-check-hint]'));
		expect(words()).toContain('这句里的 37% 在摘录里没找到');
		press('[data-answer-check-next]');
		await sleep(20);
		press('[data-answer-check-say="yes"]');
		await sleep(20);
		expect(words()).not.toContain('没找到');
		press('[data-answer-check-next]');
		await sleep(20);
		// a number no page has is said at once: that is a finding by itself
		expect(words()).toContain('编号 [9] 没有对应的网页');
		press('[data-answer-check-say="no"]');
		await sleep(20);
		press('[data-answer-check-next]');
		await until(() => words().includes('+60'));
		expect(words()).toContain('对得上 1 句，对不上 2 句，看不出 0 句');
		press('[data-answer-check-chat]');
		await until(() => nav.goto.mock.calls.length > 0);
		expect(nav.goto).toHaveBeenCalledWith('/c/chat1');
		const draft = JSON.parse(localStorage.getItem('chat-input-chat1::u1')!);
		expect(draft.files).toEqual([{ id: 'x' }]);
		expect(draft.prompt).toMatch(/^已有草稿\n\n我抽查了你标的出处[\s\S]*1\. 「第一年出货量增长 37%，创下新高。」（出处 \[1\] 网页 1）\n2\. 「第三年回落到 90 万台。」（出处 \[9\]，这个编号没有对应的网页）$/);
		await until(() => text(target, '[data-answer-check-open]').includes('2 句对不上'));
		// the page opened again: the same three, and no second reward
		app.$destroy();
		document.body.innerHTML = '';
		const again = await mount();
		await until(() => !!again.querySelector('[data-answer-check-open]'));
		expect(text(again, '[data-answer-check-open]')).toContain('抽查过 3 句 · 2 句对不上');
		const { coinsOf, save } = await import('$lib/components/orbit/save');
		expect(coinsOf(get(save))).toBe(60);
		expect([get(save).n['perk.check'], get(save).n['check.no']]).toEqual([1, 2]);
		stores.user.set(undefined);
	});

	it('goes on where another device got to, and says so to the others', async () => {
		localStorage.removeItem('halo.answer.check.v1');
		const run = finished({ executionId: 'w3', answer: { status: 'done', content, startedAt: 1000, endedAt: 9500 } });
		api.getAnswer.mockResolvedValue({ ...detail(run, { running: false }), check: { key: `${run.id}:9500`, verdicts: ['no', 'yes'], at: 1 } });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-check-open]'));
		expect(text(target, '[data-answer-check-open]')).toContain('还有 1 句');
		(target.querySelector('[data-answer-check-open]') as HTMLElement).click();
		await until(() => !!dialog());
		expect(words()).toContain('抽查出处 3/3');
		press('[data-answer-check-say="unsure"]');
		await until(() => text(target, '[data-answer-check-open]').includes('抽查过 3 句'));
		expect(api.keepAnswerCheck).toHaveBeenCalledWith('t', 'chat1', `${run.id}:9500`, ['no', 'yes', 'unsure']);
	});

	it('holds every cited figure against the excerpts, whether or not 游戏点缀 is on', async () => {
		stores.user.set({ id: 'u1', role: 'user' });
		stores.settings.set({ playLayer: false });
		localStorage.removeItem('chat-input-chat1::u1');
		try {
			api.getAnswer.mockResolvedValue(detail(finished(), { running: false }));
			const target = await mount();
			await until(() => !!target.querySelector('[data-answer-figures-open]'));
			expect(text(target, '[data-answer-figures-open]')).toContain('带出处的 2 句数字里，有 1 句在摘录里没找到');
			(target.querySelector('[data-answer-figures-open]') as HTMLElement).click();
			await until(() => !!target.querySelector('[data-answer-figures-chat]'));
			expect(text(target, '[data-answer-figures]')).toContain('没找到 37%');
			nav.goto.mockClear();
			(target.querySelector('[data-answer-figures-chat]') as HTMLElement).click();
			expect(nav.goto).toHaveBeenCalledWith('/c/chat1');
			expect(JSON.parse(localStorage.getItem('chat-input-chat1::u1')!).prompt).toContain('没找到的数字：37%');
		} finally {
			stores.user.set(undefined);
			stores.settings.set({});
		}
	});

	it('works without coins when 游戏点缀 is off, and is not there without sources or while it is written', async () => {
		stores.settings.set({ playLayer: false });
		try {
			api.getAnswer.mockResolvedValue(detail(finished({ executionId: 'w2' }), { running: false }));
			const target = await mount();
			await until(() => !!target.querySelector('[data-answer-check-open]'));
			expect(target.querySelector('[data-answer-check-card]')).toBeFalsy();
			app.$destroy();
			document.body.innerHTML = '';
			for (const over of [{ research: null }, { status: 'answering', answer: { status: 'streaming', content } }]) {
				api.getAnswer.mockResolvedValue(detail(finished(over), { running: false }));
				const other = await mount();
				await until(() => !!other.querySelector('[data-answer-answer]'));
				await sleep(30);
				expect(other.querySelector('[data-answer-check-open]')).toBeFalsy();
				app.$destroy();
				document.body.innerHTML = '';
			}
			app = null;
		} finally {
			stores.settings.set({});
		}
	});
});
