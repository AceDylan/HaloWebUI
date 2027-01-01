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
	digAnswer: vi.fn(),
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
	api.getAnswerExcerpts.mockResolvedValue({ excerpts: {} });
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
		// what was kept of each page is read whole for 核对数字 and 抽查出处: the run has only its start
		await until(() => api.getAnswerExcerpts.mock.calls.length === 1);
		await sleep(20);
		// 18% stands only in the part the run does not have: nothing is lost
		expect(target.querySelector('[data-answer-figures]')).toBeFalsy();
		target.querySelector<HTMLButtonElement>('[data-answer-check-open]')!.click();
		await until(() => !!document.querySelector('[data-answer-check]'));
		expect(api.getAnswerExcerpts).toHaveBeenCalledWith('t', 'chat1');
		await until(() => document.querySelector('[data-answer-check]')!.textContent!.includes('摘录的后半段'));
	});

	describe('补查没查清的', () => {
		const REPORT = '## 结论\n\n值得装 [1]。\n\n## 电芯区别\n\n主要看循环寿命有多长 [2]。\n\n## 还没查清的\n\n- **电芯区别：** 循环寿命实测';
		const written = (deep: Partial<DeepResearch> = {}, over: Partial<DeepRun> = {}) => {
			const base = researching();
			return {
				...base,
				status: 'done',
				endedAt: Date.now(),
				research: { ...base.research!, status: 'done' },
				answer: { status: 'done', content: REPORT, startedAt: 1, endedAt: 2 },
				deep: {
					...base.deep,
					researched: true,
					questions: [base.deep.questions[0], question('q2', '电芯有什么区别？', { title: '电芯区别', status: 'thin', sources: [2], missing: ['循环寿命实测'] })],
					limits: { ...base.deep.limits, digs: 3, dig_searches: 4, dig_sources: 8 },
					...deep
				},
				...over
			} as DeepRun;
		};
		const digOf = (over: Over = {}) => ({ q: 'q2', status: 'running', step: 'searching', queries: ['循环寿命 实测'], found: 0, startedAt: Date.now(), ...over }) as never;
		const cleared = (over: Partial<DeepRun> = {}) =>
			written(
				{
					questions: [researching().deep.questions[0], question('q2', '电芯有什么区别？', { title: '电芯区别', status: 'done', sources: [2, 3], digs: 1 })],
					dig: digOf({ status: 'done', step: null, added: 1, cleared: true, endedAt: Date.now() }),
					digs: [{ q: 'q2', at: Date.now(), added: 1, cleared: true, missing: [], card: true }]
				},
				over
			);

		it('looks into the one question again, and the report stays readable meanwhile', async () => {
			stores.settings.set({ playLayer: false } as never); // the buttons are there without 游戏点缀
			api.getAnswer.mockResolvedValue(detail(written()));
			api.digAnswer.mockResolvedValue(detail(written({ dig: digOf() }, { executionId: 'worker2' }), { running: true }));
			const target = await mount();
			await until(() => !!target.querySelector('[data-deep-dig]'));
			expect(textOf(target, '[data-deep-dig] header')).toContain('还有 1 题没查清');
			expect(textOf(target, '[data-deep-dig] header')).toContain('最多再搜 4 次、读 8 页');
			expect(target.querySelectorAll('[data-deep-dig-row]').length).toBe(1);
			expect(!!target.querySelector('[data-halo-star-map]')).toBe(false);
			target.querySelector<HTMLButtonElement>('[data-deep-dig-start]')!.click();
			await until(() => !!target.querySelector('[data-deep-dig-now]'));
			expect(api.digAnswer).toHaveBeenCalledWith('t', 'chat1', 'q2');
			expect(textOf(target, '[data-deep-dig-now]')).toBe('在搜「循环寿命 实测」');
			expect(textOf(target, '[data-answer-status]')).toBe('补查中');
			expect(target.querySelector('[data-answer-answer]')!.getAttribute('data-answer-answer')).toBe('done');

			// stopping it says so of the 补查, not of the report
			const stopped = written({ dig: digOf({ status: 'stopped', step: null, endedAt: 2 }) }, { executionId: 'worker2' });
			api.stopAnswer.mockResolvedValue({ ...detail(stopped), stopped: true, stop_state: 'stopped' });
			target.querySelector<HTMLButtonElement>('[data-deep-dig-stop]')!.click();
			await until(() => toasts.success.mock.calls.length > 0);
			expect(api.stopAnswer).toHaveBeenCalledWith('t', 'chat1', 'worker2');
			expect(textOf(target, '[data-deep-dig-result]')).toContain('停下了，报告没动');
			expect(!!target.querySelector('[data-deep-dig-start]')).toBe(true);
		});

		it('says what came of it, and offers the chat the new text', async () => {
			stores.settings.set({} as never);
			const from = { origin: { chatId: 'chat0' } } as never;
			api.getAnswer.mockResolvedValue({ ...detail(cleared(from)), report: { run_id: 'm1', message_id: 'x', chat_id: 'chat0' } });
			const target = await mount();
			await until(() => !!target.querySelector('[data-answer-outdated]'));
			expect(textOf(target, '[data-deep-dig-result]')).toContain('「电芯区别」查清了，新加 1 个网页');
			expect(textOf(target, '[data-deep-dig-stale]')).toContain('卡片');
			await until(() => target.querySelectorAll('[data-halo-star-map] li[data-clear="true"]').length === 2);
			expect(!!target.querySelector('[data-deep-dig-start]')).toBe(false);
			await until(() => !!target.querySelector('[data-deep-dig-show]'));
			api.reportBackAnswer.mockResolvedValue({});
			api.getAnswer.mockResolvedValue({ ...detail(cleared(from)), report: { run_id: 'm1', message_id: 'y', chat_id: 'chat0', edition: 1 } });
			target.querySelector<HTMLButtonElement>('[data-answer-bring]')!.click();
			await until(() => !target.querySelector('[data-answer-outdated]'));
			expect(textOf(target, '[data-answer-delivery]')).toContain('已发回原对话');
		});

		it('is not there when everything was found, nor for a report from before it', async () => {
			const all = written({ questions: [researching().deep.questions[0]] });
			api.getAnswer.mockResolvedValue(detail(all));
			let target = await mount();
			await until(() => !!target.querySelector('[data-answer-answer]'));
			expect(!!target.querySelector('[data-deep-dig]')).toBe(false);
			app!.$destroy();
			document.body.innerHTML = '';
			const old = written({ limits: researching().deep.limits });
			api.getAnswer.mockResolvedValue(detail(old));
			target = await mount();
			await until(() => !!target.querySelector('[data-answer-answer]'));
			expect(!!target.querySelector('[data-deep-dig]')).toBe(false);
		});
	});
});
