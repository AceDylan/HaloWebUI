import { marked } from 'marked';
import { describe, expect, it } from 'vitest';

import type { DiscussAsk } from '$lib/apis/discussions';
import {
	defaultLead,
	cardDesigning,
	cardHtml,
	withCard,
	applyEvent,
	conclusionAnswer,
	domainOf,
	linkCitations,
	discussionMarkdown,
	hermesHandoffPrompt,
	modelById,
	modeSpec,
	parseSections,
	retryText,
	roundsOf,
	sectionKind,
	signoffText,
	adaptText,
	tokens,
	turnStatusText,
	askActivity,
	askWorked,
	resumeLabel,
	roundsSpoken,
	runStepsOf
} from './model';

const ask = (over: Partial<DiscussAsk> = {}): DiscussAsk => ({
	id: 'm1',
	userMessageId: 'u1',
	question: '用哪个数据库？',
	lang: 'zh',
	mode: 'roundtable',
	rounds: 2,
	seats: [
		{ id: 's1', model: 'a', name: 'a', label: 'a', role: '' },
		{ id: 's2', model: 'b', name: 'b', label: 'b', role: '怀疑派' }
	],
	moderator: { model: 'c', name: 'c' },
	status: 'running',
	round: 1,
	turns: [
		{ id: 'r1-s2', round: 1, seat: 's2', status: 'streaming', content: '' },
		{ id: 'r1-s1', round: 1, seat: 's1', status: 'streaming', content: 'Post' }
	],
	interjections: [],
	conclusion: { status: 'waiting', content: '', model: 'c', name: 'c' },
	previousConclusions: [],
	startedAt: 1,
	usage: {},
	...over
});

describe('applyEvent', () => {
	it('appends text at the offset it was sent for', () => {
		const { asks, stale } = applyEvent([ask()], {
			kind: 'delta',
			chatId: 'c',
			askId: 'm1',
			v: 2,
			parts: [
				{ t: 'r1-s1', o: 4, x: 'gres' },
				{ t: 'r1-s2', o: 0, x: '不' }
			]
		});
		expect(stale).toBe(false);
		expect(asks[0].turns.find((t) => t.id === 'r1-s1')!.content).toBe('Postgres');
		expect(asks[0].turns.find((t) => t.id === 'r1-s2')!.content).toBe('不');
	});

	it('rewrites from an earlier offset and flags a gap as stale', () => {
		const rewritten = applyEvent([ask()], { kind: 'delta', chatId: 'c', askId: 'm1', v: 2, parts: [{ t: 'r1-s1', o: 0, x: 'My' }] });
		expect(rewritten.asks[0].turns[1].content).toBe('My');
		const gap = applyEvent([ask()], { kind: 'delta', chatId: 'c', askId: 'm1', v: 2, parts: [{ t: 'r1-s1', o: 9, x: 'x' }] });
		expect(gap.stale).toBe(true);
		expect(gap.asks[0].turns[1].content).toBe('Post');
	});

	it('does not mutate the asks it was given', () => {
		const before = [ask()];
		applyEvent(before, { kind: 'delta', chatId: 'c', askId: 'm1', v: 2, parts: [{ t: 'r1-s1', o: 4, x: '!' }] });
		expect(before[0].turns[1].content).toBe('Post');
	});

	it('streams the conclusion and takes turn results and the end status', () => {
		let asks = [ask({ status: 'concluding' })];
		asks = applyEvent(asks, { kind: 'delta', chatId: 'c', askId: 'm1', v: 3, parts: [{ t: 'conclusion', o: 0, x: '## 结论' }] }).asks;
		expect(asks[0].conclusion.content).toBe('## 结论');
		expect(asks[0].conclusion.status).toBe('streaming');
		asks = applyEvent(asks, {
			kind: 'turn',
			chatId: 'c',
			askId: 'm1',
			v: 4,
			turn: { id: 'r1-s2', status: 'error', error: 'quota', content: '' }
		}).asks;
		expect(asks[0].turns[0]).toMatchObject({ status: 'error', error: 'quota' });
		asks = applyEvent(asks, { kind: 'end', chatId: 'c', askId: 'm1', v: 5, status: 'done' }).asks;
		expect(asks[0].status).toBe('done');
	});

	it('takes whole states and adds asks it has not seen', () => {
		const second = ask({ id: 'm2', question: '那备份呢？' });
		const { asks } = applyEvent([ask()], { kind: 'state', chatId: 'c', askId: 'm2', v: 1, ask: second });
		expect(asks.map((a) => a.id)).toEqual(['m1', 'm2']);
		const unknown = applyEvent([ask()], { kind: 'delta', chatId: 'c', askId: 'zz', v: 1, parts: [] });
		expect(unknown.stale).toBe(true);
	});
});

