import { describe, expect, it } from 'vitest';
import {
	directoryRows,
	excerptText,
	selectedExcerpt,
	noteSource,
	markdownFileName
} from './chat-excerpt';

describe('chat excerpts', () => {
	it('keeps formatted text and excludes hidden blocks, non-text parts and inline image data', () => {
		const content = [
			{ type: 'image_url', text: 'not text' },
			{
				type: 'text',
				text: '<details id="k" type=\'tool_calls\'>internal</details><THINK>trace</THINK>    code'
			},
			{ text: '![x](data:image/png;base64,abc=)\n<thinking>still thinking' }
		];
		expect(excerptText(content, 'assistant')).toBe('    code\n![x]([图片数据已省略])\n');
		expect(excerptText('Start<details type="reasoning">secret', 'assistant')).toBe('Start');
		expect(excerptText('How to use <think>?', 'user')).toBe('How to use <think>?');
	});
	it('selects in conversation order and rejects unavailable, incomplete or off-branch rows', () => {
		const rows = directoryRows({
			currentId: 'last',
			messages: {
				q: { role: 'user', content: 'question', parentId: 'sys' },
				sys: { role: 'system', content: 'instructions', parentId: 'q' },
				a: { role: 'assistant', content: 'answer\n\n    indent', parentId: 'q' },
				b: { role: 'assistant', content: 'other', parentId: 'q' },
				last: { role: 'assistant', content: 'draft', done: false, parentId: 'a' }
			}
		});
		const excerpt = (...ids: string[]) => selectedExcerpt(rows, new Set(ids), 'chat', 'title');
		expect(excerpt('a', 'q')).toEqual({
			chatId: 'chat',
			messageId: 'q',
			title: 'title',
			content: '## 提问\n\nquestion\n\n## 回复\n\nanswer\n\n    indent'
		});
		expect(excerpt('a')?.content).toBe('answer\n\n    indent');
		for (const id of ['sys', 'missing', 'last', 'b']) expect(excerpt('a', id)).toBeNull();
	});
	it('reads a completion notice as the heading of the report under it, not as a question', () => {
		const notice = (runId: string) =>
			`[后台任务完成通知] officlaude 运行 ${runId} 已结束，状态：success，Claude 会话：f111。`;
		const report =
			'✅ 官方 Claude 运行 r-1 · 已完成\nclaude-opus-5-5 · Claude 会话 f111 · $0.64 · 9 轮 · 21m6s\n\n## 结论\n\n**已经上线**，共改 3 处。';
		const rows = directoryRows({
			currentId: 'n2',
			messages: {
				q: { role: 'user', content: '修一下登录页' },
				started: { role: 'assistant', content: '已交给 官方 Claude 在后台做', parentId: 'q' },
				n1: { role: 'user', content: notice('r-1'), parentId: 'started' },
				a1: { role: 'assistant', content: report, parentId: 'n1' },
				q2: { role: 'user', content: '再改一下标题', parentId: 'a1' },
				t: {
					role: 'user',
					content: '[协作任务结论] 「改标题」已完成，下面是结论。',
					hermes_notice: { source: 'team', run_id: 'team:t1:1' },
					parentId: 'q2'
				},
				a2: { role: 'assistant', content: '标题改好了', parentId: 't' },
				// Its report has not come yet.
				n2: { role: 'user', content: notice('r-2'), parentId: 'a2' }
			}
		});
		expect(rows.map(({ id, role, report }) => [id, role, report])).toEqual([
			['q', 'user', undefined],
			['started', 'assistant', undefined],
			['a1', 'assistant', '✅ 官方 Claude 已完成 · 21 分 6 秒'],
			['q2', 'user', undefined],
			['a2', 'assistant', '🤝 协作「改标题」已完成 · 负责人的结论'],
			['n2', 'user', '✅ 官方 Claude 已完成']
		]);
		const a1 = rows.find((row) => row.id === 'a1')!;
		expect(a1.preview).toBe('结论 已经上线，共改 3 处。');
		expect(a1.text).toContain('运行 r-1'); // a run id still finds its report
		expect(rows.at(-1)!.selectable).toBe(false);
		expect(selectedExcerpt(rows, new Set(['a1']), 'chat', 't')?.content).toBe(report);
	});
	it('validates source ids and creates portable filenames', () => {
		const source = { chatId: 'chat-1', messageId: 'm_2' };
		expect(noteSource({ excerpt: source })).toEqual(source);
		expect(noteSource({ excerpt: { ...source, chatId: '../settings' } })).toBeNull();
		expect(noteSource(null)).toBeNull();
		expect(markdownFileName('a/b: c')).toBe('a b c.md');
		expect(markdownFileName('...')).toBe('摘录.md');
	});
});
