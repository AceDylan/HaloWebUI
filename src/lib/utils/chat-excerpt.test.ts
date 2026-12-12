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
	it('validates source ids and creates portable filenames', () => {
		const source = { chatId: 'chat-1', messageId: 'm_2' };
		expect(noteSource({ excerpt: source })).toEqual(source);
		expect(noteSource({ excerpt: { ...source, chatId: '../settings' } })).toBeNull();
		expect(noteSource(null)).toBeNull();
		expect(markdownFileName('a/b: c')).toBe('a b c.md');
		expect(markdownFileName('...')).toBe('摘录.md');
	});
});
