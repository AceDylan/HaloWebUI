/**
 * Uncaught errors the page owns up to (client-errors.ts kind 'error', the ones that get the
 * notice) also go to the server: POST /api/v1/utils/client-error with the signed-in token.
 *
 * Nothing a person typed leaves with it: quoted text in the message is blanked, URLs lose their
 * query and fragment, and only stack frame lines are kept (15 at most). The same error is sent
 * once per page; at most 5 a minute and 30 a page go out. Sending is fire-and-forget: a failure
 * (offline, 401, 429, a server error) is dropped without a word, so a report can never raise
 * another notice or another report.
 */
import type { ClientErrorInput } from './client-errors';

export type ClientErrorReport = {
	message: string;
	stack: string;
	route: string;
	version: string;
	kind: 'error';
};

const MAX_MESSAGE = 300;
const MAX_FRAMES = 15;

/** Blanks quoted text (where user input ends up in messages) and URL queries / fragments. */
export const scrubText = (text: string): string =>
	text
		.replace(/(["'`])(?:(?!\1)[^\\\n]|\\.){0,2000}\1/g, '$1…$1')
		.replace(/(https?:\/\/[^\s?#)]+)[?#][^\s)]*/g, '$1')
		.replace(/\s+/g, ' ')
		.trim();

const frameLines = (stack: string) =>
	stack
		.split('\n')
		.map((line) => line.trim())
		// "at fn (url:1:2)" (Chrome) or "fn@url:1:2" (Firefox / Safari): code locations only
		.filter((line) => /^at\s/.test(line) || /^[\w$.<>\[\]/ ]*@/.test(line))
		.slice(0, MAX_FRAMES)
		.map((line) => line.replace(/(https?:\/\/[^\s?#)]+)[?#][^\s:)]*/g, '$1'));

export const buildClientErrorReport = (
	input: ClientErrorInput,
	{ route, version }: { route: string; version: string }
): ClientErrorReport => {
	const error = input.error as { name?: unknown; message?: unknown; stack?: unknown } | null;
	const name = typeof error?.name === 'string' ? error.name : '';
	const raw =
		typeof error?.message === 'string' ? error.message : (input.message ?? (typeof input.error === 'string' ? input.error : ''));
	const message = scrubText(`${name && !raw.startsWith(name) ? `${name}: ` : ''}${raw}`).slice(0, MAX_MESSAGE);
	const stack = typeof error?.stack === 'string' ? frameLines(error.stack).join('\n') : '';
	return { message: message || name || 'Error', stack, route: route.split(/[?#]/)[0], version, kind: 'error' };
};

type Send = (report: ClientErrorReport) => Promise<unknown>;

/** Dedups by signature and limits the rate; `send` failures are swallowed. */
export const createClientErrorReporter = ({
	send,
	perMinute = 5,
	perPage = 30,
	now = () => Date.now()
}: {
	send: Send;
	perMinute?: number;
	perPage?: number;
	now?: () => number;
}) => {
	const seen = new Set<string>();
	const sentAt: number[] = [];
	let total = 0;
	return (signature: string, report: ClientErrorReport): boolean => {
		if (seen.has(signature)) return false;
		const t = now();
		while (sentAt.length && t - sentAt[0] >= 60_000) sentAt.shift();
		if (sentAt.length >= perMinute || total >= perPage) return false;
		seen.add(signature);
		sentAt.push(t);
		total += 1;
		try {
			void Promise.resolve(send(report)).catch(() => {});
		} catch {
			// a reporter must never be the next error
		}
		return true;
	};
};

/** The real transport: the page's token, keepalive so a report survives a reload. */
export const postClientError =
	(apiBase: string, getToken: () => string | null | undefined): Send =>
	async (report) => {
		const token = getToken();
		if (!token) return;
		try {
			await fetch(`${apiBase}/utils/client-error`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
				body: JSON.stringify(report),
				keepalive: true
			});
		} catch {
			// offline: drop it
		}
	};
