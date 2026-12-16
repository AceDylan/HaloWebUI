import { describe, expect, it } from 'vitest';

import {
	inferModelCapabilities,
	isDedicatedImageGenerationModel,
	isJudgeOnlyModel,
	isVideoGenerationModel
} from './model-capabilities';

describe('judgment models', () => {
	it.each([
		'jev-latest',
		'94dae559.jev-latest',
		'modelref::openai::personal::id:94dae559::jev-latest',
		'gemini-decision',
		'gemini-decision-1',
		'17d19850.gemini-decision-2',
		'models/gemini-decision-2',
		'modelref::gemini::personal::id:17d19850::gemini-decision'
	])('recognizes %j', (id) => {
		expect(isJudgeOnlyModel(id)).toBe(true);
	});

	it.each(['jevons-7b', 'gemini-decisionx', 'gemini-chat', 'gemini-flash', '', null])(
		'leaves %j alone',
		(id) => {
			expect(isJudgeOnlyModel(id)).toBe(false);
		}
	);
});

describe('image generation model capability inference', () => {
	it('separates the Gemini image alias from the Flash chat alias', () => {
		expect(isDedicatedImageGenerationModel('gemini-image')).toBe(true);
		expect(isDedicatedImageGenerationModel('media.gemini-image')).toBe(true);
		expect(isDedicatedImageGenerationModel('gemini-flash')).toBe(false);
	});
	it('does not classify grok imagine video as image generation', () => {
		expect(isDedicatedImageGenerationModel('grok-imagine-video')).toBe(false);
		expect(inferModelCapabilities('grok-imagine-video').imageGen).toBe(false);
	});

	it('still classifies grok imagine image as image generation', () => {
		expect(isDedicatedImageGenerationModel('grok-imagine-image')).toBe(true);
		expect(inferModelCapabilities('grok-imagine-image').imageGen).toBe(true);
	});

	it('classifies Gemini 3 image preview models as dedicated image generation', () => {
		for (const modelId of [
			'google/gemini-3-pro-image-preview',
			'gemini-3.1-flash-image-preview',
			'gemini-3.0-pro-image-4k'
		]) {
			expect(isDedicatedImageGenerationModel(modelId)).toBe(true);
			expect(inferModelCapabilities(modelId).imageGen).toBe(true);
		}
	});

	it('does not classify non-image Gemini 3 models as dedicated image generation', () => {
		expect(isDedicatedImageGenerationModel('google/gemini-3-pro-preview')).toBe(false);
		expect(isDedicatedImageGenerationModel('gemini-3-pro-vision')).toBe(false);
	});
});

describe('isVideoGenerationModel', () => {
	it.each([
		'sora-2',
		'openai/sora-2-pro',
		'conn.sora-2',
		'veo-3',
		'google/veo-3.0-generate-preview',
		'kling-v2',
		'klingai-v1',
		'minimax-hailuo-02',
		'doubao-seedance-1-0-pro',
		'vidu-2.0',
		'viduq1',
		'runway-gen3',
		'pika-2.0',
		'cogvideox-5b',
		'hunyuanvideo',
		'grok-imagine-video',
		'wan2.1-t2v-14b',
		'wan2.1-i2v',
		'wan2.1-v2v',
		' Google/VEO-3 '
	])('identifies %j as a dedicated video model', (id) => {
		expect(isVideoGenerationModel(id)).toBe(true);
	});

	it.each([
		'gpt-chat',
		'grok-chat',
		'deepseek-chat',
		'gemini-chat',
		'qwen-vl-max',
		'clever-chat',
		'sparkling-chat',
		'individual-chat',
		'pikachu-chat',
		'videogame-chat',
		'sora/gpt-chat',
		''
	])('leaves %j outside the dedicated video models', (id) => {
		expect(isVideoGenerationModel(id)).toBe(false);
	});
});
