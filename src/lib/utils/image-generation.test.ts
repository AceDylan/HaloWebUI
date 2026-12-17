import { describe, expect, it } from 'vitest';

import {
	GROK_IMAGE_ASPECT_RATIO_OPTIONS,
	getNativeAspectRatioOptions,
	isKnownNativeAspectRatio,
	nativeAspectRatioLabel,
	pickDefaultImageModel
} from './image-generation';

describe('pickDefaultImageModel', () => {
	const gemini = { id: 'gemini-image', provider: 'gemini', generation_mode: 'gemini_generate_content_image' };
	const gpt = { id: 'gpt-image-2', provider: 'openai', generation_mode: 'openai_images' };
	const offiagy = { id: 'offiagy-image', provider: 'offiagy' };

	it('takes gpt-image when the list starts with another model', () => {
		expect(pickDefaultImageModel([gemini, gpt])).toBe(gpt);
		expect(pickDefaultImageModel([offiagy, gemini, { id: 'relay/GPT-Image-1', generation_mode: 'openai_images' }]))
			.toMatchObject({ id: 'relay/GPT-Image-1' });
	});

	it('prefers the OpenAI route, then the first model that is not offiagy', () => {
		const dalle = { id: 'dall-e-3', provider: 'openai' };
		expect(pickDefaultImageModel([gemini, dalle])).toBe(dalle);
		const grok = { id: 'grok-imagine', provider: 'grok' };
		expect(pickDefaultImageModel([offiagy, grok, gemini])).toBe(grok);
		expect(pickDefaultImageModel([offiagy])).toBe(offiagy);
		expect(pickDefaultImageModel([])).toBeNull();
	});
});

describe('native aspect ratios', () => {
	const gemini = { provider: 'gemini', generation_mode: 'gemini_generate_content_image' };
	const grok = { provider: 'grok', generation_mode: 'xai_images', supports_resolution: true };

	it('gives Gemini only the ratios it draws, 自动 first', () => {
		const values = getNativeAspectRatioOptions(gemini).map((option) => option.value);
		expect(values).toEqual(['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']);
		for (const dropped of ['2:1', '1:2', '19.5:9', '9:19.5', '20:9', '9:20']) expect(values).not.toContain(dropped);
	});

	it("keeps Grok's own table", () => {
		expect(getNativeAspectRatioOptions(grok).map((option) => option.value)).toEqual(
			GROK_IMAGE_ASPECT_RATIO_OPTIONS.map((option) => option.value)
		);
	});

	it('names the ratios the frames have, as gpt-image shows them', () => {
		const named = Object.fromEntries(
			getNativeAspectRatioOptions(gemini).map((option) => [option.value, option.name?.zh ?? null])
		);
		expect(named).toMatchObject({ auto: '自动', '1:1': '方形', '2:3': '竖版', '9:16': '故事版', '3:2': '横版', '16:9': '宽屏', '4:5': null });
		expect(nativeAspectRatioLabel('9:16')).toBe('故事版 9:16');
		expect(nativeAspectRatioLabel('auto')).toBe('自动');
		expect(nativeAspectRatioLabel('4:5')).toBe('4:5');
		expect(nativeAspectRatioLabel('16:9', (_zh, en) => en)).toBe('Wide 16:9');
	});

	it('knows the ratios of either table', () => {
		expect(isKnownNativeAspectRatio('21:9')).toBe(true);
		expect(isKnownNativeAspectRatio('19.5:9')).toBe(true);
		expect(isKnownNativeAspectRatio('7:3')).toBe(false);
	});
});
