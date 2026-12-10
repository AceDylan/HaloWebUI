import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from '../response';

export type FolderDeletePreview = {
	name: string; subfolders: number; chats: number; nested_chats: number;
	visible: number; hidden: number; archived: number; pinned: number; revision: string;
};

const path = (id: string) => `${WEBUI_API_BASE_URL}/folders/${encodeURIComponent(id)}`;
const headers = (token: string) => ({ Accept: 'application/json', authorization: `Bearer ${token}` });
const validRevision = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const revisionQuery = (revision: string) => {
	if (!validRevision(revision)) throw new Error('Invalid folder preview');
	return `?expected_revision=${encodeURIComponent(revision)}`;
};

export const getFolderDeletePreview = async (token: string, id: string): Promise<FolderDeletePreview> => {
	const preview = await fetch(`${path(id)}/delete-preview`, { headers: headers(token) }).then(parseJsonResponse<FolderDeletePreview>);
	if (!preview || typeof preview.name !== 'string' || !validRevision(preview.revision) ||
		![preview.subfolders, preview.chats, preview.nested_chats, preview.visible, preview.hidden, preview.archived, preview.pinned]
			.every((n) => Number.isSafeInteger(n) && n >= 0) ||
		preview.visible + preview.hidden !== preview.chats || preview.nested_chats > preview.chats ||
		preview.archived > preview.hidden || preview.pinned > preview.hidden) {
		throw new Error('Invalid folder preview');
	}
	return preview;
};

export const exportFolderChats = async (token: string, id: string, revision?: string) => {
	const backup = await fetch(`${path(id)}/export${revision === undefined ? '' : revisionQuery(revision)}`, {
		headers: headers(token)
	}).then(parseJsonResponse<{format: string; version: number; scope: string; chats: unknown[]}>);
	if (backup?.format !== 'halowebui.chat-backup' || backup?.version !== 1 || backup?.scope !== 'folder' || !Array.isArray(backup.chats)) {
		throw new Error('Invalid folder backup');
	}
	return backup;
};

export const deleteReviewedFolder = async (token: string, id: string, revision: string) => {
	if (!validRevision(revision)) throw new Error('Invalid folder preview');
	const result = await fetch(`${path(id)}/delete-reviewed`, {
		method: 'POST', headers: { ...headers(token), 'Content-Type': 'application/json' },
		body: JSON.stringify({ expected_revision: revision })
	}).then(parseJsonResponse);
	if (result !== true) throw new Error('Folder deletion not confirmed');
};
