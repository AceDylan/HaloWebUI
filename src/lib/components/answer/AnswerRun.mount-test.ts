// 精答 run page: the relay of steps, the assistant introduced (new / upgraded, with its prompt
// and the undo), the answer streaming from the socket, retry, and the hand-offs afterwards.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
	reportBackAnswer: vi.fn()
}));
vi.mock('$lib/apis/answers', () => api);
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
	Object.values(toasts).forEach((fn: any) => fn.mockReset());
	service.refreshModels.mockClear();
	nav.goto.mockReset();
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
		expect(target.querySelector('[data-answer-edit]')!.getAttribute('href')).toBe('/workspace/models/edit?id=answer-1');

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
	}, 90000);

	it('a finished answer shows its picture being drawn, then the picture (结论配图)', async () => {
		const done = created({
			status: 'done',
			answer: { status: 'done', content: '押金要约定退还期限。', startedAt: 1000, endedAt: 9000 }
		});
		api.getAnswer.mockResolvedValue(detail(done, { running: false }));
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

		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', run: { ...done, illustration: { status: 'failed', error: '生图没有返回图片' } } });
		await until(() => !!target.querySelector('[data-mode-picture="failed"]'));
		expect(text(target, '[data-mode-picture]')).toContain('配图没画成：生图没有返回图片');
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
		(target.querySelector('[data-local-inspect-toggle]') as any).click();
		await until(() => !!target.querySelector('[data-local-inspect-detail]'));
		expect(text(target, '[data-local-inspect-detail]')).toContain('nginx 监听 3001');
	}, 90000);

	it('renders Douyin image gallery with preview navigation and failure notice', async () => {
		const withImages = created({
			status: 'done',
			research: {
				status: 'done',
				queries: ['咖啡探店'],
				sources: [
					{
						n: 1,
						title: '抖音｜手冲咖啡',
						url: 'https://www.iesdouyin.com/share/video/7714560114434442929/',
						excerpt: '手冲咖啡分享',
						images: [
							{ id: 'img-1', url: '/api/v1/files/img-1/content', title: '手冲咖啡', image_kind: 'image', index: 1, total: 2 }
						]
					}
				],
				douyin: {
					status: 'ok',
					keywords: ['咖啡探店'],
					count: 1,
					images_requested: true,
					images_count: 2,
					images: [
						{
							id: 'img-1',
							url: '/api/v1/files/img-1/content',
							title: '手冲咖啡',
							author: '小美',
							work_url: 'https://www.iesdouyin.com/share/video/7714560114434442929/',
							image_kind: 'image',
							index: 1,
							total: 2,
							source_n: 1
						},
						{
							id: 'img-2',
							url: '/api/v1/files/img-2/content',
							title: '拿铁拉花',
							author: '阿杰',
							work_url: 'https://www.iesdouyin.com/share/video/7629721369059609894/',
							image_kind: 'cover',
							index: 1,
							total: 1
						}
					]
				}
			},
			answer: { status: 'done', content: '整理了几家咖啡店。', startedAt: 1000, endedAt: 5000 }
		});
		api.getAnswer.mockResolvedValue(detail(withImages, { running: false }));
		const target = await mount();
		await until(() => target.querySelectorAll('[data-douyin-image-card]').length === 2);
		expect(text(target, '[data-douyin-images-toggle]')).toContain('抖音图片 · 2 张');

		// clicking first card opens lightbox and clicking "下一张" advances without closing
		(target.querySelector('[data-douyin-image-open]') as HTMLElement).click();
		await until(() => !!document.querySelector('[data-image-preview-action="next"]'));
		expect(document.querySelector('img[src*="/api/v1/files/img-1/content"]')).toBeTruthy();
		(document.querySelector('[data-image-preview-action="next"]') as HTMLElement).click();
		await until(() => !!document.querySelector('img[alt*="拿铁拉花"]'));

		// source list also displays inline thumbnails
		(target.querySelector('[data-discuss-research-toggle]') as HTMLElement).click();
		await until(() => !!target.querySelector('[data-douyin-source-thumbs]'));

		// unavailable images notice when images_requested=true and empty images
		emit({
			kind: 'state',
			chatId: 'chat1',
			runId: 'm1',
			v: 11,
			run: {
				...withImages,
				research: {
					...withImages.research,
					douyin: { status: 'ok', keywords: ['咖啡探店'], count: 1, images_requested: true, images_count: 0, images: [] }
				}
			}
		});
		await until(() => !!target.querySelector('[data-douyin-research-notice]'));
		expect(text(target, '[data-douyin-research-notice]')).toContain('未能拉取到可显示的图片');
	}, 90000);
});
