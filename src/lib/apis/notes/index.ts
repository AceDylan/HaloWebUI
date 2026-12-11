import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from '../response';

export const getNotes = async (token: string = '') => {
	const response = await fetch(`${WEBUI_API_BASE_URL}/notes/`, {
		headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
	});
	const rows = await parseJsonResponse(response);
	if (!Array.isArray(rows)) throw new Error('笔记列表格式异常');
	return rows;
};

/** A note as the API returns it; meta.version is the compare-and-swap revision. */
export type NoteRecord = {
	id: string;
	title: string;
	content: string;
	meta?: { version?: number; order?: number; [key: string]: unknown } | null;
	[key: string]: unknown;
};

export const getNoteById = async (token: string, noteId: string) => {
	const response = await fetch(`${WEBUI_API_BASE_URL}/notes/${noteId}`, {
		method: 'GET',
		headers: {
			Accept: 'application/json',
			authorization: `Bearer ${token}`
		}
	});
	return parseJsonResponse<NoteRecord>(response);
};

export const createNewNote = async (token: string, note: object) => {
	const response = await fetch(`${WEBUI_API_BASE_URL}/notes/create`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({ ...note })
	});
	return parseJsonResponse<NoteRecord>(response);
};

export const updateNoteById = async (token: string, noteId: string, note: object) => {
	const response = await fetch(`${WEBUI_API_BASE_URL}/notes/${noteId}/update`, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({ ...note })
	});
	return parseJsonResponse<NoteRecord>(response);
};

export const deleteNoteById = async (token: string, noteId: string) => {
	let error = null;
	const res = await fetch(`${WEBUI_API_BASE_URL}/notes/${noteId}/delete`, {
		method: 'DELETE',
		headers: {
			Accept: 'application/json',
			authorization: `Bearer ${token}`
		}
	})
		.then(parseJsonResponse)
		.catch((err) => {
			error = err.detail;
			return null;
		});
	if (error) throw error;
	return res;
};

export async function searchNotes(token: string, query: string, offset: number, sort: string, limit?: number) {
	const params = new URLSearchParams({ q: query, offset: String(offset), sort });
	if (limit) params.set('limit', String(limit));
	const res = await fetch(`${WEBUI_API_BASE_URL}/notes/search?${params}`, {
		headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
	});
	const page = await parseJsonResponse<{ items: NoteRecord[]; has_more: boolean }>(res);
	if (!Array.isArray(page?.items) || typeof page.has_more !== 'boolean') throw new Error('笔记搜索结果异常');
	return page;
}
