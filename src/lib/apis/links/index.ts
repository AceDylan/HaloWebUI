import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from '../response';

/** 链接要点 (backend/open_webui/utils/link_digest.py): one link, text or video being digested. */
export type LinkDigestJob = {
	id: string;
	url: string;
	source: string;
	status: 'running' | 'done' | 'error' | 'cancelled';
	step: string;
	title: string;
	author: string;
	note: string;
	model: string;
	/** Markdown, growing while it runs. */
	text: string;
	error: string;
	/** owner/name when the link is a GitHub repository. */
	repo?: string;
	created_at: number;
};

const request = async <T>(token: string, path: string, init: RequestInit = {}): Promise<T> =>
	parseJsonResponse<T>(
		await fetch(`${WEBUI_API_BASE_URL}/links/digest${path}`, {
			...init,
			headers: {
				Accept: 'application/json',
				authorization: `Bearer ${token}`,
				...(typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {})
			}
		})
	);

export const startLinkDigest = (token: string, text: string) =>
	request<LinkDigestJob>(token, '', { method: 'POST', body: JSON.stringify({ text }) });

export const startVideoDigest = (token: string, file: File) => {
	const body = new FormData();
	body.append('file', file);
	return request<LinkDigestJob>(token, '/video', { method: 'POST', body });
};

export const getLinkDigest = (token: string, id: string) =>
	request<LinkDigestJob>(token, `/${id}`);

/** The article or README it was made from; "" for a video. */
export const getLinkDigestMaterial = (token: string, id: string) =>
	request<{ text: string }>(token, `/${id}/material`);

export const cancelLinkDigest = (token: string, id: string) =>
	request<boolean>(token, `/${id}/cancel`, { method: 'POST' });
