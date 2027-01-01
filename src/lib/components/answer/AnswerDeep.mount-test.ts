// 深度研究 on the run page: the questions are edited and confirmed before anything is searched, the
// progress of each question, and the report with its contents and linked sources.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import type { AnswerRun, DeepQuestion, DeepResearch } from '$lib/apis/answers';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/answer/chat1');

const api = vi.hoisted(() => ({
	getAnswer: vi.fn(),
	stopAnswer: vi.fn(),
	retryAnswer: vi.fn(),
	confirmAnswer: vi.fn(),
	revertAnswerUpgrade: vi.fn(),
	deleteAnswer: vi.fn(),
	makeAnswerCard: vi.fn(),
	makeAnswerPicture: vi.fn(),
	reportBackAnswer: vi.fn(),
	getAnswerExcerpts: vi.fn()
}));
vi.mock('$lib/apis/answers', () => api);
vi.mock('$lib/services/models', () => ({ refreshModels: vi.fn(async () => []) }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('$lib/components/common/CodeEditor.svelte', async () => ({
	default: (await import('$lib/test-support/CodeEditorStub.svelte')).default
}));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 30000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(25);
	}
};

type Over = Record<string, unknown>;
type Field = HTMLTextAreaElement;
type DeepRun = AnswerRun & { deep: DeepResearch };
const question = (id: string, text: string, over: Partial<DeepQuestion> = {}): DeepQuestion => ({
	id, title: '', text, status: 'waiting', sources: [], findings: 0, missing: [], ...over
});
const proposed = (over: Partial<DeepResearch> = {}): DeepResearch => ({
	title: '家用储能',
	questions: [question('q1', '价格怎么变？'), question('q2', '电芯有什么区别？')],
	confirmed: false,
	rounds: [],
	researched: false,
	sections: [],
	spent: { searches: 0, seconds: 0, tokens: 0, providers: {} },
	limits: { questions: 3, rounds: 3, searches: 18, sources: 40, seconds: 600 },
	notes: [],
	resumed: 0,
	...over
});
const run = (over: Partial<DeepRun> = {}): DeepRun => ({
	id: 'm1',
	executionId: 'worker1',
	userMessageId: 'u1',
	question: '家用储能值不值得装',
	lang: 'zh',
	status: 'confirming',
	planner: { model: 'm-claude', name: 'claude-chat' },
	webAllowed: true,
	plan: { status: 'done', startedAt: Date.now() - 2000, endedAt: Date.now() - 1000 },
	assistant: null,
	research: null,
	answer: { status: 'waiting', content: '' },
	startedAt: Date.now() - 2000,
	deep: proposed(),
	...over
});
const direct: AnswerRun['assistant'] = { id: 'm-claude', name: 'claude-chat', action: 'direct', saved: true };
const source = (n: number, title: string) => ({ n, title, url: `https://s${n}.example/p`, excerpt: '摘录' });
const researching = (over: Partial<DeepRun> = {}) =>
	run({
		status: 'researching',
		assistant: direct,
		research: { status: 'running', queries: [], sources: [source(1, '储能报价'), source(2, '电芯评测')], startedAt: Date.now() },
		deep: proposed({
			confirmed: true,
			questions: [
				question('q1', '价格怎么变？', { title: '价格走势', status: 'done', sources: [1], findings: 3 }),
				question('q2', '电芯有什么区别？', { title: '电芯区别', status: 'searching', sources: [2] })
			],
			rounds: [
				{
					n: 1,
					status: 'running',
					queries: [
						{ q: 'q1', text: '储能 价格', status: 'done' },
						{ q: 'q2', text: '磷酸铁锂 三元 对比', status: 'running' }
					]
				}
			],
			spent: { searches: 2, seconds: 9, tokens: 0, providers: { baidu: 2 } }
		}),
		...over
	});
const detail = (r: AnswerRun, over: Over = {}) => ({
	id: 'chat1', title: '家用储能', folder_id: null, updated_at: 1, created_at: 1, run: r, running: false, followups: 0, messageId: 'm1', ...over
});

type Handler = (event: unknown) => void;
let Run: typeof import('./AnswerRun.svelte').default;
let app: { $destroy: () => void } | null;
let stores: typeof import('$lib/stores');
let handlers: Record<string, Handler[]>;
const emit = (data: Over) =>
	(handlers['chat-events'] ?? []).forEach((fn) => fn({ chat_id: 'chat1', message_id: 'm1', data: { type: 'answer', data } }));
