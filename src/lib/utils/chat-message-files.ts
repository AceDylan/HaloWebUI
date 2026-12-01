/**
 * A chat message's files and image references: merge keys, merging, the image file refs the
 * chat stores and the URLs a model request carries. Pure helpers moved verbatim out of
 * Chat.svelte (the state-bound ones, which upload or read the component, stayed there).
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- typed as they were in Chat.svelte */
import { WEBUI_API_BASE_URL } from '$lib/constants';
import { createMessagesList } from '$lib/utils';

export const OPENWEBUI_FILE_URL_SCHEME = 'openwebui-file://';

export const buildImageDataUrl = (mimeType: string, data: string) => `data:${mimeType};base64,${data}`;

export const extractOpenWebUIFileIdFromUrl = (url: string): string | null => {
	const match = url.match(/\/(?:api\/v1\/)?files\/([^/?#]+)(?:\/content)?(?:[?#].*)?$/);
	return match?.[1]?.trim() || null;
};

export const getImageGenerationSlotIndex = (file: any): number | null => {
	const slotIndex = Number(file?.slot_index);
	return Number.isFinite(slotIndex) && slotIndex >= 0 ? slotIndex : null;
};

export const isImageGenerationMessageFile = (file: any) =>
	file?.source === 'image_generation' ||
	file?.type === 'image_generation_error' ||
	(file?.type === 'image' && file?.status === 'success' && getImageGenerationSlotIndex(file) !== null);

export const getMessageFileMergeKeys = (file: any) => {
	const keys: string[] = [];
	const id = typeof file?.id === 'string' ? file.id.trim() : '';
	const url = typeof file?.url === 'string' ? file.url.trim() : '';
	const contentUrl = typeof file?.content_url === 'string' ? file.content_url.trim() : '';
	const slotIndex = getImageGenerationSlotIndex(file);

	const fileId =
		id ||
		(url ? extractOpenWebUIFileIdFromUrl(url) : null) ||
		(contentUrl ? extractOpenWebUIFileIdFromUrl(contentUrl) : null);

	if (fileId) keys.push(`file:${fileId}`);
	if (isImageGenerationMessageFile(file) && slotIndex !== null) {
		keys.push(`image_generation_slot:${slotIndex}`);
	}
	if (url) keys.push(`url:${url}`);
	if (contentUrl) keys.push(`content_url:${contentUrl}`);

	return keys.length > 0 ? keys : [JSON.stringify(file)];
};

export const mergeMessageFile = (existing: any, incoming: any) => {
	const merged = { ...existing, ...incoming };

	for (const field of ['id', 'url', 'content_url', 'source', 'status', 'slot_index'] as const) {
		if (
			(merged[field] === undefined || merged[field] === null || merged[field] === '') &&
			(existing[field] !== undefined && existing[field] !== null && existing[field] !== '')
		) {
			merged[field] = existing[field];
		}
	}

	return merged;
};

export const mergeMessageFiles = (existing: any[] = [], incoming: any[] = []) => {
	const merged = [];
	const seen = new Map<string, number>();

	for (const file of [...existing, ...incoming]) {
		if (!file || typeof file !== 'object') continue;
		const normalized = JSON.parse(JSON.stringify(file));
		const keys = getMessageFileMergeKeys(normalized);
		const existingIndex = keys.map((key) => seen.get(key)).find((index) => index !== undefined);
		if (existingIndex !== undefined) {
			merged[existingIndex] = mergeMessageFile(merged[existingIndex], normalized);
			for (const key of getMessageFileMergeKeys(merged[existingIndex])) {
				seen.set(key, existingIndex);
			}
			continue;
		}
		for (const key of keys) {
			seen.set(key, merged.length);
		}
		merged.push(normalized);
	}

	return merged;
};

export const isInlineDataImageUrl = (value: unknown): value is string =>
	typeof value === 'string' && value.startsWith('data:image/');

export const buildChatImageContentUrl = (id: string) => `${WEBUI_API_BASE_URL}/files/${id}/content`;

export const extractChatImageFileId = (file: any): string | null => {
	const directId = typeof file?.id === 'string' && file.id.trim() ? file.id.trim() : null;
	if (directId) {
		return directId;
	}

	const url = typeof file?.url === 'string' ? file.url : '';
	return extractOpenWebUIFileIdFromUrl(url);
};

export const sanitizeImageFileRef = (file: any) => {
	const fileId = extractChatImageFileId(file);
	const url =
		fileId !== null
			? buildChatImageContentUrl(fileId)
			: typeof file?.url === 'string'
				? file.url
				: '';

	if (!url) {
		return null;
	}

	return Object.fromEntries(
		Object.entries({
			type: 'image',
			id: fileId ?? undefined,
			name:
				typeof file?.name === 'string' && file.name
					? file.name
					: file?.file?.meta?.name ?? undefined,
			url,
			size:
				typeof file?.size === 'number'
					? file.size
					: file?.file?.meta?.size ?? undefined,
			content_type:
				typeof file?.content_type === 'string' && file.content_type
					? file.content_type
					: file?.file?.meta?.content_type ?? undefined,
			content_url:
				typeof file?.content_url === 'string' && file.content_url ? file.content_url : undefined,
			source: typeof file?.source === 'string' && file.source ? file.source : undefined,
			status: typeof file?.status === 'string' && file.status ? file.status : undefined,
			slot_index: getImageGenerationSlotIndex(file) ?? undefined
		}).filter(([, value]) => value !== undefined && value !== null && value !== '')
	);
};

export const buildModelImageRequestUrl = (file: any) => {
	const fileId = extractChatImageFileId(file);
	if (fileId) {
		return `${OPENWEBUI_FILE_URL_SCHEME}${fileId}`;
	}

	return typeof file?.url === 'string' ? file.url : '';
};

export const normalizeInputFileForMessage = (file: any) => {
	if (!file || typeof file !== 'object') {
		return file;
	}

	if (file.type === 'image') {
		return sanitizeImageFileRef(file) ?? structuredClone(file);
	}

	return structuredClone(file);
};

export const getImageGenerationReferenceKey = (referenceFiles: any[] = []) =>
	referenceFiles
		.map((file) => {
			const keys = getMessageFileMergeKeys(file);
			return (
				keys.find((key) => key.startsWith('file:')) ??
				keys.find((key) => key.startsWith('image_generation_slot:')) ??
				keys[0]
			);
		})
		.join('|');

export const getLatestImageGenerationReferenceFiles = (historyState: any) => {
	const currentId = historyState?.currentId ?? null;
	if (!currentId || !historyState?.messages?.[currentId]) {
		return [];
	}

	const messages = createMessagesList(historyState, currentId);
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (message?.role !== 'assistant' || !Array.isArray(message?.files)) {
			continue;
		}

		const referenceFiles = mergeMessageFiles(
			[],
			message.files.filter(
				(file: any) =>
					file?.type === 'image' &&
					isImageGenerationMessageFile(file) &&
					Boolean(buildModelImageRequestUrl(file))
			)
		).sort(
			(a, b) =>
				(getImageGenerationSlotIndex(a) ?? Number.MAX_SAFE_INTEGER) -
				(getImageGenerationSlotIndex(b) ?? Number.MAX_SAFE_INTEGER)
		);

		if (referenceFiles.length > 0) {
			return referenceFiles.slice(0, 4);
		}
	}

	return [];
};

// The image references a user message was sent with; null for a message
// from before they were recorded (the server then looks back through the
// conversation, as it always did).
export const getMessageImageReferences = (message: any): any[] | null =>
	message?.role === 'user' && Array.isArray(message?.imageReferences)
		? message.imageReferences
		: null;

export const appendReferenceFilesToRequestHistory = (
	historyState: any,
	parentId: string,
	referenceFiles: any[] = []
): any => {
	if (!referenceFiles.length || !historyState?.messages?.[parentId]) {
		return historyState;
	}

	const requestHistory: any = structuredClone(historyState);
	const message = requestHistory.messages[parentId];
	const normalizedReferenceFiles = referenceFiles.map((file) => normalizeInputFileForMessage(file));
	message.files = mergeMessageFiles(message.files, normalizedReferenceFiles);
	return requestHistory;
};

export const historyHasInlineDataImages = (historyState) =>
	Object.values(historyState?.messages ?? {}).some((message: any) =>
		Array.isArray(message?.files)
			? message.files.some(
					(file: any) => file?.type === 'image' && isInlineDataImageUrl(file?.url)
				)
			: false
	);
