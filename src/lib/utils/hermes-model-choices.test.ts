import { describe, expect, it } from 'vitest';

import { hermesModelChoices } from './hermes-model-choices';

describe('hermesModelChoices', () => {
	it('lists one-model providers flat and groups logged-in or multi-model ones under a Chinese label, leaving the default out', () => {
		const { flat, groups } = hermesModelChoices({
			model: 'gpt-chat',
			provider: 'custom:cch',
			providers: [
				{ slug: 'custom:cch', name: 'cch', current: true, models: ['gpt-chat'] },
				{ slug: 'custom:deepseek', name: 'deepseek', current: false, models: ['deepseek-chat'] },
				{
					slug: 'openai-codex',
					name: 'ChatGPT or Codex Subscription',
					current: false,
					models: ['gpt-5.5']
				},
				{ slug: 'custom:many', name: 'many', current: false, models: ['a', 'b'] }
			]
		});
		expect(flat.map((c) => [c.slug, c.model, c.provider])).toEqual([
			['custom:deepseek', 'deepseek-chat', 'deepseek']
		]);
		expect(flat[0].value).toBe('custom:deepseek\u0000deepseek-chat');
		expect(groups.map((g) => [g.label, g.items.map((c) => c.model)])).toEqual([
			['ChatGPT / Codex（已登录）', ['gpt-5.5']],
			['many', ['a', 'b']]
		]);
	});

	it('is empty without options', () => {
		expect(hermesModelChoices(null)).toEqual({ flat: [], groups: [] });
	});
});
