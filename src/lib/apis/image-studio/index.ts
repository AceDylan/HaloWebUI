import { WEBUI_API_BASE_URL } from '$lib/constants';
import type {
	ImageStudioItemForm,
	ImageStudioKind,
	ImageStudioServerItem
} from '$lib/utils/image-studio-storage';
import { parseJsonResponse } from '../response';

const IMAGE_STUDIO_API_BASE_URL = `${WEBUI_API_BASE_URL}/image-studio`;

const headers = (token: string, json = false) => ({
	Accept: 'application/json',
	...(json ? { 'Content-Type': 'application/json' } : {}),
	authorization: `Bearer ${token}`
});

export const getImageStudioItems = async (
	token: string,
	kind?: ImageStudioKind
): Promise<ImageStudioServerItem[]> => {
	const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/items${query}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<ImageStudioServerItem[]>);
	return Array.isArray(res) ? res : [];
};

/**
 * One page of the gallery or the history, newest first (`next`: pass it as `before` for the page
 * after, null at the end). `q` searches the prompt, model and tags; `favorites` keeps the starred.
 */
export const getImageStudioItemPage = async (
	token: string,
	kind: 'gallery' | 'history',
	opts: {
		limit?: number;
		before?: string | null;
		q?: string;
		favorites?: boolean;
		/** the gallery's 来源: workbench / chat / hermes / team (utils/image-gallery.ts) */
		origin?: string;
		/** one of the 画册 */
		album?: AlbumId | '';
	} = {}
): Promise<{ items: ImageStudioServerItem[]; next: string | null }> => {
	const params = new URLSearchParams({ kind });
	if (opts.limit) params.set('limit', String(opts.limit));
	if (opts.before) params.set('before', opts.before);
	if (opts.q?.trim()) params.set('q', opts.q.trim());
	if (opts.favorites) params.set('favorites', 'true');
	if (opts.origin) params.set('origin', opts.origin);
	if (opts.album) params.set('album', opts.album);
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/items/page?${params}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<{ items: ImageStudioServerItem[]; next: string | null }>);
	return { items: Array.isArray(res?.items) ? res.items : [], next: res?.next ?? null };
};

/** The themes of the gallery's 画册 (backend utils/image_albums.py). */
export type AlbumId = 'info' | 'sword' | 'pets' | 'people' | 'land' | 'mecha' | 'food' | 'art';
export const ALBUM_NAMES: Record<AlbumId, string> = {
	info: '信息图',
	sword: '仙侠剑客',
	pets: '猫与萌宠',
	people: '人物肖像',
	land: '山河风景',
	mecha: '科幻机甲',
	food: '美食小馆',
	art: '奇想画室'
};
export type GalleryAlbum = {
	id: AlbumId;
	name: string;
	count: number;
	/** the newest ones, as many as a page shows */
	recent: { id: string; url: string }[];
};

export const getGalleryAlbums = (token: string) =>
	fetch(`${IMAGE_STUDIO_API_BASE_URL}/albums`, { headers: headers(token) }).then(
		parseJsonResponse<{ albums: GalleryAlbum[]; unsorted: number }>
	);

/** Lets the task model read the themes of the next pictures it has not seen. */
export const sortGalleryAlbums = (token: string) =>
	fetch(`${IMAGE_STUDIO_API_BASE_URL}/albums/sort`, { method: 'POST', headers: headers(token) }).then(
		parseJsonResponse<{ sorted: number; left: number }>
	);

/** False: the picture is gone. */
export const setGalleryAlbum = (token: string, id: string, album: AlbumId) =>
	fetch(`${IMAGE_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}/album`, {
		method: 'PATCH',
		headers: headers(token, true),
		body: JSON.stringify({ album })
	}).then(parseJsonResponse<boolean>);

/** 对比, picked blind: which of the pictures shown was the best (`won`: none when nothing was). */
export const keepComparePick = (
	token: string,
	row: string,
	shown: { id: string; model: string }[],
	won: string | null,
	end: 'won' | 'tie' | 'none' | 'peek'
) =>
	fetch(`${IMAGE_STUDIO_API_BASE_URL}/compare-picks`, {
		method: 'POST',
		headers: headers(token, true),
		body: JSON.stringify({ row, shown, won, end })
	}).then(parseJsonResponse<{ kept: number }>);

/** A 对比 put together again from the gallery (backend utils/image_compares.py). `end`: the place
 * picked, or how it ended otherwise (`gone`: the one picked was deleted); null: not picked yet. */
export type KeptCompare = {
	row: string;
	at: number;
	prompt: string;
	end: number | 'tie' | 'none' | 'peek' | 'gone' | null;
	pictures: { id: string; url: string; size: string; label: string; model: string; slot: number }[];
};
/** The newest ones, or the one named. */
export const getKeptCompares = (token: string, row = '') =>
	fetch(`${IMAGE_STUDIO_API_BASE_URL}/compares${row ? `?row=${encodeURIComponent(row)}` : ''}`, { headers: headers(token) }).then(
		parseJsonResponse<{ rows: KeptCompare[] }>
	);

