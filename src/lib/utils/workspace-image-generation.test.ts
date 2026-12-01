import { describe, expect, it } from 'vitest';

import {
	IMAGE_FRAME_PRESETS,
	WORKSPACE_IMAGE_SIZE_PRESETS,
	getRecommendedImageSizes,
	imageFrameFromSettings,
	imageFrameRequest,
	isImageFrameChoice,
	isImageFrameRatio
} from './workspace-image-generation';

describe('image frames (画幅)', () => {
	it('are the chat panel frames, 自动 first', () => {
		expect(IMAGE_FRAME_PRESETS.map((preset) => [preset.id, preset.labelZh, preset.ratio, preset.size])).toEqual([
			['auto', '自动', null, null],
			['square', '方形', '1:1', '1024x1024'],
			['portrait', '竖版', '2:3', '1024x1536'],
			['story', '故事版', '9:16', null],
			['landscape', '横版', '3:2', '1536x1024'],
			['wide', '宽屏', '16:9', null]
		]);
		expect(WORKSPACE_IMAGE_SIZE_PRESETS).toEqual(['1024x1024', '1024x1536', '1536x1024']);
	});

	it('ask for a standard size, a ratio alone, or nothing at all', () => {
		expect(imageFrameRequest('auto')).toEqual({});
		expect(imageFrameRequest('square')).toEqual({ size: '1024x1024' });
		expect(imageFrameRequest('portrait')).toEqual({ size: '1024x1536' });
		expect(imageFrameRequest('landscape')).toEqual({ size: '1536x1024' });
		expect(imageFrameRequest('story')).toEqual({ aspect_ratio: '9:16' });
		expect(imageFrameRequest('wide')).toEqual({ aspect_ratio: '16:9' });
		expect(imageFrameRequest('custom', ' 1344x768 ')).toEqual({ size: '1344x768' });
		expect(imageFrameRequest('custom', '')).toEqual({});
	});

	it('read back from saved settings: standard sizes, other pixels, ratios, or nothing', () => {
		expect(imageFrameFromSettings('1024x1536', '2:3')).toEqual({ frame: 'portrait' });
		expect(imageFrameFromSettings('1536X1024', undefined)).toEqual({ frame: 'landscape' });
		expect(imageFrameFromSettings('1024x1024', '1:1')).toEqual({ frame: 'square' });
		// the pixel presets older builds offered are custom sizes now
		expect(imageFrameFromSettings('2048x3072', '2:3')).toEqual({ frame: 'custom', customSize: '2048x3072' });
		expect(imageFrameFromSettings(undefined, '16:9')).toEqual({ frame: 'wide' });
		expect(imageFrameFromSettings('', '9:16')).toEqual({ frame: 'story' });
		expect(imageFrameFromSettings(undefined, '4:3')).toBeNull();
		expect(imageFrameFromSettings('auto', undefined)).toBeNull();
		expect(imageFrameFromSettings(undefined, undefined)).toBeNull();
	});

	it('know their own names and ratios', () => {
		expect(isImageFrameChoice('wide')).toBe(true);
		expect(isImageFrameChoice('custom')).toBe(true);
		expect(isImageFrameChoice('1024x1536')).toBe(false);
		expect(isImageFrameChoice(undefined)).toBe(false);
		expect(isImageFrameRatio('16:9')).toBe(true);
		expect(isImageFrameRatio('2:3')).toBe(true);
		expect(isImageFrameRatio('4:3')).toBe(false);
		expect(isImageFrameRatio(null)).toBe(false);
	});

	it('recommend only the standard sizes for a custom size', () => {
		expect(getRecommendedImageSizes('', { limit: 3 })).toEqual(['1024x1024', '1024x1536', '1536x1024']);
		expect(getRecommendedImageSizes('1000x1500', { limit: 1 })).toEqual(['1024x1536']);
		expect(getRecommendedImageSizes('3072x2048', { minPixels: 1_500_000 })).toEqual(['1536x1024', '1024x1536']);
	});
});
