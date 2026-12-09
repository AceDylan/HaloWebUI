import { WEBUI_API_BASE_URL } from '$lib/constants';

/** A model the image studio lists (a selection id: it keeps its connection). */
export type ImageDefaultModelCandidate = {
	id: string;
	name: string;
	connection: string;
	provider: string;
};

export type HermesImageEngine = 'gpt-image' | 'google' | 'offiagy';

/** What Hermes draws with now (admins only); `error` when Hermes could not be reached. */
export type HermesImageDefault = {
	engine?: HermesImageEngine | string;
	google_model?: string;
	engines?: string[];
	error?: string;
};

export type ImageDefaultModelState = {
	/** null: the default (`default_id`) */
	model: string | null;
	name: string | null;
	/** false: set, but the model is gone or no longer allowed */
	available: boolean | null;
	candidates: ImageDefaultModelCandidate[];
	/** the candidate an unset default draws with (listed once, as 默认) */
	default_id?: string | null;
	hermes_wanted: { engine: HermesImageEngine; google_model: string; same_model: boolean };
	hermes?: HermesImageDefault;
};

async function call<T>(token: string, path = '', body?: object): Promise<T> {
	const res = await fetch(`${WEBUI_API_BASE_URL}/image-default-model/${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	const data = await res.json().catch(() => ({}));
	if (!res.ok)
		throw new Error(typeof data.detail === 'string' ? data.detail : '请求失败，请稍后再试');
	return data as T;
}

export const getImageDefaultModel = (token: string) => call<ImageDefaultModelState>(token);
export const setImageDefaultModel = (token: string, model: string | null) =>
	call<ImageDefaultModelState>(token, '', { model });
export const syncImageDefaultModelToHermes = (token: string) =>
	call<ImageDefaultModelState>(token, 'hermes-sync', {});
/** Just the stored value (the image studio opens with it). */
export const getImageDefaultModelBrief = (token: string) =>
	call<{ model: string | null }>(token, '?brief=true');