const textOf = (target: Element, sel: string) => (target.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();

beforeAll(async () => {
	stores = await import('$lib/stores');
	Run = (await import('./AnswerRun.svelte')).default;
	await import('$lib/components/chat/Messages/Markdown.svelte');
}, 120000);

beforeEach(() => {
	handlers = {};
	[...Object.values(api), ...Object.values(toasts)].forEach((fn) => fn.mockReset());
	stores.models.set([{ id: 'f.claude-chat', name: 'claude-chat', selection_id: 'm-claude' }] as never);
	stores.config.set({ features: {} } as never);
	stores.socket.set({
		connected: true,
		on: (name: string, fn: Handler) => (handlers[name] = [...(handlers[name] ?? []), fn]),
		off: (name: string, fn: Handler) => (handlers[name] = (handlers[name] ?? []).filter((f) => f !== fn))
	} as never);
	sessionStorage.removeItem('halo.deep-questions.chat1');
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
const type = async (field: Field, value: string) => {
	field.value = value;
	field.dispatchEvent(new Event('input'));
	await tick();
};

describe('深度研究', () => {
	it('lists the questions to edit, drop and add, keeps the edits, and starts with exactly those', async () => {
		api.getAnswer.mockResolvedValue(detail(run()));
		api.confirmAnswer.mockResolvedValue(detail(researching(), { running: true }));
		let target = await mount();
		await until(() => !!target.querySelector('[data-deep-questions]'));
		expect(textOf(target, '[data-answer-status]')).toBe('等你确认');
		// it has not ended: no way to go on with it but to confirm
		expect(target.querySelector('[data-answer-failure]')).toBeFalsy();
		expect(target.querySelector('[data-answer-stop]')).toBeFalsy();
		expect(target.querySelector('[data-answer-answer]')).toBeFalsy();
		const fields = () => [...target.querySelectorAll<Field>('[data-deep-question] textarea')];
		expect(fields().map((f) => f.value)).toEqual(['价格怎么变？', '电芯有什么区别？']);

		target.querySelectorAll<HTMLButtonElement>('[data-deep-drop]')[1].click();
		await tick();
		await type(fields()[0], '近一年价格怎么变？');
		const add = target.querySelector('[data-deep-add]') as HTMLButtonElement;
		add.click();
		await tick();
		add.click();
		await tick();
		expect(fields().length).toBe(3);
		expect(add.disabled).toBe(true); // three at most here
		await type(fields()[1], '多久能回本？');
		expect(textOf(target, '[data-deep-start]')).toBe('开始查 2 个');

		// a phone may drop the tab: what was edited is there again
		app!.$destroy();
		document.body.innerHTML = '';
		target = await mount();
		await until(() => !!target.querySelector('[data-deep-questions]'));
		expect(fields().map((f) => f.value)).toEqual(['近一年价格怎么变？', '多久能回本？', '']);

		target.querySelector<HTMLButtonElement>('[data-deep-start]')!.click();
		await until(() => !!target.querySelector('[data-deep-panel]'));
		expect(api.confirmAnswer.mock.calls).toEqual([['t', 'chat1', ['近一年价格怎么变？', '多久能回本？']]]);
		expect(target.querySelector('[data-deep-questions]')).toBeFalsy();
		expect(sessionStorage.getItem('halo.deep-questions.chat1')).toBeFalsy();
	});

	it('a refused start leaves the questions as they are and says why', async () => {
		api.getAnswer.mockResolvedValue(detail(run({ plan: { ...run().plan, note: '没能自动拆出小问题' } })));
		api.confirmAnswer.mockRejectedValue(new Error('已有一个深度研究在查，等它写完再开始'));
		const target = await mount();
		await until(() => !!target.querySelector('[data-deep-start]'));
		expect(textOf(target, '[data-deep-plan-note]')).toBe('没能自动拆出小问题');
		target.querySelector<HTMLButtonElement>('[data-deep-start]')!.click();
		await until(() => toasts.error.mock.calls.length > 0);
		expect(toasts.error.mock.calls[0][0]).toContain('已有一个深度研究');
		expect(target.querySelectorAll('[data-deep-question]').length).toBe(2);
		expect((target.querySelector('[data-deep-start]') as HTMLButtonElement).disabled).toBe(false);
	});

	it('shows each question as it goes, and what it could not find', async () => {
		api.getAnswer.mockResolvedValue(detail(researching(), { running: true }));
		const target = await mount();
		await until(() => !!target.querySelector('[data-deep-panel]'));
		expect(target.querySelector('[data-deep-panel]')!.hasAttribute('open')).toBe(true);
		expect(textOf(target, '[data-deep-spent]')).toBe('搜了 2 次 · 读到 2 篇 · 百度 2 次');
		expect(textOf(target, '[data-deep-row="q1"] summary')).toContain('价格走势');
		expect(textOf(target, '[data-deep-row="q1"] [data-deep-note]')).toBe('1 篇');
		expect(textOf(target, '[data-deep-row="q2"] [data-deep-note]')).toBe('在搜 · 1 篇');
		expect(textOf(target, '[data-deep-row="q2"] [data-deep-words]')).toBe('磷酸铁锂 三元 对比');
		expect(target.querySelector('[data-deep-row="q1"] a')!.getAttribute('href')).toBe('https://s1.example/p');
		expect(textOf(target, '[data-answer-now]')).toBe('在搜「电芯区别」');
		// the usual panels of a 精答 stay out of it
		expect(target.querySelector('[data-discuss-research]')).toBeFalsy();
		expect(target.querySelector('[data-answer-assistant]')).toBeFalsy();

		const thin = researching();
		thin.deep.questions[1] = { ...thin.deep.questions[1], status: 'thin', missing: ['循环寿命实测'] };
		thin.deep.rounds[0].queries[1].status = 'error';
		emit({ kind: 'state', chatId: 'chat1', runId: 'm1', run: { ...thin, status: 'interrupted' } });
		await until(() => !!target.querySelector('[data-answer-retry]'));
		expect(textOf(target, '[data-deep-row="q2"] [data-deep-note]')).toBe('没全查到 · 1 篇');
		expect(textOf(target, '[data-deep-missing]')).toBe('没查到：循环寿命实测');
		expect(textOf(target, '[data-deep-notes]')).toContain('1 个搜索词没搜成');
		expect(textOf(target, '[data-answer-retry]')).toBe('接着查');
		expect(textOf(target, '[data-answer-failure]')).toContain('会从断开的地方接着做');
		expect(textOf(target, '[data-answer-now]')).toContain('服务重启打断了');
	});

	it('the finished report has its contents, linked sources and the usual ways on', async () => {
		const done = researching();
		const report = '## 结论\n\n以现在的电价来看值得装 [1]。\n\n## 价格走势\n\n一年里降了 18% 左右 [1]。\n\n### 细节\n\n……\n\n## 电芯区别\n\n主要看循环寿命有多长 [2]。';
		api.getAnswerExcerpts.mockResolvedValue({ excerpts: { '1': '摘录的后半段：一年里降了 18%。', '2': '循环寿命。' } });
		api.getAnswer.mockResolvedValue(
			detail({
				...done,
				status: 'done',
				endedAt: Date.now(),
				research: { ...done.research!, status: 'done' },
				answer: { status: 'done', content: report, startedAt: 1, endedAt: 2 },
				deep: {
					...done.deep,
					researched: true,
					questions: done.deep.questions.map((q) => ({ ...q, status: 'done' as const })),
					sections: ['结论', '价格走势', '电芯区别'].map((title, i) => ({ key: `s${i}`, title, status: 'done' as const }))
				}
			})
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-deep-toc]'));
		expect(textOf(target, '[data-answer-status]')).toBe('已写完');
		// the sections only, not the headings inside them
		expect([...target.querySelectorAll('[data-deep-toc] button')].map((b) => b.textContent!.trim())).toEqual(['1结论', '2价格走势', '3电芯区别']);
		const heading = [...target.querySelectorAll('[data-answer-body] h2')][1];
		heading.scrollIntoView = vi.fn();
		target.querySelectorAll<HTMLButtonElement>('[data-deep-toc] button')[1].click();
		expect(heading.scrollIntoView).toHaveBeenCalledTimes(1);
		await until(() => !!target.querySelector('[data-answer-body] a[href="https://s2.example/p"]'));
		// what it read is one line above the report, closed
		expect(target.querySelector('[data-deep-panel]')!.hasAttribute('open')).toBe(false);
		expect(textOf(target, '[data-answer-followup]')).toContain('到对话里继续追问');
		// 抽查出处 reads the rest of what was kept of each page: the run has only its start
		expect(api.getAnswerExcerpts).not.toHaveBeenCalled();
		target.querySelector<HTMLButtonElement>('[data-answer-check-open]')!.click();
		await until(() => !!document.querySelector('[data-answer-check]'));
		expect(api.getAnswerExcerpts).toHaveBeenCalledWith('t', 'chat1');
		await until(() => document.querySelector('[data-answer-check]')!.textContent!.includes('摘录的后半段'));
	});
});
