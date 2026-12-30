import { WEBUI_API_BASE_URL } from '$lib/constants';
import type { Sealed } from '$lib/utils/burn-crypto';
import { parseJsonResponse } from '../response';

// 阅后即焚 (backend/open_webui/routers/burn.py): only ciphertext goes through here.
const request = async <T>(path: string, method = 'GET', token = '', body?: object): Promise<T> =>
	parseJsonResponse<T>(
		await fetch(`${WEBUI_API_BASE_URL}/burn/${path}`, {
			method,
			cache: 'no-store',
			headers: {
				Accept: 'application/json',
				...(body ? { 'Content-Type': 'application/json' } : {}),
				...(token ? { authorization: `Bearer ${token}` } : {})
			},
			...(body ? { body: JSON.stringify(body) } : {})
		})
	);

export const createBurnNote = (token: string, { iv, ciphertext }: Sealed) =>
	request<{ id: string; expires_at: number }>('', 'POST', token, { iv, ciphertext });

/** Whether it is still there; does not use it up. No account needed. */
export const peekBurnNote = (id: string) =>
	request<{ available: boolean; expires_at: number | null }>(encodeURIComponent(id));

/** Takes it from the server, which forgets it in the same step. No account needed. */
export const openBurnNote = (id: string) =>
	request<Sealed>(`${encodeURIComponent(id)}/open`, 'POST');

export const discardBurnNote = (token: string, id: string) =>
	request<boolean>(encodeURIComponent(id), 'DELETE', token);
