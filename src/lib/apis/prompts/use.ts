import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from '../response';

/** What one keeps typing: counted on the server out of one's own messages of a month, no model asked.
 * An `opening` is said before different things (翻译成英文：…). */
export type Said = { text: string; count: number; at: number; opening: boolean };

export const getSaid = async (token: string): Promise<Said[]> => {
	const found = await parseJsonResponse<{ items: Said[] }>(
		await fetch(`${WEBUI_API_BASE_URL}/prompts/said`, {
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);
	return found?.items ?? [];
};

/** One use of a prompt, for 「多久没用」. Never in the way of using it: it fails in silence. */
export const markPromptUsed = (token: string, id: string | null | undefined) => {
	if (!id) return;
	void fetch(`${WEBUI_API_BASE_URL}/prompts/id/${encodeURIComponent(id)}/used`, {
		method: 'POST',
		headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
	}).catch(() => undefined);
};

/** 真题擂台: a handful of one's own first questions; another handful for another `seed`. */
export const getAsked = async (token: string, seed: number): Promise<{ text: string; at: number }[]> => {
	const found = await parseJsonResponse<{ items: { text: string; at: number }[] }>(
		await fetch(`${WEBUI_API_BASE_URL}/prompts/asked?seed=${Math.max(0, Math.floor(seed))}`, {
			headers: { Accept: 'application/json', authorization: `Bearer ${token}` }
		})
	);
	return found?.items ?? [];
};