describe('conclusions', () => {
	const content = '## 结论\n用 **Postgres**。\n\n## 共识\n- 备份\n\n## 分歧\n- 是否分库\n## 各方立场\n- **a** — 支持\n## 下一步\n- 压测';

	it('splits sections and knows their kinds', () => {
		const sections = parseSections(content);
		expect(sections.map((s) => s.title)).toEqual(['结论', '共识', '分歧', '各方立场', '下一步']);
		expect(sections.map((s, i) => sectionKind(s.title, i))).toEqual(['answer', 'agree', 'disagree', 'positions', 'next']);
		expect(sectionKind('Disagreements', 2)).toBe('disagree');
		expect(sectionKind('随便', 0)).toBe('answer');
		expect(conclusionAnswer(content)).toBe('用 **Postgres**。');
		expect(conclusionAnswer('没有标题')).toBe('没有标题');
	});
});

describe('helpers', () => {
	it('orders rounds and seats, names rounds by format', () => {
		const rounds = roundsOf(ask());
		expect(rounds).toHaveLength(1);
		expect(rounds[0].turns.map((t) => t.seat)).toEqual(['s1', 's2']);
		expect(modeSpec('debate').roundName(1, 3)).toBe('立论');
		expect(modeSpec('debate').roundName(3, 3)).toBe('总结陈词');
		expect(modeSpec('nope').value).toBe('roundtable');
	});

	it('finds models by selection id or id and formats tokens', () => {
		const models = [{ id: 'x.gpt', selection_id: 'modelref::gpt' }];
		expect(modelById(models, 'modelref::gpt')?.id).toBe('x.gpt');
		expect(modelById(models, 'x.gpt')?.id).toBe('x.gpt');
		expect(tokens(950)).toBe('950');
		expect(tokens(12345)).toBe('12k');
		expect(tokens(1500)).toBe('1.5k');
	});

	it('exports a whole discussion as Markdown', () => {
		const done = ask({
			status: 'done',
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: '用 Postgres' },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'error', content: '', error: 'quota' }
			],
			conclusion: { status: 'done', content: '## 结论\n好', model: 'c', name: 'c' }
		});
		const md = discussionMarkdown('数据库', [done]);
		expect(md).toContain('# 数据库');
		expect(md).toContain('### 第 1 轮 · 各自作答');
		expect(md).toContain('**a**\n\n用 Postgres');
		expect(md).toContain('（未能发言：quota）');
		expect(md).toContain('### 主持人结论（c）');
		expect(md).toContain('b（怀疑派）');
	});
});

describe('discussion Markdown snapshot', () => {
	it.each(['stopped', 'interrupted', 'error'] as const)('preserves partial text and provenance in a %s question', (status) => {
		const partial = ask({
			status,
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'stopped', content: '这段被停止：《项目》 [9]。' },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'error', content: '这段中途失败。', error: 'offline' }
			],
			interjections: [{ afterRound: 1, at: 1, text: '我的补充。' }],
			conclusion: { status: 'stopped', name: '主持', model: 'm', content: '只写了开头：《重名》。' },
			research: { status: 'done', queries: [], sources: [{ n: 9, title: '实际出处', url: 'https://example.com/nine', excerpt: '网页私密正文' }] },
			notes: [
				{ n: 1, title: '项目', path: '生活/项目.md', excerpt: '不要分享笔记正文' },
				{ n: 2, title: '未引用', path: '私有/未引用.md' },
				{ n: 3, title: '重名', path: '甲/重名.md' },
				{ n: 4, title: '重名', path: '乙/重名.md' }
			]
		});
		const text = discussionMarkdown('主题', [partial]);
		for (const s of ['发言不完整','这段被停止','中途出错：offline','这段中途失败','我的补充','主持人结论（主持 · 未完成）',
			'只写了开头','[9] [实际出处](https://example.com/nine)','生活/项目.md','无法唯一对应']) expect(text).toContain(s);
		for (const s of ['网页私密正文','不要分享笔记正文','私有/','甲/','乙/']) expect(text).not.toContain(s);
	});

	it('marks an in-progress snapshot and does not invent a conclusion', () => {
		const text = discussionMarkdown('主题', [ask()]);
		expect(text).toContain('讨论中（未完成）');
		expect(text).toContain('发言中；发言不完整');
		expect(text).toContain('Post');
		expect(text).toContain('尚无结论正文');
	});
});

