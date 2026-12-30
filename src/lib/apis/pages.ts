import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from './response';

/** A page kept in 小网页收藏夹 (backend routers/pages.py). */
export type SavedPage = {
	id: string;
	title: string;
	/** The chat it was made in, while that is still there; '' otherwise. */
	chat_id: string;
	message_id: string;
	at: number;
	size: number;
};
export type OpenPage = SavedPage & { html: string; state: Record<string, string> };

const KEEPALIVE_MAX_BYTES = 60_000;

const call = async <T>(path: string, method = 'GET', body?: unknown, keepalive = false) => {
	const text = body === undefined ? undefined : JSON.stringify(body);
	return parseJsonResponse<T>(
		await fetch(`${WEBUI_API_BASE_URL}/pages${path}`, {
			method,
			cache: 'no-store',
			headers: {
				Authorization: `Bearer ${localStorage.token}`,
				...(text === undefined ? {} : { 'Content-Type': 'application/json' })
			},
			body: text,
			...(keepalive && new TextEncoder().encode(text ?? '').length <= KEEPALIVE_MAX_BYTES
				? { keepalive: true }
				: {})
		})
	);
};
const at = (id: string) => `/${encodeURIComponent(id)}`;

export const listPages = () => call<SavedPage[]>('');
export const openPage = (id: string) => call<OpenPage>(at(id));
export const keepPage = (page: {
	title: string;
	html: string;
	chat_id: string;
	message_id: string;
}) => call<SavedPage & { existing: boolean }>('', 'POST', page);
export const renamePage = (id: string, title: string) =>
	call<SavedPage>(at(id), 'PATCH', { title });
/** `leaving`: the reader is on the way out; the request outlives the page. */
export const savePageState = (id: string, state: Record<string, string>, leaving = false) =>
	call<boolean>(`${at(id)}/state`, 'PUT', { state }, leaving);
export const deletePage = (id: string) => call<boolean>(at(id), 'DELETE');