/** A theme whose pictures of one model were mostly picked. */
export type ImageTaste = { album: AlbumId; name: string; model: string; shown: number; won: number };
export const getImageTaste = (token: string) =>
	fetch(`${IMAGE_STUDIO_API_BASE_URL}/taste`, { headers: headers(token) }).then(
		parseJsonResponse<{ themes: ImageTaste[] }>
	);

export const upsertImageStudioItems = async (
	token: string,
	items: ImageStudioItemForm[]
): Promise<ImageStudioServerItem[]> => {
	if (items.length === 0) {
		return [];
	}
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/items/upsert`, {
		method: 'POST',
		headers: headers(token, true),
		body: JSON.stringify({ items })
	}).then(parseJsonResponse<ImageStudioServerItem[]>);
	return Array.isArray(res) ? res : [];
};

/** Unlike template upserts, filing a generation is create-once. A replay returns
 * only the surviving rows with today's favorite/title, not the tab's stale copy. */
export const fileImageGeneration = async (token: string, runId: string, items: ImageStudioItemForm[]) => {
	const result = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/generations/file`, {
		method: 'POST', headers: headers(token, true), body: JSON.stringify({ run_id: runId, items })
	}).then(parseJsonResponse<{ created: boolean; items: ImageStudioServerItem[] }>);
	if (typeof result?.created !== 'boolean' || !Array.isArray(result.items))
		throw new Error('Invalid generation archive receipt');
	return result;
};

/** False means the owned gallery entry no longer exists; never recreate it from a stale tile. */
export const setGalleryFavorite = async (token: string, id: string, favorite: boolean): Promise<boolean> => {
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}/favorite`, {
		method: 'PATCH',
		headers: headers(token, true),
		body: JSON.stringify({ favorite })
	}).then(parseJsonResponse<boolean>);
	if (typeof res !== 'boolean') throw new Error('Invalid favorite response');
	return res;
};

export const deleteImageStudioItem = async (token: string, id: string): Promise<boolean> => {
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/items/${encodeURIComponent(id)}`, {
		method: 'DELETE',
		headers: headers(token)
	}).then(parseJsonResponse<boolean>);
	return res === true;
};

export const clearImageStudioItems = async (
	token: string,
	kind: ImageStudioKind
): Promise<boolean> => {
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/items/clear`, {
		method: 'POST',
		headers: headers(token, true),
		body: JSON.stringify({ kind })
	}).then(parseJsonResponse<boolean>);
	return res === true;
};

export type ImageStudioMigrationRecord = {
	user_id: string;
	source: string;
	uploaded: number;
	migrated_at: number;
};

export type ImageStudioLegacyImportResult = {
	accepted: boolean;
	uploaded: number;
	migration: ImageStudioMigrationRecord | null;
};

/**
 * Uploads what this browser still holds only in localStorage. The server
 * accepts this once per account and refuses it (nothing stored) once the
 * account has server data or deleted items, so a browser without a local
 * migration marker can never bring deleted templates back.
 */
export const importLegacyImageStudioItems = async (
	token: string,
	items: ImageStudioItemForm[]
): Promise<ImageStudioLegacyImportResult> => {
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/legacy-migration`, {
		method: 'POST',
		headers: headers(token, true),
		body: JSON.stringify({ items })
	}).then(parseJsonResponse<Partial<ImageStudioLegacyImportResult> | null>);
	const uploaded = Number(res?.uploaded);
	return {
		accepted: res?.accepted === true,
		uploaded: Number.isFinite(uploaded) && uploaded > 0 ? Math.floor(uploaded) : 0,
		migration: res?.migration ?? null
	};
};

/** Uses the same smart title generator as chats, through the configured text task model. */
export const titleImageStudioItems = async (token: string, ids: string[]) =>
    fetch(`${IMAGE_STUDIO_API_BASE_URL}/items/title`, {
        method: 'POST', headers: headers(token, true), body: JSON.stringify({ ids })
    }).then(parseJsonResponse<{ title: string; ids: string[]; album?: string | null }>);

/** 提取画风: the look shared by the user's own pictures, as the text of a 画风 asset card. */
export const extractImageStyle = async (
	token: string,
	fileIds: string[],
	signal?: AbortSignal
): Promise<{ name: string; description: string }> => {
	const res = await fetch(`${IMAGE_STUDIO_API_BASE_URL}/style-extract`, {
		method: 'POST',
		headers: headers(token, true),
		body: JSON.stringify({ file_ids: fileIds }),
		signal
	}).then(parseJsonResponse<{ name?: string; description?: string } | null>);
	const description = String(res?.description ?? '').trim();
	if (!description) throw new Error('没有提取到画风，请再试一次');
	return { name: String(res?.name ?? '').trim(), description };
};
