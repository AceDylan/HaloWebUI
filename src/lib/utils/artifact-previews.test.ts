import { beforeEach, describe, expect, it, vi } from 'vitest';

const info = vi.hoisted(() => vi.fn());
vi.mock('svelte-sonner', () => ({ toast: { info } }));
vi.mock('$lib/utils', () => ({
	createMessagesList: (history: ReturnType<typeof chat>, id: string) => {
		const list: Message[] = [];
		for (let at = history.messages[id]; at; at = history.messages[at.parentId ?? '']) list.unshift(at);
		return list;
	}
}));

import { checkAnswerPreview, checkChatPreview, extractSvgPreviews } from './artifact-previews';

type Message = { id: string; role: string; content: string; parentId: string | null };

const HTML = '```html\n<h1>hi</h1>\n```';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>';

/** A chat whose answers are these, oldest first. */
const chat = (...answers: string[]) => {
	const messages: Record<string, Message> = {};
	let parentId: string | null = null;
	answers.forEach((content, i) => {
		messages[`u${i}`] = { id: `u${i}`, role: 'user', content: HTML, parentId };
		messages[`a${i}`] = { id: `a${i}`, role: 'assistant', content, parentId: `u${i}` };
		parentId = `a${i}`;
	});
	return { currentId: parentId, messages };
};

beforeEach(() => info.mockClear());

describe('checkChatPreview', () => {
	it('lets the panel open when any answer on this branch has a page or a drawing', () => {
		expect(checkChatPreview(chat(HTML, '好的'))).toBe(true);
		expect(checkChatPreview(chat('好的', `\`\`\`svg\n${SVG}\n\`\`\``))).toBe(true);
		expect(info).not.toHaveBeenCalled();
	});

	it('says there is nothing, without counting what the user pasted', () => {
		expect(checkChatPreview(chat('只有文字'))).toBe(false);
		expect(info).toHaveBeenCalledTimes(1);
		expect(info.mock.calls[0][0]).toBe('这个对话里没有可预览的网页或 SVG');
		expect(info.mock.calls[0][1].description).toBeUndefined();
	});

	it('adds why when an answer has HTML that cannot be previewed', () => {
		expect(checkChatPreview(chat(`${HTML}\n\n${HTML}`, '好的'))).toBe(false);
		expect(info.mock.calls[0][1].description).toContain('多段 HTML');
	});

	it('copes with a chat that has no messages yet', () => {
		for (const history of [undefined, null, { currentId: null, messages: {} }]) {
			expect(checkChatPreview(history)).toBe(false);
		}
	});
});

describe('checkAnswerPreview', () => {
	it('passes an answer with one page', () => {
		expect(checkAnswerPreview(`前文\n\n${HTML}`)).toBe(true);
		expect(info).not.toHaveBeenCalled();
	});

	it.each([
		['```js\nlet a = 1\n```', '没有 HTML'],
		[`${HTML}\n\n${HTML}`, '多段 HTML'],
		[`${HTML}\n\n\`\`\`css\nh1 { color: red }\n\`\`\``, '合并进同一段 HTML']
	])('says why not: %s', (answer, reason) => {
		expect(checkAnswerPreview(answer)).toBe(false);
		expect(info.mock.calls[0][0]).toContain(reason);
	});
});

describe('extractSvgPreviews', () => {
	it('lists each drawing once and skips the ones in a thinking block', () => {
		const other = SVG.replace('rect', 'path');
		expect(extractSvgPreviews(`\`\`\`svg\n${SVG}\n\`\`\`\n\n${SVG}`)).toHaveLength(1);
		expect(extractSvgPreviews(`<think>${other}</think>\n\n${SVG}`)).toHaveLength(1);
		expect(extractSvgPreviews('文字')).toEqual([]);
	});
});
