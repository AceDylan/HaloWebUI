import { describe, expect, it } from 'vitest';

import type { AnswerRun, DeepResearch } from '$lib/apis/answers';
import {
	actionSentence,
	answerActivity,
	answerContext,
	answerWorked,
	applyEvent,
	cutOffLine,
	deepSpent,
	isConfirming,
	isDrawing,
	isLive,
	retryLabel,
	runStepsOf,
	stagesOf,
	statusLabel
} from './model';
import { pictureError, pictureState, PICTURE_STALE_SECONDS } from '$lib/components/discuss/model';

const run = (over: Partial<AnswerRun> = {}): AnswerRun => ({
	id: 'm1',
	userMessageId: 'u1',
	question: '押金条款有什么风险？',
	lang: 'zh',
	status: 'routing',
	planner: { model: 'conn.gpt-chat', name: 'gpt-chat' },
	webAllowed: true,
	plan: { status: 'running', startedAt: 1 },
	assistant: null,
	research: null,
	answer: { status: 'waiting', content: '' },
	startedAt: 1,
	...over
});

describe('stagesOf', () => {
	it('starts with the dispatcher reading the library', () => {
		const stages = stagesOf(run());
		expect(stages.map((s) => [s.key, s.state])).toEqual([
			['route', 'active'],
			['assistant', 'waiting'],
			['answer', 'waiting']
		]);
		expect(stages[0].note).toContain('gpt-chat');
	});

	it('names what was done to the assistant and shows the web step only when planned', () => {
		const going = run({
			status: 'researching',
			plan: { status: 'done', action: 'create', webSearch: true },
			assistant: { id: 'a1', name: '合同审查', action: 'create', saved: true },
			research: { status: 'running', queries: [], sources: [] }
		});
		expect(stagesOf(going).map((s) => [s.key, s.state, s.label])).toEqual([
			['route', 'done', '理解问题'],
			['assistant', 'done', '新建助手'],
			['research', 'active', '联网查资料'],
			['answer', 'waiting', '作答']
		]);
		const done = run({
			status: 'done',
			plan: { status: 'done', action: 'update', webSearch: true },
			assistant: { id: 'a1', name: '合同审查', action: 'update', saved: true },
			research: { status: 'done', queries: [], sources: [{ n: 1, title: 'x', url: 'https://x', excerpt: '' }] },
			answer: { status: 'done', content: '答' }
		});
		const stages = stagesOf(done);
		expect(stages[1].label).toBe('升级助手');
		expect(stages[2].note).toBe('1 个来源');
		expect(stages[3].state).toBe('done');
	});

	it('surfaces live research progress and partial-completion notes in stagesOf and runStepsOf', () => {
		const withQueries = run({
			status: 'researching',
			plan: { status: 'done', action: 'use', webSearch: true },
			assistant: { id: 'a1', name: '合同审查', action: 'use', saved: true },
			research: { status: 'running', queries: ['租房押金 法律规定', '押金退还 期限'], found: 0, sources: [] }
		});
		expect(stagesOf(withQueries).find((s) => s.key === 'research')?.note).toBe('2 个搜索词');
		expect(runStepsOf(withQueries).find((s) => s.key === 'research')?.note).toBe('2 个搜索词');

		const withFound = run({
			...withQueries,
			research: { status: 'running', queries: ['租房押金 法律规定', '押金退还 期限'], found: 4, sources: [] }
		});
		expect(stagesOf(withFound).find((s) => s.key === 'research')?.note).toBe('已找到 4 篇');
		expect(runStepsOf(withFound).find((s) => s.key === 'research')?.note).toBe('已找到 4 篇');

		const partialDone = run({
			status: 'done',
			plan: { status: 'done', action: 'use', webSearch: true },
			assistant: { id: 'a1', name: '合同审查', action: 'use', saved: true },
			research: {
				status: 'done',
				queries: ['租房押金 法律规定'],
				found: 2,
				note: '时间不够，跳过二次补查',
				sources: [
					{ n: 1, title: 'a', url: 'https://a.example', excerpt: '' },
					{ n: 2, title: 'b', url: 'https://b.example', excerpt: '' }
				]
			},
			answer: { status: 'done', content: '答' }
		});
		expect(stagesOf(partialDone).find((s) => s.key === 'research')?.note).toBe('2 个来源 · 部分未查完');
		expect(runStepsOf(partialDone).find((s) => s.key === 'research')?.note).toBe('2 个来源 · 部分未查完');

		const stopped = run({
			status: 'stopped',
			plan: { status: 'done', action: 'use', webSearch: true },
			assistant: { id: 'a1', name: '合同审查', action: 'use', saved: true },
			research: { status: 'stopped', queries: ['租房押金'], found: 3, sources: [] }
		});
		expect(stagesOf(stopped).find((s) => s.key === 'research')?.note).toBe('');
		expect(runStepsOf(stopped).find((s) => s.key === 'research')?.note).toBeUndefined();
	});

	it('marks the steps a stopped run never reached as skipped', () => {
		const stopped = run({ status: 'stopped', plan: { status: 'stopped' } });
		expect(stagesOf(stopped).map((s) => s.state)).toEqual(['stopped', 'skipped', 'skipped']);
		const failed = run({
			status: 'error',
			plan: { status: 'error', action: 'direct' },
			assistant: { id: 'p', name: 'gpt-chat', action: 'direct', saved: true },
			answer: { status: 'error', content: '', startedAt: 2, error: 'boom' }
		});
		expect(stagesOf(failed).map((s) => s.state)).toEqual(['error', 'done', 'error']);
		expect(isLive('answering')).toBe(true);
		expect(isLive('interrupted')).toBe(false);
	});
});

