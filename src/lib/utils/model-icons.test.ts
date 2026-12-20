import { describe, expect, it } from 'vitest';

import { resolveModelIcon, applyModelIcon, modelIconUrl } from './model-icons';

describe('resolveModelIcon', () => {
	// 基础模型匹配
	it('gpt-4.1-mini direct match', () => {
		const result = resolveModelIcon({ id: 'openai/gpt-4.1-mini' });
		expect(result).toBe(modelIconUrl('gpt-4.1-mini.png'));
	});

	it('legacy OpenAI models: babbage-002 direct match', () => {
		const result = resolveModelIcon({ id: 'openai/babbage-002' });
		expect(result).toBe(modelIconUrl('babbage-002.png'));
	});

	it('legacy OpenAI models: davinci-002 direct match', () => {
		const result = resolveModelIcon({ id: 'openai/davinci-002' });
		expect(result).toBe(modelIconUrl('davinci-002.png'));
	});

	it('OpenAI embeddings: text-embedding-ada-002 direct match', () => {
		const result = resolveModelIcon({ id: 'openai/text-embedding-ada-002' });
		expect(result).toBe(modelIconUrl('text-embedding-ada-002.png'));
	});

	it('OpenAI audio: tts-1 direct match', () => {
		const result = resolveModelIcon({ id: 'openai/tts-1' });
		expect(result).toBe(modelIconUrl('tts-1.png'));
	});

	it('OpenAI audio: tts-1-hd direct match', () => {
		const result = resolveModelIcon({ id: 'openai/tts-1-hd' });
		expect(result).toBe(modelIconUrl('tts-1-hd.png'));
	});

	it('OpenAI audio: whisper-1 direct match', () => {
		const result = resolveModelIcon({ id: 'openai/whisper-1' });
		expect(result).toBe(modelIconUrl('whisper-1.png'));
	});

	it('Jev (TypeSafe) models get the TypeSafe mark, prefixed or versioned', () => {
		const icon = modelIconUrl('jev-color.png');
		expect(resolveModelIcon({ id: '94dae559.jev-latest', name: 'jev-latest' })).toBe(icon);
		expect(resolveModelIcon({ id: 'jev-1.14.0' })).toBe(icon);
		expect(resolveModelIcon({ id: 'typesafe/jev-preview' })).toBe(icon);
		expect(resolveModelIcon({ id: 'jevons-paradox' })).not.toBe(icon);
	});

	it('gpt-4o-2024-05-13 fallback to gpt-4o', () => {
		const result = resolveModelIcon({ id: 'openai/gpt-4o-2024-05-13' });
		expect(result).toBe(modelIconUrl('gpt-4o.png'));
	});

	it('gpt-4o:extended match gpt-4o', () => {
		const result = resolveModelIcon({ id: 'openai/gpt-4o:extended' });
		expect(result).toBe(modelIconUrl('gpt-4o.png'));
	});

	it('gpt-4o direct match', () => {
		const result = resolveModelIcon({ id: 'openai/gpt-4o' });
		expect(result).toBe(modelIconUrl('gpt-4o.png'));
	});

	it('o4-mini direct match', () => {
		const result = resolveModelIcon({ id: 'o4-mini' });
		expect(result).toBe(modelIconUrl('o4-mini.png'));
	});

	it('o4-mini-2025-04-16 fallback to o4-mini', () => {
		const result = resolveModelIcon({ id: 'o4-mini-2025-04-16' });
		expect(result).toBe(modelIconUrl('o4-mini.png'));
	});

	it('omni-moderation-2024-09-26 fallback to omni-moderation-latest', () => {
		const result = resolveModelIcon({ id: 'omni-moderation-2024-09-26' });
		expect(result).toBe(modelIconUrl('omni-moderation-latest.png'));
	});

	// 真实模型结构测试
	it('realistic model: gpt-4.1-mini from OpenRouter', () => {
		const model = {
			id: 'openai/gpt-4.1-mini',
			name: 'OpenAI: GPT-4.1 Mini | openrouter',
			owned_by: 'openrouter',
			originalId: 'openai/gpt-4.1-mini'
		};
		const result = resolveModelIcon(model);
		expect(result).toBe(modelIconUrl('gpt-4.1-mini.png'));
	});

	it('realistic model: gpt-4o-2024-05-13 from OpenRouter', () => {
		const model = {
			id: 'openai/gpt-4o-2024-05-13',
			name: 'OpenAI: GPT-4o (2024-05-13) | openrouter',
			owned_by: 'openrouter'
		};
		const result = resolveModelIcon(model);
		expect(result).toBe(modelIconUrl('gpt-4o.png'));
	});

	// 厂商匹配测试
	it('prefers model segment over org token (exa/kimi-k2 -> kimi)', () => {
		expect(resolveModelIcon({ id: 'exa/kimi-k2' })).toBe(
			modelIconUrl('kimi-color.png')
		);
	});

	it('openrouter org token: aion-labs/* should map to aionlabs icon', () => {
		expect(resolveModelIcon({ id: 'aion-labs/aion-1.0' })).toBe(
			modelIconUrl('aionlabs-color.svg')
		);
	});

	it('openrouter org token: arcee-ai/* should map to arcee icon', () => {
		expect(resolveModelIcon({ id: 'arcee-ai/coder-large' })).toBe(
			modelIconUrl('arcee-color.svg')
		);
	});

	it('openrouter nested org/model resolves real brand, not openrouter', () => {
		expect(resolveModelIcon({ id: 'openrouter/anthropic/claude-3.7-sonnet' })).toBe(
			modelIconUrl('claude-color.svg')
		);
	});

	// Gemini 测试
	it('gemini rules: <3 uses gemini-color', () => {
		expect(resolveModelIcon({ id: 'google/gemini-2.0-flash' })).toBe(
			modelIconUrl('gemini-color.svg')
		);
	});

	it('gemini rules: >=3 uses modern 4-color gemini icon', () => {
		const result = resolveModelIcon({ id: 'google/gemini-3.0-pro' });
		expect(result).toBe(modelIconUrl('gemini-color.svg'));
	});

	it('gemini role aliases resolve distinct icons (chat / flash / decision / image)', () => {
		expect(resolveModelIcon({ id: '09b78e68.gemini-chat', owned_by: 'google' })).toBe(
			modelIconUrl('gemini-color.svg')
		);
		expect(resolveModelIcon({ id: '17d19850.gemini-flash', owned_by: 'google' })).toBe(
			modelIconUrl('gemini-flash-color.svg')
		);
		expect(
			resolveModelIcon({ id: 'modelref::gemini::personal::id:17d19850::gemini-flash' })
		).toBe(modelIconUrl('gemini-flash-color.svg'));
		expect(resolveModelIcon({ id: '17d19850.gemini-decision', owned_by: 'google' })).toBe(
			modelIconUrl('gemini-decision-color.svg')
		);
		expect(resolveModelIcon({ id: 'gemini-decision-2', owned_by: 'google' })).toBe(
			modelIconUrl('gemini-decision-color.svg')
		);
		expect(resolveModelIcon({ id: '17d19850.gemini-image', owned_by: 'google' })).toBe(
			modelIconUrl('gemini-image-color.svg')
		);
		expect(resolveModelIcon({ id: 'gemini-nano-banana-3', owned_by: 'google' })).toBe(
			modelIconUrl('gemini-image-color.svg')
		);
	});

	it('auto-* aliases use dedicated auto icons instead of falling back to OpenAI', () => {
		expect(
			resolveModelIcon({ id: 'c153e2d2.auto-chat', name: 'auto-chat', owned_by: 'openai' })
		).toBe(modelIconUrl('auto-chat-color.svg'));
		expect(
			resolveModelIcon({ id: 'c153e2d2.auto-fast', name: 'auto-fast', owned_by: 'openai' })
		).toBe(modelIconUrl('auto-fast-color.svg'));
		expect(
			resolveModelIcon({
				id: 'modelref::openai::personal::id:c153e2d2::auto-memory',
				owned_by: 'openai'
			})
		).toBe(modelIconUrl('auto-memory-color.svg'));
		expect(
			resolveModelIcon({ id: 'c153e2d2.auto-reason', name: 'auto-reason', owned_by: 'openai' })
		).toBe(modelIconUrl('auto-reason-color.svg'));
		expect(resolveModelIcon({ id: 'auto-free', owned_by: 'openai' })).toBe(
			modelIconUrl('auto-chat-color.svg')
		);
	});

	it('gpt-image alias gets studio image icon while gpt-chat keeps OpenAI icon', () => {
		expect(
			resolveModelIcon({ id: 'c153e2d2.gpt-image', name: 'gpt-image', owned_by: 'openai' })
		).toBe(modelIconUrl('gpt-image-color.svg'));
		expect(resolveModelIcon({ id: 'gpt-image-2.6-sunburst', owned_by: 'openai' })).toBe(
			modelIconUrl('gpt-image-color.svg')
		);
		expect(resolveModelIcon({ id: 'gpt-image-2', owned_by: 'openai' })).toBe(
			modelIconUrl('gpt-image-2.png')
		);
		expect(
			resolveModelIcon({ id: '13c104eb.gpt-chat', name: 'gpt-chat', owned_by: 'openai' })
		).toBe(modelIconUrl('openai.svg'));
	});

	it('hermes-agent uses the Halo winged star-core icon while NousResearch keeps noushermes', () => {
		expect(
			resolveModelIcon({
				id: 'ee5e02db.hermes-agent',
				name: 'hermes-agent',
				owned_by: 'openai'
			})
		).toBe(modelIconUrl('hermes-agent-color.svg'));
		expect(
			resolveModelIcon({ id: 'modelref::openai::personal::id:ee5e02db::hermes-agent' })
		).toBe(modelIconUrl('hermes-agent-color.svg'));
	});

	// 其他厂商
	it('tongyi maps to qwen', () => {
		expect(resolveModelIcon({ id: 'tongyi/qwen-plus' })).toBe(
			modelIconUrl('qwen-color.svg')
		);
	});

	it('handles parentheses suffix: kwai-kolors/kolors(free) -> kolors', () => {
		expect(resolveModelIcon({ id: 'kwai-kolors/kolors(free)' })).toBe(
			modelIconUrl('kolors-color.svg')
		);
	});

	it('microsoft models fall back to copilot icon', () => {
		expect(resolveModelIcon({ id: 'microsoft/phi-4' })).toBe(
			modelIconUrl('copilot-color.svg')
		);
	});

	it('ai21labs/* should use ai21 icon (even with connection label)', () => {
		const model = {
			id: 'ai21labs/jamba-1.5-large-instruct',
			name: 'ai21labs/jamba-1.5-large-instruct | 英伟达'
		};
		expect(resolveModelIcon(model)).toBe(modelIconUrl('ai21.svg'));
	});

	it('bytedance/doubao-* should prefer doubao icon over bytedance', () => {
		expect(resolveModelIcon({ id: 'bytedance/doubao-seed-1.8' })).toBe(
			modelIconUrl('doubao-color.svg')
		);
	});

	it('writer/* should map to AWS icon (using nova)', () => {
		expect(resolveModelIcon({ id: 'writer/palmyra-x5' })).toBe(
			modelIconUrl('aws-color.svg')
		);
	});

	it('xiaomi/* should use xiaomimimo icon', () => {
		expect(resolveModelIcon({ id: 'xiaomi/mimo-v2-flash' })).toBe(
			modelIconUrl('xiaomimimo.svg')
		);
	});

	it('tencent/hunyuan-* should use hunyuan icon', () => {
		expect(resolveModelIcon({ id: 'tencent/hunyuan-a13b-instruct' })).toBe(
			modelIconUrl('hunyuan-color.svg')
		);
	});

	it('inclusion-ling should resolve to inclusion-ling.png', () => {
		expect(resolveModelIcon({ id: 'tongyi/inclusion-ling' })).toBe(
			modelIconUrl('inclusion-ling.png')
		);
	});

	it('inclusionAI/* should map to inclusion-ling icon', () => {
		expect(resolveModelIcon({ id: 'inclusionAI/Ling-flash-2.0' })).toBe(
			modelIconUrl('inclusion-ling.png')
		);
	});

	it('IndexTeam/* should fall back to connection icon (siliconcloud)', () => {
		expect(
			resolveModelIcon({ id: 'IndexTeam/IndexTTS-2', connection_name: '硅基流动' })
		).toBe(modelIconUrl('siliconcloud-color.svg'));
	});

	it('openrouter nested baai model should still use baai icon (not openrouter)', () => {
		expect(resolveModelIcon({ id: 'openrouter/baai/bge-m3' })).toBe(
			modelIconUrl('baai.svg')
		);
	});

	it('connection-prefixed baai token should still resolve baai icon (openai.baai/...)', () => {
		expect(resolveModelIcon({ id: 'openai.baai/bge-m3' })).toBe(
			modelIconUrl('baai.svg')
		);
	});

	it('bare bge-* model id should still resolve to baai icon', () => {
		expect(resolveModelIcon({ id: 'bge-reranker-v2-m3' })).toBe(
			modelIconUrl('baai.svg')
		);
	});

	it('deepcogito/* should use deepcogito icon', () => {
		expect(resolveModelIcon({ id: 'deepcogito/cogito-v2-preview-llama-70b' })).toBe(
			modelIconUrl('deepcogito-color.svg')
		);
	});

	it('liquid/* should use liquid icon', () => {
		expect(resolveModelIcon({ id: 'liquid/lfm2-2.6b' })).toBe(
			modelIconUrl('liquid.svg')
		);
	});

	it('netease-youdao/* should use netease-youdao icon', () => {
		expect(resolveModelIcon({ id: 'netease-youdao/bce-embedding-base_v1' })).toBe(
			modelIconUrl('netease-youdao.svg')
		);
	});

	it('stepfun-ai/* should use stepfun icon', () => {
		expect(resolveModelIcon({ id: 'stepfun-ai/step3' })).toBe(
			modelIconUrl('stepfun-color.svg')
		);
	});

	it('nousresearch/* should use nous icon', () => {
		expect(resolveModelIcon({ id: 'nousresearch/deephermes-3-mistral-24b-preview' })).toBe(
			modelIconUrl('noushermes.svg')
		);
	});

	it('unknown openrouter model falls back to openrouter icon', () => {
		expect(resolveModelIcon({ id: 'some-unknown-model', owned_by: 'openrouter' })).toBe(
			modelIconUrl('openrouter.svg')
		);
	});

	it('no match returns null', () => {
		expect(resolveModelIcon({ id: 'some-totally-unknown-model' })).toBeNull();
	});
});

