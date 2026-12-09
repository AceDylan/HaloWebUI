import { describe, expect, it } from 'vitest';
import type { DiscussAsk } from '$lib/apis/discussions';
import { HANDOFF_CONTEXT_MAX, HANDOFF_TEXT_MAX } from '$lib/utils/handoff';
import { discussionDraft, discussionTeamDraft } from './citation-handoff';

const url = 'https://example.org/doc?rev=9#section';
const make = (content: string) => ({
	question: '查证', conclusion: { content }, research: { sources: [
		{ n: 3, title: '真实\n来源', url }, { n: 7, title: '不用', url: 'https://unused.example/' },
		{ n: 5, title: '无效', url: 'file:///non-web' }, { n: 9, title: '引文', url: 'https://long.example/' + 'x'.repeat(14000) }
	] }
} as DiscussAsk);

describe.each(['chat', 'answer'] as const)('%s discussion handoff', (target) => {
	it('keeps complete original URLs and labels, without renumbering or importing code/uncited sources', () => {
		const ask = make('引用 [3] 和 [3]。 `[7]`\n```md\n[7]\n```\n字面链接 [7](https://other.example/)。 [5] [9]');
		const text = discussionDraft(ask, target);
		expect(text).toContain('[3] 真实 来源 ' + url);
		expect(text.split(url)).toHaveLength(2);
		expect(text).not.toMatch(/unused\.example|file:\/\/|long\.example/);
		expect(text).toContain('部分引用未附');
	});
	it('reserves room for the source row and marks a clipped conclusion', () => {
		const ask = make('据 [3]。' + '长结论'.repeat(9000));
		const text = discussionDraft(ask, target);
		expect(text.length).toBeLessThanOrEqual(target === 'chat' ? HANDOFF_TEXT_MAX : HANDOFF_CONTEXT_MAX);
		expect(text).toContain('[3] 真实 来源 ' + url);
		expect(text).toContain('结论已截短');
		expect(text.endsWith('我想继续问：')).toBe(target === 'chat');
	});
	it('keeps a pre-linked citation only when its number and URL match, and declines ambiguous note titles', () => {
		const ask = make(`[[3]](${url} "来源") [7](https://other.example/) 参见《选型》。`);
		ask.notes = [
			{ n: 1, title: '选型', path: 'A/选型.md', verificationStatus: 'human_verified' },
			{ n: 2, title: '选型', path: 'B/选型.md', verificationStatus: 'ai_draft' }
		];
		const text = discussionDraft(ask, target);
		expect(text).toContain('[3] 真实 来源 ' + url);
		expect(text).not.toMatch(/unused.example|A\/选型|B\/选型/);
		expect(text).toContain('部分引用未附');
	});
	it('adds no appendix when there is no citation', () => {
		expect(discussionDraft(make('普通结论。'), target)).not.toMatch(/引用的资料|部分引用/);
	});
});

it('reserves complete, cited rows for a long answer passed to either destination draft', async () => {
	const { answerContinuation } = await import('./citation-handoff');
	const { goalWithBackground, handOff, takeHandoff } = await import('$lib/utils/handoff');
	const { research } = make('');
	const run = { question: '问'.repeat(8000), assistant: { name: '助手' }, answer: { content: '结论 [3]。' + '文'.repeat(22000) }, research };

	const map = new Map<string, string>();
	const storage = { getItem: (k: string) => map.get(k) ?? null, removeItem: (k: string) => map.delete(k), setItem: (k: string,v: string) => { map.set(k,v); } };
	for (const to of ['discuss', 'teams'] as const) {
		const from = { kind: 'answer' as const, id: 'abc', title: '精答'.repeat(100) };
		const entry = answerContinuation(run as import('$lib/apis/answers').AnswerRun, to, from);
		handOff(storage, { to, ...entry, from });
		const got = takeHandoff(storage, to)!;
		expect(got.send).toBe(false);
		expect(got.context.length).toBeLessThanOrEqual(HANDOFF_CONTEXT_MAX);
		expect(got.context).toContain('[3] 真实 来源 ' + url);
		expect(got.context).not.toContain('unused.example');
		expect(got.context).toContain('全文见原精答');
		expect(got.from?.id).toBe('abc');
		if (to === 'teams') {
			const boardGoal = goalWithBackground(got.text, got.context, got.from);
			expect(boardGoal.length).toBeLessThanOrEqual(4000);
			expect(boardGoal).toContain(got.context);
		}
	}
});

it('matches a prose link by exact URL only when its original number is unique', async () => {
	const { citationEvidence } = await import('./citation-handoff');
	const sources = [{ n: 4, title: '原文', url, excerpt: '' }];
	const body = `参考 [官方文档](${url})。`;
	expect(citationEvidence(body, sources).web).toEqual([{ n: 4, title: '原文', url }]);
	expect(citationEvidence(body, [...sources, { ...sources[0], n: 6 }])).toMatchObject({ omitted: true, web: [] });
	expect(citationEvidence(`!改用 [9](${url})`, sources)).toMatchObject({ omitted: true, web: [] });
});

it('uses spare team goal space for the original question without dropping a short conclusion', async () => {
	const { goalWithBackground } = await import('$lib/utils/handoff');
	const from = { kind: 'discuss' as const, id: 'd', title: '选型' };
	for (const length of [3000, 8000]) {
		const ask = { ...make('采用标准方案。'), question: '问'.repeat(length) };
		const { text, context } = discussionTeamDraft(ask, from);
		const goal = goalWithBackground(text, context, from);
		expect(goal.length).toBeLessThanOrEqual(4000);
		expect(goal).toContain('讨论结论：\n采用标准方案。');
		if (length === 3000) expect(text).toContain(ask.question);
		else expect(text).toContain('原问题中段已省略');
	}
});