describe('applyEvent', () => {
	it('appends deltas at their offset and asks for a reload when it fell behind', () => {
		let current = run({ status: 'answering', answer: { status: 'streaming', content: '' } });
		current = applyEvent(current, { kind: 'delta', chatId: 'c', runId: 'm1', offset: 0, text: '押金' }).run!;
		current = applyEvent(current, { kind: 'delta', chatId: 'c', runId: 'm1', offset: 2, text: '要写清' }).run!;
		expect(current.answer.content).toBe('押金要写清');
		// a replay from the start replaces
		current = applyEvent(current, { kind: 'delta', chatId: 'c', runId: 'm1', offset: 0, text: '重来' }).run!;
		expect(current.answer.content).toBe('重来');
		expect(applyEvent(current, { kind: 'delta', chatId: 'c', runId: 'm1', offset: 9, text: 'x' }).stale).toBe(true);
		expect(applyEvent(null, { kind: 'delta', chatId: 'c', offset: 0, text: 'x' }).stale).toBe(true);
	});

	it('takes whole states, answer flags and the end', () => {
		const next = run({ status: 'answering' });
		expect(applyEvent(run(), { kind: 'state', chatId: 'c', run: next }).run).toBe(next);
		const thinking = applyEvent(next, { kind: 'answer', chatId: 'c', runId: 'm1', answer: { thinking: true } }).run!;
		expect(thinking.answer.thinking).toBe(true);
		expect(applyEvent(thinking, { kind: 'end', chatId: 'c', runId: 'm1', status: 'done' }).run!.status).toBe('done');
		// another run's events change nothing
		expect(applyEvent(next, { kind: 'end', chatId: 'c', runId: 'other', status: 'done' }).run!.status).toBe('answering');
	});
});

describe('texts', () => {
	it('says what happened and hands the answer on with its sources', () => {
		expect(actionSentence('create', '合同审查')).toBe('新建了「合同审查」');
		expect(actionSentence('direct', 'gpt-chat')).toBe('由 gpt-chat 直接回答');
		const done = run({
			assistant: { id: 'a1', name: '合同审查', action: 'use', saved: true },
			research: { status: 'done', queries: [], sources: [{ n: 1, title: '押金规定', url: 'https://law.example', excerpt: '' }] },
			answer: { status: 'done', content: '要写清退还期限 [1]' }
		});
		expect(answerContext(done)).toBe('问题：押金条款有什么风险？\n\n「合同审查」的回答：\n要写清退还期限 [1]\n\n资料：\n[1] 押金规定 https://law.example');
	});
});