describe('applyModelIcon', () => {
	it('should set profile_image_url in meta', () => {
		const model = {
			id: 'openai/gpt-4.1-mini',
			meta: { profile_image_url: '/static/favicon.png' }
		};
		const result = applyModelIcon(model);
		expect(result.meta?.profile_image_url).toBe(modelIconUrl('gpt-4.1-mini.png'));
	});

	it('should override existing local icon with resolved one', () => {
		const model = {
			id: 'openai/gpt-4o-2024-05-13',
			meta: { profile_image_url: '/static/model-icons/openai.svg' }
		};
		const result = applyModelIcon(model);
		expect(result.meta?.profile_image_url).toBe(modelIconUrl('gpt-4o.png'));
	});

	it('should preserve user custom icon (data: URL)', () => {
		const model = {
			id: 'openai/gpt-4o',
			meta: { profile_image_url: 'data:image/png;base64,abc123' }
		};
		const result = applyModelIcon(model);
		expect(result.meta?.profile_image_url).toBe('data:image/png;base64,abc123');
	});

	it('should upgrade legacy local noushermes icon on hermes-agent', () => {
		const model = {
			id: 'ee5e02db.hermes-agent',
			name: 'hermes-agent',
			owned_by: 'openai',
			meta: { profile_image_url: '/static/model-icons/noushermes.svg' }
		};
		const result = applyModelIcon(model);
		expect(result.meta?.profile_image_url).toBe(modelIconUrl('hermes-agent-color.svg'));
	});
});

describe('modelIconUrl', () => {
	it('appends the content hash so a redrawn icon gets a fresh URL past the one-day cache', () => {
		expect(modelIconUrl('hermes-agent-color.svg')).toMatch(
			/^\/static\/model-icons\/hermes-agent-color\.svg\?v=[0-9a-f]{10}$/
		);
		expect(modelIconUrl('not-in-manifest.svg')).toBe('/static/model-icons/not-in-manifest.svg');
	});
});
