import { describe, expect, it } from 'vitest';
import { titleFromContent } from './index';

describe('titleFromContent', () => {
	it('reads the title the server sends as JSON, and a plain line', () => {
		expect(titleFromContent('{"title": "🍪 巧克力曲奇做法"}')).toBe('🍪 巧克力曲奇做法');
		expect(titleFromContent('好的 {"title": "🎮 游戏开发心得"} ')).toBe('🎮 游戏开发心得');
		expect(titleFromContent('"🚀 发布流程"')).toBe('🚀 发布流程');
	});

	it('is empty when no title fits, so a note keeps its own', () => {
		expect(titleFromContent('{"title": ""}')).toBe('');
		expect(titleFromContent(undefined)).toBe('');
	});
});
