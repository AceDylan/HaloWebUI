import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from './response';

export type FactCheck = { verdict: 'true' | 'off' | 'unknown'; content: string };

/** The server's own limits (backend utils/fact_check.py). */
export const FACT_QUOTE_MAX_CHARS = 2000;
const CONTEXT_MAX_CHARS = 4000;
const QUESTION_MAX_CHARS = 600;

/** The part of an answer around the selected words. They come from the rendered page, so the
 * Markdown may not hold them letter for letter: then the place they were at, by share of the text. */
export const factContext = (content: string, quote: string, at: number, total: number): string => {
	if (content.length <= CONTEXT_MAX_CHARS) return content;
	const found = content.indexOf(quote.trim().slice(0, 16));
	const place = found >= 0 ? found : Math.round((content.length * at) / Math.max(1, total));
	const start = Math.max(0, Math.min(place - 1500, content.length - CONTEXT_MAX_CHARS));
	return content.slice(start, start + CONTEXT_MAX_CHARS);
};

export const checkFact = async (
	token: string,
	body: { quote: string; context: string; question: string },
	signal?: AbortSignal
): Promise<FactCheck> =>
	parseJsonResponse<FactCheck>(
		await fetch(`${WEBUI_API_BASE_URL}/fact-check`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
			body: JSON.stringify({ ...body, question: body.question.slice(0, QUESTION_MAX_CHARS) }),
			signal
		})
	);