describe('结论配图 in the steps', () => {
	const answered = (illustration: AnswerRun['illustration']) =>
		run({ status: 'done', plan: { status: 'done' }, answer: { status: 'done', content: '答' }, illustration });

	it('adds 配图 once answered: active while drawn, then done or failed', () => {
		const now = 1_000_000;
		const drawing = answered({ status: 'generating', step: 'draw', startedAt: (now - 20) * 1000 });
		expect(isDrawing(drawing, now)).toBe(true);
		expect(stagesOf(drawing, now).at(-1)).toEqual({ key: 'picture', label: '配图', state: 'active', note: '在画图 · 20s' });
		expect(stagesOf(answered({ status: 'ready', url: '/x', seconds: 41.6 }), now).at(-1)).toMatchObject({ state: 'done', note: '42s' });
		expect(stagesOf(answered({ status: 'failed', error: 'x' }), now).at(-1)).toMatchObject({ state: 'error', note: '没画成' });
		expect(stagesOf(answered(null), now).map((s) => s.key)).not.toContain('picture');
	});

	it('reads a picture cut off by a restart as failed, not drawn forever', () => {
		const now = 1_000_000;
		const stale = answered({ status: 'generating', startedAt: (now - PICTURE_STALE_SECONDS - 1) * 1000 });
		expect(pictureState(stale.illustration, now)).toBe('failed');
		expect(pictureError(stale.illustration, now)).toBe('配图被中断（服务重启）');
		expect(isDrawing(stale, now)).toBe(false);
		expect(stagesOf(stale, now).at(-1)).toMatchObject({ key: 'picture', state: 'error' });
	});
});

describe('runStepsOf (the starcore rail, page and card alike)', () => {
	const key = (r: AnswerRun, now?: number) => runStepsOf(r, now).map((s) => `${s.key}:${s.state}`);

	it('speaks the shared vocabulary: waiting is pending, an error is failed', () => {
		expect(key(run())).toEqual(['route:active', 'assistant:pending', 'answer:pending']);
		const failed = run({
			status: 'error',
			plan: { status: 'error', action: 'direct' },
			assistant: { id: 'p', name: 'gpt-chat', action: 'direct', saved: true },
			answer: { status: 'error', content: '', startedAt: 2, error: 'boom' }
		});
		expect(key(failed)).toEqual(['route:failed', 'assistant:done', 'answer:failed']);
	});

	it('marks where a stopped run ended; the steps after it read as not reached, not skipped', () => {
		const stopped = run({
			status: 'stopped',
			plan: { status: 'done', action: 'use', webSearch: true },
			assistant: { id: 'a1', name: '合同审查', action: 'use', saved: true },
			research: null
		});
		expect(key(stopped)).toEqual(['route:done', 'assistant:done', 'research:stopped', 'answer:pending']);
		// a step that said it was not needed stays skipped
		const notNeeded = run({
			status: 'error',
			plan: { status: 'done', action: 'use', webSearch: true },
			assistant: { id: 'a1', name: '合同审查', action: 'use', saved: true },
			research: { status: 'skipped', queries: [], sources: [] }
		});
		expect(key(notNeeded)).toEqual(['route:done', 'assistant:done', 'research:skipped', 'answer:failed']);
	});

	it('between two steps, the one its status names is at work', () => {
		const answering = run({
			status: 'answering',
			plan: { status: 'done', action: 'use' },
			assistant: { id: 'a1', name: '合同审查', action: 'use', saved: true },
			answer: { status: 'waiting', content: '' }
		});
		expect(key(answering)).toEqual(['route:done', 'assistant:done', 'answer:active']);
		expect(answerActivity(answering)).toBe('合同审查 在回答');
		expect(answerActivity(run())).toBe('gpt-chat 在从助手库挑最合适的助手');
		expect(retryLabel(answering)).toBe('让「合同审查」重新回答');
		expect(retryLabel(run({ status: 'stopped' }))).toBe('重新开始');
	});
});

describe('answerWorked', () => {
	it('is the time the parts took, not the days a run waited before it was answered again', () => {
		// 理解问题 on 11-26, 重试 on 11-28: the run keeps its first start
		const day = 24 * 3600_000;
		const retried = run({
			status: 'done',
			startedAt: 1_000,
			endedAt: 2 * day + 28_000,
			plan: { status: 'done', startedAt: 1_000, endedAt: 12_000 },
			answer: { status: 'done', content: '答', startedAt: 2 * day + 1_000, endedAt: 2 * day + 28_000 }
		});
		expect(answerWorked(retried)).toBe(38);
		// older records without part times: the run's own start and end
		expect(answerWorked(run({ status: 'done', plan: { status: 'done' }, startedAt: 1_000, endedAt: 43_000 }))).toBe(42);
		// at work: the open part runs to now
		expect(answerWorked(run({ plan: { status: 'running', startedAt: 1_000 } }), 31)).toBe(30);
	});
});

