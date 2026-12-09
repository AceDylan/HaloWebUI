import { describe, expect, it } from 'vitest';

import {
	findCitedParagraph,
	paragraphLink,
	splitParagraphs
} from './cited-paragraph';

describe('cited paragraph', () => {
	it('splits text into paragraphs and cuts long ones', () => {
		expect(splitParagraphs('a\n\nb\nc')).toEqual(['a', 'b', 'c']);
		const long = '这是一个很长的句子。'.repeat(80);
		const pieces = splitParagraphs(long);
		expect(pieces.length).toBeGreaterThan(1);
		expect(pieces.every((piece) => piece.length <= 600)).toBe(true);
	});

	it('finds the paragraph that covers the claim', () => {
		const documents = [
			{ document: '无关的开头。\n\n上海明天有小雨，气温 8 到 13 度。' },
			{ document: '北京今天晴，最高气温 12 摄氏度，最低零下 2 度。\n\n空气质量良好。' }
		];
		const found = findCitedParagraph('北京今天最高气温 12 摄氏度', documents);
		expect(found?.documentIndex).toBe(1);
		expect(found?.paragraph).toBe('北京今天晴，最高气温 12 摄氏度，最低零下 2 度。');
	});

	it('returns null when nothing is close or the claim is too short', () => {
		expect(findCitedParagraph('完全不相干的一句话内容', [{ document: 'apples and pears' }])).toBe(
			null
		);
		expect(findCitedParagraph('好', [{ document: '好' }])).toBe(null);
	});

	it('links a web page to the paragraph', () => {
		expect(paragraphLink('https://a.example/p#top', '短段落')).toBe(
			`https://a.example/p#:~:text=${encodeURIComponent('短段落')}`
		);
		expect(paragraphLink('/api/v1/files/1/content#page=2', 'x')).toBe(
			'/api/v1/files/1/content#page=2'
		);
	});
});
