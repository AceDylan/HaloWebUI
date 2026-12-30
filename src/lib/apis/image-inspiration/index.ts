import { WEBUI_API_BASE_URL } from '$lib/constants';
import type { InspirationItem, InspirationSummary } from '$lib/utils/image-inspiration';
import { parseJsonResponse } from '../response';

const BASE = `${WEBUI_API_BASE_URL}/image-studio/inspiration`;

const headers = (token: string, json = false) => ({
	Accept: 'application/json',
	...(json ? { 'Content-Type': 'application/json' } : {}),
	authorization: `Bearer ${token}`
});

/** Whether this server has a 灵感库, and its categories with how many items each has. */
export const getInspirationSummary = async (token: string): Promise<InspirationSummary> => {
	const res = await fetch(BASE, { headers: headers(token) }).then(
		parseJsonResponse<InspirationSummary>
	);
	return {
		ready: res?.ready === true,
		total: Number(res?.total) || 0,
		categories: Array.isArray(res?.categories) ? res.categories : []
	};
};

/** One page; `start` is where the mixed order begins (换一批) and stays the same while paging. */
export const getInspirationItems = async (
	token: string,
	opts: {
		category?: string;
		subcategory?: string;
		q?: string;
		start?: number;
		offset?: number;
		limit?: number;
	} = {},
	signal?: AbortSignal
): Promise<{ items: InspirationItem[]; total: number }> => {
	const params = new URLSearchParams();
	if (opts.category) params.set('category', opts.category);
	if (opts.subcategory) params.set('subcategory', opts.subcategory);
	if (opts.q?.trim()) params.set('q', opts.q.trim().slice(0, 100));
	if (opts.start) params.set('start', String(opts.start));
	if (opts.offset) params.set('offset', String(opts.offset));
	if (opts.limit) params.set('limit', String(opts.limit));
	const res = await fetch(`${BASE}/items?${params}`, { headers: headers(token), signal }).then(
		parseJsonResponse<{ items: InspirationItem[]; total: number }>
	);
	return { items: Array.isArray(res?.items) ? res.items : [], total: Number(res?.total) || 0 };
};

/** The picture's own address; the browser signs in with its cookie, as for every stored picture. */
export const inspirationThumbUrl = (item: Pick<InspirationItem, 'id' | 'thumb'>): string =>
	`${BASE}/${encodeURIComponent(item.id)}/thumb?v=${encodeURIComponent(item.thumb)}`;

/** Administrators: take a picture off the tab for every account, or put it back. */
export const setInspirationHidden = async (token: string, id: string, hidden: boolean) =>
	fetch(`${BASE}/${encodeURIComponent(id)}/hidden`, {
		method: 'POST',
		headers: headers(token, true),
		body: JSON.stringify({ hidden })
	}).then(parseJsonResponse<boolean>);
