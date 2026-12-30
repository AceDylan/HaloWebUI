import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from './response';
import type { HandoffFile } from '$lib/utils/handoff';

export type WorkKind = 'chat' | 'template' | 'project' | 'video' | 'studio' | 'teams';
export const saved = (kind: WorkKind) => personal<SavedWork[]>('saved/' + kind);
export const savedEntry = (kind: WorkKind, key: string) =>
	personal<SavedWork | null>('saved/' + kind + '/' + encodeURIComponent(key));
export const resolveLegacyTemplate = (legacyId: string) =>
	personal<{ prompt_id: string | null }>('legacy-template/' + encodeURIComponent(legacyId));
export const saveWork = (
	kind: WorkKind,
	key: string,
	value: Partial<SavedWork>,
	expected: string | null,
	options?: { keepalive?: boolean }
) => {
	const path = 'saved/' + kind + '/' + encodeURIComponent(key);
	const payload = { value, expected };
	return options
		? personal<{ revision: string }>(path, 'PUT', payload, options)
		: personal<{ revision: string }>(path, 'PUT', payload);
};
export const removeWork = (kind: WorkKind, row: SavedWork) =>
	personal<boolean>(
		'saved/' +
			kind +
			'/' +
			encodeURIComponent(row.id) +
			'?revision=' +
			encodeURIComponent(row.revision),
		'DELETE'
	);

export type PersonalFile = {
	id: string;
	name: string;
	original: string;
	size: number | null;
	mime: string;
	favorite: boolean;
	generated: boolean;
	chat: string | null;
	created: number;
};
export type Library = {
	preview?: PersonalFile | null;
	items: PersonalFile[];
	bytes: number;
	total: number;
};
export type SavedWork = {
	id: string;
	title: string;
	revision: string;
	text: string;
	files: string[];
	attachments: PersonalFile[];
	dispatch: string;
	models: string[];
	origin: string;
	directory: string;
	delivery: string;
	device: string;
	device_id?: string;
	auto?: boolean;
	at: number;
};
export const asAttachment = (f: PersonalFile): HandoffFile => ({
	id: f.id,
	name: f.original,
	type: f.mime.startsWith('image/') ? 'image' : 'file'
});
const KEEPALIVE_MAX_BYTES = 60000;
const utf8ByteLength = (text: string): number =>
	typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).length : text.length * 3;

export const personal = async <T>(
	path: string,
	method = 'GET',
	body?: unknown,
	options?: { keepalive?: boolean }
) => {
	const token = localStorage.token;
	const serialized = body ? JSON.stringify(body) : undefined;
	const useKeepalive =
		Boolean(options?.keepalive) &&
		(!serialized || utf8ByteLength(serialized) <= KEEPALIVE_MAX_BYTES);
	const response = await fetch(WEBUI_API_BASE_URL + '/personal/' + path, {
		method,
		headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
		cache: 'no-store',
		body: serialized,
		...(useKeepalive ? { keepalive: true } : {})
	});
	const result = await parseJsonResponse<T>(response);
	if (token !== localStorage.token) throw new Error('账号已变更，请刷新');
	return result;
};
export const library = (q: string, params: Record<string, string> = {}) =>
	personal<Library>('files?' + new URLSearchParams({ q, ...params }));

export type WorkHit = { kind: 'projects' | 'prompt' | 'template' | 'chat' | 'pages'; id: string; title: string };
export const searchWork = (q: string) =>
	personal<WorkHit[]>('search?' + new URLSearchParams({ q }));
