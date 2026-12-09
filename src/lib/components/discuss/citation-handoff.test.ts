import { describe, expect, it } from 'vitest';
import type { DiscussAsk } from '$lib/apis/discussions';
import { HANDOFF_CONTEXT_MAX, HANDOFF_TEXT_MAX } from '$lib/utils/handoff';
import { discussionDraft } from './citation-handoff';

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
