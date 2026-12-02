// The models hermes can answer with, as the composer's Hermes panel and 「换模型重试」 offer
// them: one flat list of the gateway's own providers (one model each), and a group per
// logged-in account or provider with several models (openai-codex …). The configured
// default is left out; both offer it first as 「默认（…）」.

import type { HermesModelOptions } from '$lib/apis/hermes';

const OAUTH_PROVIDER_LABELS: Record<string, string> = {
	'openai-codex': 'ChatGPT / Codex（已登录）',
	nous: 'Nous Portal（已登录）',
	'qwen-oauth': 'Qwen（已登录）',
	'minimax-oauth': 'MiniMax（已登录）',
	'xai-oauth': 'xAI Grok（已登录）'
};

export type HermesModelChoice = {
	/** `${slug}\u0000${model}`: what the composer's select holds. */
	value: string;
	model: string;
	/** The provider slug hermes_options sends. */
	slug: string;
	label: string;
	/** The provider's own name (a title). */
	provider: string;
};
export type HermesModelGroup = { slug: string; label: string; items: HermesModelChoice[] };

const isGrouped = (provider: { slug: string; models: string[] }) =>
	provider.slug in OAUTH_PROVIDER_LABELS || provider.models.length > 1;

export const hermesModelChoices = (
	options: HermesModelOptions | null | undefined
): { flat: HermesModelChoice[]; groups: HermesModelGroup[] } => {
	const providers = options?.providers ?? [];
	const itemsOf = (provider: HermesModelOptions['providers'][number]) =>
		provider.models
			.filter((model) => !(provider.current && model === options?.model))
			.map((model) => ({
				value: `${provider.slug}\u0000${model}`,
				model,
				slug: provider.slug,
				label: model,
				provider: provider.name
			}));
	return {
		flat: providers.filter((provider) => !isGrouped(provider)).flatMap(itemsOf),
		groups: providers
			.filter((provider) => isGrouped(provider))
			.map((provider) => ({
				slug: provider.slug,
				label: OAUTH_PROVIDER_LABELS[provider.slug] ?? provider.name,
				items: itemsOf(provider)
			}))
			.filter((group) => group.items.length > 0)
	};
};
