import { chatModelIdCandidates, isDedicatedImageGenerationChatModel } from './chat-image-mode';
import { isHermesAgentModel, isHermesAgentModelId } from './hermes';
import { isJudgeOnlyModel, isVideoGenerationModel } from './model-capabilities';

export const WEBOBSIDIAN_VAULT_TOOL_ID = 'webobsidian_vault';

export type AutoToolLike = {
	id: string;
	name?: string | null;
	meta?: { source?: string | null } | null;
};

export type AutoToolModelLike = {
	id?: string;
	owned_by?: string;
	selection_id?: string;
	original_id?: string;
	model_id?: string;
	model_ref?: Record<string, unknown> | null;
	info?: {
		base_model_id?: string | null;
		meta?: {
			toolIds?: string[] | null;
			base_selection_id?: string | null;
			[key: string]: unknown;
		} | null;
		params?: {
			function_calling?: string | null;
			[key: string]: unknown;
		} | null;
		[key: string]: unknown;
	} | null;
	[key: string]: unknown;
};

export type ResolveAutoToolIdsInput = {
	current: readonly string[];
	model: AutoToolModelLike | null | undefined;
	multi: boolean;
	tools: readonly AutoToolLike[] | null | undefined;
	hermesModelIds?: readonly string[] | null;
	autoVault: boolean;
};

const hasToolId = (tool: AutoToolLike): boolean =>
	typeof tool.id === 'string' && tool.id.trim().length > 0;

/** Prefer the installed tool's canonical ID, then the name with a local copy preferred. */
export function findVaultToolId(tools: readonly AutoToolLike[] | null | undefined): string | null {
	if (!tools?.length) return null;
	if (tools.some((tool) => tool.id === WEBOBSIDIAN_VAULT_TOOL_ID)) {
		return WEBOBSIDIAN_VAULT_TOOL_ID;
	}

	const namedTools = tools.filter(
		(tool) => hasToolId(tool) && tool.name?.trim().toLowerCase().startsWith('webobsidian vault')
	);
	return (namedTools.find((tool) => tool.meta?.source !== 'shared') ?? namedTools[0])?.id ?? null;
}

const EMBEDDING_OR_RERANK_MODEL =
	/(^|[-_./:])(text-embedding|embed(?:ding)?s?|rerank(?:er)?s?)(?:[-_./:]|\d|$)/i;
const EMBEDDING_MODEL_FAMILY = /(^|[-_./:])(bge|e5|gte)-/i;
const SPEECH_OR_MODERATION_MODEL =
	/(^|[-_./:])(tts|whisper|transcribe|transcription|moderation)(?:[-_./:]|\d|$)/i;

/** Unknown chat models qualify by default. Check presets against their base model too. */
export function wantsVaultTool(
	model: AutoToolModelLike | null | undefined,
	hermesModelIds?: readonly string[] | null
): boolean {
	const candidates = chatModelIdCandidates(model);
	if (
		candidates.length === 0 ||
		model?.owned_by === 'arena' ||
		model?.info?.params?.function_calling === 'off' ||
		isHermesAgentModel(model, hermesModelIds) ||
		isDedicatedImageGenerationChatModel(model)
	) {
		return false;
	}

	return !candidates.some(
		(id) =>
			isHermesAgentModelId(id, hermesModelIds) ||
			isVideoGenerationModel(id) ||
			isJudgeOnlyModel(id) ||
			EMBEDDING_OR_RERANK_MODEL.test(id) ||
			EMBEDDING_MODEL_FAMILY.test(id) ||
			SPEECH_OR_MODERATION_MODEL.test(id)
	);
}

/** Compute defaults for a ready composer whose tool selection is untouched. */
export function resolveAutoToolIds({
	current,
	model,
	multi,
	tools,
	hermesModelIds,
	autoVault
}: ResolveAutoToolIdsInput): string[] {
	if (!Array.isArray(tools)) return [...current];

	const vaultId = autoVault ? findVaultToolId(tools) : null;
	if (multi) return vaultId ? current.filter((id) => id !== vaultId) : [...current];
	if (!model) return [...current];

	const availableIds = new Set(tools.filter(hasToolId).map((tool) => tool.id));
	const defaultIds = model.info?.meta?.toolIds ?? [];
	const selectedIds = new Set(defaultIds.filter((id) => availableIds.has(id)));
	if (vaultId && wantsVaultTool(model, hermesModelIds)) {
		selectedIds.add(vaultId);
	}
	return [...selectedIds];
}