describe('section separators', () => {
	it('drops --- lines between sections', () => {
		const sections = parseSections('## 结论\n好\n\n---\n## 共识\n- a\n***\n');
		expect(sections.map((s) => s.body)).toEqual(['好', '- a']);
	});
});


describe('citations', () => {
	const sources = [
		{ n: 1, title: 'Postgres "docs"', url: 'https://www.postgresql.org/docs', excerpt: '' },
		{ n: 2, title: 'Mongo', url: 'https://mongodb.com', excerpt: '' }
	];
	it('links note numbers outside code only', () => {
		const md = '用 Postgres [1]，也可以 [2][1]。代码 `a[1]` 不动：\n```\nx[2]\n```\n[3] 不是资料，[1](http://x) 已是链接';
		const out = linkCitations(md, sources);
		expect(out).toContain('Postgres [[1]](https://www.postgresql.org/docs "Postgres \'docs\'")');
		expect(out).toContain('[[2]](https://mongodb.com "Mongo")[[1]](');
		expect(out).toContain('`a[1]`');
		expect(out).toContain('x[2]');
		expect(out).toContain('[3] 不是资料');
		expect(out).toContain('[1](http://x)');
		expect(linkCitations('a [1]', [])).toBe('a [1]');
	});
	it('keeps a link whole in a table when the title or address has a "|"', () => {
		const md = '| 产品 | 历史 | 备注 |\n|---|---|---|\n| ChatGPT | 可搜索[1][2] | 按套餐 |\n\n正文[1]';
		const html = marked.parse(
			linkCitations(md, [
				{ n: 1, title: 'Finding your\nchats | OpenAI', url: 'https://help.openai.com/a', excerpt: '' },
				{ n: 2, title: 'C:\\docs\\', url: 'https://x.com/?q=a|b', excerpt: '' }
			])
		) as string;
		expect(html.match(/title="Finding your chats \| OpenAI">\[1\]<\/a>/g)).toHaveLength(2);
		expect(html).toContain('<a href="https://x.com/?q=a%7Cb" title="C:\\docs\\">[2]</a></td>');
		expect(html).toContain('<td>按套餐</td>');
	});
	it('names domains', () => {
		expect(domainOf('https://www.postgresql.org/docs')).toBe('postgresql.org');
		expect(domainOf('not a url')).toBe('not a url');
	});
});

describe('hand-off to Hermes and the Markdown copy', () => {
	const done = (research: DiscussAsk['research'] = null) =>
		ask({
			status: 'done',
			research,
			conclusion: { status: 'done', content: '## 结论\n用 Postgres [1]。', model: 'c', name: 'c' }
		});

	it('carries the question and the conclusion, and no source list when nothing was looked up', () => {
		const text = hermesHandoffPrompt(done());
		expect(text).toContain('问题：用哪个数据库？');
		expect(text).toContain('## 结论\n用 Postgres [1]。');
		expect(text).not.toContain('查到的资料');
	});

	it('lists the sources the [n] marks point at', () => {
		const research = {
			status: 'done' as const,
			queries: ['postgres vs mongodb'],
			sources: [
				{ n: 1, title: 'PostgreSQL 文档', url: 'https://www.postgresql.org/docs/', excerpt: '…' },
				{ n: 2, title: '', url: 'https://example.com/a', excerpt: '…' }
			]
		};
		const text = hermesHandoffPrompt(done(research));
		expect(text).toContain('讨论时查到的资料（结论里的 [n] 指这些）：\n[1] PostgreSQL 文档 https://www.postgresql.org/docs/\n[2] example.com https://example.com/a');
		const md = discussionMarkdown('选型', [done(research)]);
		expect(md).toContain('### 引用的网页\n\n- [1] [PostgreSQL 文档](https://www.postgresql.org/docs/)');
		expect(md).not.toContain('example.com/a');
	});
});

