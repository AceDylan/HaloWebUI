/**
 * Model choices in a chat request: the server's model-connection resolution answer, blocking
 * resolutions, a message's model slot, saved selection hints, the id a request names, unique
 * model ids, and reasoning-effort / thinking-token values. Pure helpers moved verbatim out of
 * Chat.svelte (the ones that read the selection, $models or $config stayed there).
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- typed as they were in Chat.svelte */
import type { Model } from '$lib/stores';
import { getModelSelectionId } from '$lib/utils/model-identity';
import type { ChatModelResolution } from '$lib/utils/chat-model-recovery';

export const getModelRequestId = (model: Model): string => getModelSelectionId(model) || model.id;

export const MODEL_CONNECTION_AMBIGUOUS_CODE = 'model_connection_ambiguous';

export const MODEL_CONNECTION_STALE_CODE = 'model_connection_stale';

export const getModelResolutionDetail = (error: unknown) => {
	if (!error || typeof error !== 'object') return null;

	const detail =
		'detail' in error && error.detail && typeof error.detail === 'object' ? error.detail : error;
	if (!detail || typeof detail !== 'object') return null;
	const payload = detail as Record<string, unknown>;

	const code = typeof payload.code === 'string' ? payload.code : '';
	if (code !== MODEL_CONNECTION_AMBIGUOUS_CODE && code !== MODEL_CONNECTION_STALE_CODE) {
		return null;
	}

	return {
		code,
		message: typeof payload.message === 'string' ? payload.message : '',
		requestedModelId:
			typeof payload.requested_model_id === 'string' ? payload.requested_model_id : '',
		candidates: Array.isArray(payload.candidates)
			? payload.candidates.map((candidate) => `${candidate ?? ''}`.trim()).filter(Boolean)
			: []
	};
};

export const isBlockingModelResolution = (resolution: ChatModelResolution | null | undefined) =>
	resolution?.status === 'stale' || resolution?.status === 'ambiguous';

export const getMessageModelIndex = (message: any, fallback = 0) =>
	typeof message?.modelIdx === 'number'
		? message.modelIdx
		: Number.isInteger(Number(message?.modelIdx))
			? Number(message.modelIdx)
			: fallback;

export const getChatModelSelectionHints = (chatContent: any) =>
	Array.isArray(chatContent?.model_selection_hints)
		? chatContent.model_selection_hints
		: [];

export const normalizeReasoningEffortValue = (value: unknown): string | null => {
	if (value === null || value === undefined) {
		return null;
	}

	const normalized = String(value).trim().toLowerCase();
	return normalized === '' ? null : normalized;
};

export const normalizeThinkingTokenValue = (value: unknown): number | null => {
	if (value === null || value === undefined || value === '') {
		return null;
	}

	const parsed = Number(value);
	return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
};

export const getUniqueModelIds = (ids: string[] = []) =>
	Array.from(new Set(ids.map((id) => `${id ?? ''}`.trim()).filter(Boolean)));

export const getModelDefaultReasoningEffort = (model: Model | null | undefined): string | null =>
	normalizeReasoningEffortValue((model as any)?.info?.params?.reasoning_effort ?? null);