describe('深度研究', () => {
	const question = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `标题${id}`, text: `问题${id}？`, status: 'waiting', sources: [], findings: 0, missing: [], ...over });
	const deep = (over: Partial<DeepResearch> = {}): DeepResearch => ({
		title: '',
		questions: [question('q1'), question('q2')] as DeepResearch['questions'],
		confirmed: true,
		rounds: [],
		researched: false,
		sections: [],
		spent: { searches: 0, seconds: 0, tokens: 0, providers: {} },
		limits: { questions: 6, rounds: 3, searches: 18, sources: 40, seconds: 600 },
		notes: [],
		resumed: 0,
		...over
	});
	const steps = (r: AnswerRun) => runStepsOf(r).map((s) => `${s.key}:${s.state}`);
	const planned = { status: 'done' as const, startedAt: 1, endedAt: 2 };

	it('waits for the user between two runs: neither at work nor over', () => {
		const waiting = run({ status: 'confirming', plan: planned, deep: deep({ confirmed: false }) });
		expect(isConfirming(waiting) && !isLive(waiting.status)).toBe(true);
		expect(steps(waiting)).toEqual(['route:done', 'assistant:active', 'research:pending', 'answer:pending']);
		expect(answerActivity(waiting)).toContain('你确认后开始查');
		expect(steps(run({ status: 'planning', deep: deep({ confirmed: false, questions: [] }) }))[0]).toBe('route:active');
	});

	it('says which round it is in and what it is looking for', () => {
		const going = run({
			status: 'researching',
			plan: planned,
			research: { status: 'running', queries: [], sources: [{ n: 1, title: 'x', url: 'https://x', excerpt: '' }] },
			deep: deep({
				questions: [question('q1', { status: 'reading' }), question('q2', { status: 'searching' })] as DeepResearch['questions'],
				rounds: [{ n: 1, status: 'done', queries: [] }, { n: 2, status: 'running', queries: [] }]
			})
		});
		expect(steps(going)).toEqual(['route:done', 'assistant:done', 'research:active', 'answer:pending']);
		expect(stagesOf(going)[2].note).toBe('第 2 轮 · 1 篇');
		expect(answerActivity(going)).toBe('第 2 轮补查：在搜「标题q1」等 2 个');
	});

	it('counts the sections while it writes, and marks a cut-off run where it stopped', () => {
		const sections = [
			{ key: 'summary', title: '结论', status: 'done' as const },
			{ key: 'q1', title: '标题q1', status: 'writing' as const }
		];
		const writing = run({ status: 'answering', plan: planned, answer: { status: 'streaming', content: '## 结论' }, deep: deep({ researched: true, sections }) });
		expect(stagesOf(writing)[3].note).toBe('1/2 节');
		expect(answerActivity(writing)).toBe('在写「标题q1」');
		expect(statusLabel('answering', writing.deep)).toBe('写报告');
		expect(retryLabel(writing)).toBe('接着写');
		const cut = run({ status: 'interrupted', plan: planned, research: { status: 'stopped', queries: [], sources: [] }, deep: deep() });
		expect(steps(cut)).toEqual(['route:done', 'assistant:done', 'research:stopped', 'answer:pending']);
		expect(retryLabel(cut)).toBe('接着查');
		expect(retryLabel(run({ status: 'stopped', deep: deep({ confirmed: false, questions: [] }) }))).toBe('重新拆问题');
	});

	it('says that a run cut off by a restart goes on by itself, while it still will', () => {
		const at = 1_790_000_000;
		const cut = (over: Partial<NonNullable<AnswerRun['deep']>>) => run({ status: 'interrupted', endedAt: at * 1000, deep: deep(over) });
		expect(cutOffLine(cut({}), at + 10)).toContain('会自己接着做');
		expect(cutOffLine(cut({}), at + 600)).toContain('可以接着做');
		expect(cutOffLine(cut({ resumed: 2 }), at + 10)).toContain('可以接着做');
		expect(cutOffLine(run({ status: 'interrupted' }), at)).toBe('服务重启打断了这次回答');
	});

	it('names only the search sources that have a quota or a price', () => {
		const spent = { searches: 14, seconds: 200, tokens: 9, providers: { baidu: 6, zhihu: 5, zhipu: 1, 'zhipu-mcp': 1, exa: 0 } };
		expect(deepSpent(deep({ spent }), 31)).toBe('搜了 14 次 · 读到 31 篇 · 百度 6 次 · 智谱 2 次');
		expect(deepSpent(deep(), 0)).toBe('');
	});
});