describe('retry wait', () => {
	it('counts down to the next try and takes over the turn status', () => {
		const retry = { n: 2, of: 3, reason: '限流', until: 120_000 };
		expect(retryText(retry, 100)).toBe('限流，20 秒后重试（2/3）');
		expect(retryText(retry, 130)).toBe('限流，正在重试（2/3）');
		expect(retryText(null)).toBe('');
		expect(turnStatusText({ status: 'waiting', retry }, 100)).toBe('限流，20 秒后重试（2/3）');
		expect(turnStatusText({ status: 'waiting', retry: null })).toBe('等待发言');
		expect(turnStatusText({ status: 'error', retry })).toBe('未能发言');
	});
});

describe('结论卡片', () => {
	it('is designing until AGY could no longer be at it, and shows only once ready', () => {
		expect(cardDesigning({ status: 'designing', startedAt: 100_000 }, 200)).toBe(true);
		expect(cardDesigning({ status: 'designing', startedAt: 100_000 }, 100 + 7 * 60)).toBe(false);
		expect(cardDesigning({ status: 'ready' })).toBe(false);
		expect(cardDesigning(null)).toBe(false);
		expect(cardHtml({ status: 'ready', html: '<section></section>' })).toBe('<section></section>');
		expect(cardHtml({ status: 'ready', html: ' ' })).toBe('');
		expect(cardHtml({ status: 'failed', html: '<section></section>' })).toBe('');
	});

	it('goes after the text the way a chat reply carries it', () => {
		expect(withCard('正文\n', '<p>x</p>')).toBe('正文\n\n````html\n<p>x</p>\n````');
		expect(withCard('正文', '')).toBe('正文');
	});
});

describe('参与者复核 and adaptive rounds', () => {
	it('names the check section', () => {
		expect(sectionKind('参与者复核', 5)).toBe('check');
		expect(sectionKind('Participant check', 5)).toBe('check');
	});
	it('says how the check went', () => {
		const item = (status: string) => ({ seat: 's', name: 'a', status, text: '' }) as any;
		expect(signoffText(null)).toBe('');
		expect(signoffText({ status: 'running', items: [item('waiting')] })).toBe('参与者复核中…');
		expect(signoffText({ status: 'done', items: [item('ok'), item('ok'), item('error')] })).toBe('2 位参与者确认无误');
		expect(signoffText({ status: 'done', items: [item('ok'), item('objection')] })).toBe('1 位参与者提了异议');
		expect(signoffText({ status: 'done', items: [item('error')] })).toBe('');
	});
	it('says why the rounds changed', () => {
		expect(adaptText(null)).toBe('');
		expect(adaptText({ kind: 'early', round: 2, planned: 3 })).toBe('第 2 轮大家都表示同意，提前收尾（原定 3 轮）');
		expect(adaptText({ kind: 'agreed', round: 1, planned: 2, reason: '都选 Postgres' })).toBe('第一轮大家说法一致，没有开第二轮：都选 Postgres');
		expect(adaptText({ kind: 'extra', round: 3, planned: 2 })).toBe('第 2 轮仍有人反对，自动加了第 3 轮');
	});
});

