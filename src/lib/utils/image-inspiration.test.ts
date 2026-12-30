import { describe, expect, it } from 'vitest';
import {
	INSPIRATION_RATIO_TOLERANCE,
	inspirationFrame,
	inspirationSize,
	inspirationTemplate,
	type InspirationItem
} from './image-inspiration';
import { closestRatio } from './image-gallery';
import { imageFrameFromSettings } from './workspace-image-generation';

const item = (changes: Partial<InspirationItem> = {}): InspirationItem => ({
	id: '1',
	title: '雨夜霓虹',
	category: '海报设计',
	subcategory: '城市海报',
	width: 1024,
	height: 1536,
	prompt: '一张雨夜霓虹海报',
	negative: '',
	needs_reference: false,
	has_blanks: false,
	thumb: 'abc',
	...changes
});
const frameOf = (width: number, height: number) => inspirationFrame({ width, height })?.id ?? 'auto';

describe('inspirationFrame', () => {
	it('takes the nearest named frame, near ones included', () => {
		expect(frameOf(1024, 1536)).toBe('portrait');
		// 3:4 and 4:5, the most common shapes in the collection
		expect(frameOf(1728, 2304)).toBe('portrait');
		expect(frameOf(1122, 1402)).toBe('portrait');
		expect(frameOf(941, 1672)).toBe('story');
		expect(frameOf(1200, 1200)).toBe('square');
		expect(frameOf(1600, 1200)).toBe('landscape');
		expect(frameOf(1672, 941)).toBe('wide');
	});

	it('leaves a strip or a panorama on 自动', () => {
		expect(frameOf(600, 2400)).toBe('auto');
		expect(frameOf(2520, 1080)).toBe('auto');
	});

	it('lets a model with more ratios take the exact one', () => {
		expect(
			closestRatio(inspirationSize({ width: 1728, height: 2304 }), ['1:1', '2:3', '3:4', '4:5'], INSPIRATION_RATIO_TOLERANCE)
		).toBe('3:4');
	});
});

describe('inspirationTemplate', () => {
	it('becomes a template the workbench loads with the same words and frame', () => {
		const template = inspirationTemplate(item({ width: 900, height: 1200, negative: '水印' }), 5);
		expect(template).toMatchObject({
			name: '雨夜霓虹',
			tags: ['海报设计', '城市海报'],
			createdAt: 5,
			updatedAt: 5,
			config: { prompt: '一张雨夜霓虹海报', negativePrompt: '水印' }
		});
		expect(imageFrameFromSettings(template.config.size, template.config.aspectRatio)).toEqual({ frame: 'portrait' });
	});

	it('says nothing about a frame it does not have, and never repeats a tag', () => {
		const template = inspirationTemplate(item({ width: 600, height: 2400, category: '随手拍', subcategory: '随手拍' }));
		expect(template.config).toEqual({ prompt: '一张雨夜霓虹海报' });
		expect(template.tags).toEqual(['随手拍']);
	});
});
