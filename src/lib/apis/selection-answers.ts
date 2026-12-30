import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from './response';

/** An answer to a question about selected words. The server makes and stores it (backend
 * utils/selection_answers.py): a page only reads it, from wherever it had got to. */
export type SelectionAnswer = {
	state: 'streaming' | 'done' | 'error';
	/** Where `text` starts (0: everything again) and where to read on. */
	from: number;
	text: string;
	seen: number;
	error: string;
	model: string;
	usage: Record<string, unknown> | null;
};

export type SelectionQuestion = {
	/** The turn being answered: asking twice starts one. */
	id: string;
	chat_id: string;
	thread: object;
	/** The body of a chat completion, or the sentence to check. */
	completion?: object;
	verify?: { quote: string; context: string; question: string; model: string };
};

/** The server's own limits (backend utils/fact_check.py). */
export const FACT_QUOTE_MAX_CHARS = 2000;
const CONTEXT_MAX_CHARS = 4000;
export const FACT_QUESTION_MAX_CHARS = 600;

/** The part of an answer around the selected words. They come from the rendered page, so the
 * Markdown may not hold them letter for letter: then the place they were at, by share of the text. */
export const factContext = (content: string, quote: string, at: number, total: number): string => {
	if (content.length <= CONTEXT_MAX_CHARS) return content;
	const found = content.indexOf(quote.trim().slice(0, 16));
	const place = found >= 0 ? found : Math.round((content.length * at) / Math.max(1, total));
	const start = Math.max(0, Math.min(place - 1500, content.length - CONTEXT_MAX_CHARS));
	return content.slice(start, start + CONTEXT_MAX_CHARS);
};

const URL = `${WEBUI_API_BASE_URL}/selection-answers`;
const headers = (token: string) => ({
	Authorization: `Bearer ${token}`,
	'Content-Type': 'application/json'
});
const pause = (ms: number, signal?: AbortSignal) =>
	new Promise<void>((done) => {
		const timer = setTimeout(done, ms);
		signal?.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
	});
/** The server's answer to the request itself; anything else (no network, a proxy's 502) may pass. */
const isRefusal = (error: unknown) => {
	const status = Number((error as { status?: number } | null)?.status);
	return status >= 400 && status < 500 && status !== 408;
};

/** Start an answer. Tried again when the network fails: the same id starts one. */
export const startSelectionAnswer = async (
	token: string,
	body: SelectionQuestion,
	waits = [1000, 3000]
): Promise<SelectionAnswer> => {
	for (let attempt = 0; ; attempt++) {
		try {
			return await parseJsonResponse<SelectionAnswer>(
				await fetch(URL, { method: 'POST', headers: headers(token), body: JSON.stringify(body) })
			);
		} catch (error) {
			if (isRefusal(error) || attempt >= waits.length) throw error;
			await pause(waits[attempt]);
		}
	}
};

/** Read an answer to its end, through dropped connections. `onUpdate` gets the whole text so far.
 * Resolves with null when stopped, or when the server no longer has it (restarted meanwhile). */
export const followSelectionAnswer = async (
	token: string,
	id: string,
	onUpdate: (content: string) => void,
	signal: AbortSignal,
	retryMs = 1500
): Promise<(SelectionAnswer & { content: string }) | null> => {
	let content = '';
	let seen = 0;
	while (!signal.aborted) {
		try {
			const part = await parseJsonResponse<SelectionAnswer>(
				await fetch(`${URL}/${id}?seen=${seen}`, { headers: headers(token), signal })
			);
			if (signal.aborted) return null;
			content = part.from === 0 ? part.text : content + part.text;
			seen = part.seen;
			if (part.state !== 'streaming') return { ...part, content };
			if (part.text) onUpdate(content);
		} catch (error) {
			if (isRefusal(error)) return null;
			await pause(retryMs, signal);
		}
	}
	return null;
};

export const dropSelectionAnswer = (token: string, id: string) =>
	fetch(`${URL}/${id}`, { method: 'DELETE', headers: headers(token) }).catch(() => undefined);
