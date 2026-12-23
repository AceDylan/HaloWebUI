// What a saved composer (the chat's own `composer_state`, or this browser's copy) says about the
// toggles. Both spellings are read: snake_case from the server, camelCase from older entries.
import {
	normalizeReasoningEffortValue,
	normalizeThinkingTokenValue
} from '$lib/utils/chat-model-request';
import { hermesOptionsToKeep, type HermesRunOptions } from '$lib/utils/hermes';
import {
	normalizeWebSearchMode,
	normalizeWebSearchModeSource,
	type WebSearchMode,
	type WebSearchModeSource
} from '$lib/utils/web-search-mode';

export type ImageGenerationOptions = {
	model?: string | null;
	model_ref?: Record<string, unknown> | null;
	size?: string | null;
	image_size?: string | null;
	aspect_ratio?: string | null;
	resolution?: string | null;
	n?: number | null;
	negative_prompt?: string | null;
	credential_source?: string | null;
	connection_index?: number | null;
	steps?: number | null;
	background?: string | null;
	quality?: string | null;
	image_route_mode?: string | null;
};

const IMAGE_OPTION_KEYS = [
	'model',
	'model_ref',
	'size',
	'image_size',
	'aspect_ratio',
	'resolution',
	'n',
	'negative_prompt',
	'credential_source',
	'connection_index',
	'steps',
	'background',
	'quality',
	'output_format',
	'image_route_mode'
] as const;

export const sanitizeChatImageGenerationOptions = (options: unknown): ImageGenerationOptions => {
	if (!options || typeof options !== 'object' || Array.isArray(options)) {
		return {};
	}

	const raw = options as Record<string, unknown>;
	const payload: Record<string, unknown> = {};
	for (const key of IMAGE_OPTION_KEYS) {
		const value = raw[key];
		if (value === undefined || value === null || value === '') {
			continue;
		}
		if (key === 'model_ref' && (typeof value !== 'object' || Array.isArray(value))) {
			continue;
		}
		payload[key] = value;
	}

	return payload as ImageGenerationOptions;
};

export const resolveStoredWebSearchState = (
	value:
		| {
				webSearchMode?: unknown;
				webSearchEnabled?: unknown;
				webSearchModeSource?: unknown;
				webSearchModeTouched?: unknown;
		  }
		| null
		| undefined,
	fallback: WebSearchMode
): { mode: WebSearchMode; source: WebSearchModeSource } => {
	const sourceOr = (otherwise: WebSearchModeSource): WebSearchModeSource =>
		value?.webSearchModeSource !== undefined
			? normalizeWebSearchModeSource(value.webSearchModeSource, 'default')
			: otherwise;

	// A mode saved before its source was: the user had picked it.
	if (value?.webSearchMode !== undefined) {
		return {
			mode: normalizeWebSearchMode(value.webSearchMode, fallback),
			source: sourceOr('user')
		};
	}
	if (value?.webSearchEnabled === true) {
		return { mode: 'halo', source: sourceOr('user') };
	}
	return {
		mode: fallback,
		source: sourceOr(value?.webSearchModeTouched === true ? 'user' : 'default')
	};
};

const idList = (value: unknown): string[] | undefined =>
	Array.isArray(value) ? value.map((id) => String(id ?? '').trim()).filter(Boolean) : undefined;

const COMPOSER_KEYS = [
	'selected_tool_ids',
	'selectedToolIds',
	'selected_skill_ids',
	'selectedSkillIds',
	'web_search_mode',
	'webSearchMode',
	'multi_model_discussion_enabled',
	'multiModelDiscussionEnabled',
	'image_generation_enabled',
	'imageGenerationEnabled',
	'code_interpreter_enabled',
	'codeInterpreterEnabled',
	'reasoning_effort',
	'reasoningEffort',
	'max_thinking_tokens',
	'maxThinkingTokens',
	'hermes_options'
];

/** A field that is undefined was not saved: the composer keeps what it has. */
export type SavedComposer = {
	selectedToolIds?: string[];
	toolSelectionTouched?: boolean;
	selectedSkillIds?: string[];
	skillSelectionTouched?: boolean;
	webSearchMode: WebSearchMode;
	webSearchModeSource: WebSearchModeSource;
	multiModelDiscussionEnabled?: boolean;
	imageGenerationEnabled?: boolean;
	imageGenerationOptions?: ImageGenerationOptions;
	codeInterpreterEnabled?: boolean;
	/** null: saved as "not set". */
	reasoningEffort?: string | null;
	maxThinkingTokens?: number | null;
	hermesOptions: HermesRunOptions;
};

/** null when nothing about the composer was saved. */
export const readSavedComposer = (
	state: Record<string, unknown> | null | undefined,
	defaultWebSearchMode: WebSearchMode
): SavedComposer | null => {
	if (!state || typeof state !== 'object' || !COMPOSER_KEYS.some((key) => key in state)) {
		return null;
	}

	/** Whether either spelling was saved, and its value (null counts as saved). */
	const saved = <T>(snake: string, camel: string, read: (value: unknown) => T): T | undefined =>
		state[snake] !== undefined || state[camel] !== undefined
			? read(state[snake] ?? state[camel])
			: undefined;

	const webSearchModeSource = state.web_search_mode_source ?? state.webSearchModeSource;
	const webSearch = resolveStoredWebSearchState(
		{
			webSearchMode: state.web_search_mode ?? state.webSearchMode,
			webSearchModeSource,
			// a saved source, null included, says more than the older flag
			webSearchModeTouched:
				state.web_search_mode_source === undefined && state.webSearchModeSource === undefined
					? state.webSearchModeTouched
					: undefined
		},
		defaultWebSearchMode
	);

	return {
		selectedToolIds: idList(state.selected_tool_ids ?? state.selectedToolIds),
		toolSelectionTouched: saved('tool_selection_touched', 'toolSelectionTouched', Boolean),
		selectedSkillIds: idList(state.selected_skill_ids ?? state.selectedSkillIds),
		skillSelectionTouched: saved('skill_selection_touched', 'skillSelectionTouched', Boolean),
		webSearchMode: webSearch.mode,
		webSearchModeSource: webSearch.source,
		multiModelDiscussionEnabled: saved(
			'multi_model_discussion_enabled',
			'multiModelDiscussionEnabled',
			Boolean
		),
		imageGenerationEnabled: saved('image_generation_enabled', 'imageGenerationEnabled', Boolean),
		imageGenerationOptions: saved(
			'image_generation_options',
			'imageGenerationOptions',
			sanitizeChatImageGenerationOptions
		),
		codeInterpreterEnabled: saved('code_interpreter_enabled', 'codeInterpreterEnabled', Boolean),
		reasoningEffort: saved('reasoning_effort', 'reasoningEffort', normalizeReasoningEffortValue),
		maxThinkingTokens: saved(
			'max_thinking_tokens',
			'maxThinkingTokens',
			normalizeThinkingTokenValue
		),
		// Every chat starts from hermes' defaults unless it saved its own model.
		// A dispatch saved by an older version is not restored: it is per message.
		hermesOptions: hermesOptionsToKeep((state.hermes_options ?? null) as HermesRunOptions | null)
	};
};
