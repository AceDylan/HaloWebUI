import { WEBUI_API_BASE_URL } from '$lib/constants';

// Obsidian 笔记 for the composer's # list and one-click saving (admin only; backend routers/vault.py).

import { vaultVerificationLabel, type VaultVerification } from '$lib/utils/vault-verification';

export type VaultNoteHit = {
	verificationStatus?: VaultVerification;
	path: string;
	title: string;
	folder: string;
	snippet: string;
	updated_at: number;
};

export type VaultNote = {
	verificationStatus?: VaultVerification;
	path: string;
	title: string;
	content: string;
	truncated: boolean;
	size: number;
	host_path: string | null;
};

export type VaultSaveCategory = 'knowledge' | 'travel' | 'video' | 'inbox';

export type ArchiveEvidence = {
	web: Array<{ n: number; title: string; url: string }>;
	background: Array<{ title: string; url: string }>;
	notes: Array<{ title: string; path: string; verificationStatus?: VaultVerification }>;
	omitted: boolean;
};

export type SaveVaultNotePayload = {
	title: string;
	content: string;
	category: VaultSaveCategory;
	question?: string;
	source_kind?: 'answer' | 'discuss' | 'chat' | 'team';
	source_id?: string;
	sources?: Array<{ title?: string; url?: string }>;
	illustration_url?: string;
	idempotency_key?: string;
	archive_protocol?: 2 | 3;
	evidence?: ArchiveEvidence;
	confirm_revision?: string;
};

export type SaveVaultNoteResult = {
	ok: boolean;
	path: string;
	category: VaultSaveCategory;
	label: string;
	action: 'created' | 'deduped' | 'confirmation_required';
	archive_protocol?: 2 | 3;
	confirmation?: string;
	uncertain?: boolean;
};

const call = async <T>(token: string, path: string, init?: RequestInit): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/vault${path}`, {
		...init,
		headers: {
			Accept: 'application/json',
			authorization: `Bearer ${token}`,
			...(init?.body ? { 'Content-Type': 'application/json' } : {}),
			...(init?.headers ?? {})
		}
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body?.detail ?? `${res.status} ${res.statusText}`);
	}
	return res.json();
};

export const searchVaultNotes = (token: string, query: string, limit = 8, scope: 'all' | 'video_ideas' = 'all') =>
	call<{ enabled: boolean; notes: VaultNoteHit[] }>(
		token,
		`/notes?q=${encodeURIComponent(query)}&limit=${limit}${scope === 'all' ? '' : `&scope=${scope}`}`
	);

export const getVaultNote = (token: string, path: string) =>
	call<VaultNote>(token, `/note?path=${encodeURIComponent(path)}`);

export const saveVaultNote = async (token: string, payload: SaveVaultNotePayload) => {
	const result = await call<SaveVaultNoteResult>(token, '/save', {
		method: 'POST',
		body: JSON.stringify(payload)
	});
	if (payload.archive_protocol && result.archive_protocol !== payload.archive_protocol) {
		throw new Error('归档插件未更新，无法确认存入的是哪一版。请先核对笔记，再更新 Hermes 插件。');
	}
	return result;
};

/** The attachment a note becomes: an inline document (the chat's context) that names its path. */
export const vaultNoteAttachment = (note: VaultNote) => ({
	type: 'vault_note',
	id: `vault:${note.path}`,
	name: note.title,
	path: note.path,
	size: note.size,
	status: 'processed',
	docs: [
		{
			content: `${vaultVerificationLabel(note.verificationStatus) ? `资料标记：${vaultVerificationLabel(note.verificationStatus)}\n\n` : ''}${note.content}${note.truncated ? '\n\n（笔记太长，后面的部分没有附上）' : ''}`,
			metadata: { source: `Obsidian 笔记：${note.path}`, name: note.title }
		}
	]
});