describe('runStepsOf (the starcore rail, page and card alike)', () => {
	const key = (a: DiscussAsk, now?: number) => runStepsOf(a, now).map((s) => `${s.key}:${s.state}`);

	it('talks with its rounds counted from the turns, then concludes', () => {
		const going = ask();
		expect(key(going)).toEqual(['talk:active', 'conclude:pending']);
		const talk = runStepsOf(going).find((s) => s.key === 'talk')!;
		expect(talk.meter).toEqual({ done: 0, total: 2, current: 1 });
		expect(talk.note).toBe('第 1/2 轮');
		expect(askActivity(going)).toBe('b、a 在发言');
		const spoken = ask({
			round: 2,
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: 'x' },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'error', content: '' },
				{ id: 'r2-s1', round: 2, seat: 's1', status: 'streaming', content: '' }
			]
		});
		expect(roundsSpoken(spoken)).toBe(1);
		expect(runStepsOf(spoken).find((s) => s.key === 'talk')!.meter).toEqual({ done: 1, total: 2, current: 2 });
		// stopped mid-round: what was spoken, nothing at work
		expect(runStepsOf({ ...spoken, status: 'stopped' }).find((s) => s.key === 'talk')!.meter).toEqual({ done: 1, total: 2 });
	});

	it('shows matching and the notes only when the question has them, and the picture once concluded', () => {
		const matching = ask({ matching: { status: 'running' }, research: { status: 'waiting', queries: [], sources: [] }, turns: [], round: 0 });
		expect(key(matching)).toEqual(['match:active', 'research:pending', 'talk:pending', 'conclude:pending']);
		expect(askActivity(matching)).toBe('在给每个席位匹配助手');
		const now = 1_000_000;
		const drawing = ask({
			status: 'done',
			matching: { status: 'done' },
			conclusion: { status: 'done', content: '结论', model: 'c', name: 'c' },
			illustration: { status: 'generating', step: 'draw', startedAt: (now - 5) * 1000 }
		});
		expect(key(drawing, now)).toEqual(['match:done', 'talk:done', 'conclude:done', 'picture:active']);
	});

	it('shows live research progress and partial-completion notes without leaking stale progress when stopped', () => {
		const queriesOnly = ask({
			turns: [],
			round: 0,
			research: { status: 'running', queries: ['postgres vs mongodb', '事务'], found: 0, sources: [] }
		});
		expect(runStepsOf(queriesOnly).find((s) => s.key === 'research')).toMatchObject({
			state: 'active',
			note: '2 个搜索词'
		});

		const foundSome = ask({
			turns: [],
			round: 0,
			research: { status: 'running', queries: ['postgres vs mongodb'], found: 5, sources: [] }
		});
		expect(runStepsOf(foundSome).find((s) => s.key === 'research')).toMatchObject({
			state: 'active',
			note: '已找到 5 篇'
		});

		const partialDone = ask({
			status: 'done',
			research: {
				status: 'done',
				queries: ['postgres vs mongodb'],
				found: 5,
				note: '1 个搜索词超时，已用查到的资料',
				sources: [
					{ n: 1, title: 'PG', url: 'https://postgresql.org', excerpt: '' },
					{ n: 2, title: 'Mongo', url: 'https://mongodb.com', excerpt: '' }
				]
			},
			conclusion: { status: 'done', content: '结论', model: 'c', name: 'c' }
		});
		expect(runStepsOf(partialDone).find((s) => s.key === 'research')).toMatchObject({
			state: 'done',
			note: '2 个来源 · 部分未查完'
		});

		const cleanDone = ask({
			...partialDone,
			research: { ...partialDone.research!, note: null }
		});
		expect(runStepsOf(cleanDone).find((s) => s.key === 'research')?.note).toBe('2 个来源');

		const stopped = ask({
			status: 'stopped',
			turns: [],
			round: 0,
			research: { status: 'stopped', queries: ['postgres'], found: 3, sources: [] }
		});
		const stoppedStep = runStepsOf(stopped).find((s) => s.key === 'research')!;
		expect(stoppedStep.state).toBe('stopped');
		expect(stoppedStep.note).toBeUndefined();

		const empty = ask({
			turns: [],
			round: 0,
			research: { status: 'empty', queries: ['postgres'], found: 2, sources: [] }
		});
		expect(runStepsOf(empty).find((s) => s.key === 'research')?.note).toBe('没查到');

		const errored = ask({
			turns: [],
			round: 0,
			research: { status: 'error', queries: ['postgres'], found: 1, sources: [], error: 'timeout' }
		});
		expect(runStepsOf(errored).find((s) => s.key === 'research')?.note).toBe('没查成');

		const skipped = ask({
			turns: [],
			round: 0,
			research: { status: 'skipped', queries: [], found: 0, sources: [] }
		});
		expect(runStepsOf(skipped).find((s) => s.key === 'research')).toMatchObject({
			state: 'skipped',
			note: '不需要'
		});
	});

	it('marks where a question ended: the talk when it stopped mid-round, the conclusion when that failed', () => {
		const stopped = ask({ status: 'stopped', turns: [{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: 'x' }] });
		expect(key(stopped)).toEqual(['talk:stopped', 'conclude:pending']);
		expect(resumeLabel('stopped')).toBe('从停下的地方继续');
		const failed = ask({
			status: 'error',
			turns: [{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: 'x' }],
			conclusion: { status: 'error', content: '', model: 'c', name: 'c', error: 'boom' }
		});
		expect(key(failed)).toEqual(['talk:done', 'conclude:failed']);
		expect(resumeLabel('error')).toBe('从出错处继续');
	});

	it('counts the time the question worked, not the hours before 再讨论一轮', () => {
		const hours = 5 * 3600_000;
		const more = ask({
			status: 'done',
			startedAt: 1_000,
			endedAt: hours + 40_000,
			turns: [
				{ id: 'r1-s1', round: 1, seat: 's1', status: 'done', content: 'x', startedAt: 1_000, endedAt: 21_000 },
				{ id: 'r1-s2', round: 1, seat: 's2', status: 'done', content: 'y', startedAt: 1_000, endedAt: 11_000 },
				{ id: 'r2-s1', round: 2, seat: 's1', status: 'done', content: 'z', startedAt: hours, endedAt: hours + 30_000 }
			],
			conclusion: { status: 'done', content: '结论', model: 'c', name: 'c', startedAt: hours + 30_000, endedAt: hours + 40_000 }
		});
		expect(askWorked(more)).toBe(60);
	});
});

describe('defaultLead', () => {
	const m = (id: string, lead = false) => ({ id, name: id, info: { meta: { discussion_profile: lead ? { lead: true } : null } } });

	it('takes the model whose card says it may lead, else the first claude / gpt, else the first', () => {
		expect(defaultLead([m('deepseek-chat'), m('gpt-chat'), m('kimi-chat', true)])?.id).toBe('kimi-chat');
		expect(defaultLead([m('deepseek-chat'), m('gpt-chat')])?.id).toBe('gpt-chat');
		expect(defaultLead([m('deepseek-chat'), m('kimi-chat')])?.id).toBe('deepseek-chat');
		expect(defaultLead([])).toBeUndefined();
	});

	it('prefers one the caller does not rule out (a moderator off the seats)', () => {
		const models = [m('gpt-chat', true), m('claude-chat', true), m('kimi-chat')];
		expect(defaultLead(models, (x) => x.id === 'gpt-chat')?.id).toBe('claude-chat');
		expect(defaultLead(models, () => true)?.id).toBe('gpt-chat');
	});
});

it('keeps other seats outside a stopped code fence and prints legal note-path punctuation literally', () => {
	const partial = ask({
		status: 'interrupted',
		turns: [
			{ id: '1', round: 1, seat: 's1', status: 'stopped', content: '代码：\n```ts\nlet n = 1;' },
			{ id: '2', round: 1, seat: 's2', status: 'done', content: '参考《版本#2》。' }
		],
		notes: [{ n: 7, title: '版本#2', path: '设计/版本#2 [新]`修订`.md', excerpt: '隐藏正文' }]
	});
	const md = discussionMarkdown('话题', [partial]);
	expect(md).toContain('let n = 1;\n```\n\n**b**');
	expect(md).toContain('`` 设计/版本#2 [新]`修订`.md ``');
	expect(md).not.toContain('隐藏正文');
});

it('does not export a private note path or research URL mentioned only in a tilde code sample', () => {
	const text = discussionMarkdown('主题', [ask({
		turns: [{ id:'1', round: 1, seat:'s1', status:'stopped', content:'~~~md\n《私人笔记》 [1]' }],
		interjections: [{text: '准备阶段补充', afterRound: 0, at: 1}],
		notes: [{n:1, title:'私人笔记', path:'秘密/私人.md'}],
		research: {status:'done', queries:[], sources:[{n:1, title:'未引用', url:'https://example.com/private', excerpt:''}]}
	})]);
	expect(text).not.toContain('秘密/');
	expect(text).not.toContain('https://example.com/private');
	expect(text.indexOf('准备阶段补充')).toBeGreaterThan(-1);
	expect(text.indexOf('准备阶段补充')).toBeLessThan(text.indexOf('第 1 轮'));
});
