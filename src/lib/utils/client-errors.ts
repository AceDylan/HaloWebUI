/**
 * Which uncaught errors the page owns up to (wired in hooks.client.ts, shown by page-notices.ts).
 *
 * An error thrown by a `$:` statement during a Svelte 4 update leaves the scheduler stuck:
 * nothing on the page updates any more, yet nothing looks broken. Those reach the window as an
 * `unhandledrejection` (the update runs in a microtask) carrying a real Error. The page then says
 * so once, quietly, with a way to reload.
 *
 * Kept quiet on purpose: requests the app cancelled, network drops (the reconnect mark covers
 * those), the API layer's rejections (plain strings / objects, not thrown code), ResizeObserver
 * noise, cross-origin "Script error.", and anything from browser extensions or other sites'
 * scripts. A chunk that will not load after a deploy is not an error of the page: it asks for a
 * reload into the new version instead.
 */

export type ClientErrorKind = 'ignore' | 'update' | 'error';

export type ClientErrorSource = 'error' | 'rejection' | 'route' | 'preload';

export type ClientErrorInput = {
	/** ErrorEvent.error, PromiseRejectionEvent.reason, the route's error, or Vite's preload error. */
	error: unknown;
	source: ClientErrorSource;
	/** ErrorEvent.message (window errors). */
	message?: string;
	/** ErrorEvent.filename: the script the error came from. */
	filename?: string;
};

type ErrorLike = { name: string; message: string; stack?: string };

/** An Error or a DOMException (a thrown value with a name and a message), not an API payload. */
export const isErrorLike = (value: unknown): value is ErrorLike =>
	value instanceof Error ||
	(!!value &&
		typeof value === 'object' &&
		typeof (value as any).name === 'string' &&
		typeof (value as any).message === 'string' &&
		typeof (value as any).stack === 'string');

const CHUNK =
	/Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Expected a JavaScript(?:-or-Wasm)? module script|Loading (?:CSS )?chunk [\w-]+ failed/i;
const NETWORK =
	/^(?:Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed|Network request failed|The network connection was lost\.?|network error)$/i;
const ABORT =
	/aborted|signal is aborted|The (?:user|operation) (?:was )?abort|^cancell?ed$|request (?:was )?cancell?ed|The play\(\) request was interrupted/i;
const QUIET_NAMES = new Set(['AbortError', 'CanceledError', 'TimeoutError', 'NotAllowedError']);
const EXTENSION = /(?:chrome|moz|safari(?:-web)?|ms-browser|edge)-extension:\/\/|webkit-masked-url:\/\//i;
const RESIZE_OBSERVER = /ResizeObserver loop/i;

const textOf = (input: ClientErrorInput): { name: string; message: string; stack: string } => {
	const error = input.error;
	if (isErrorLike(error)) {
		return { name: error.name, message: error.message ?? '', stack: error.stack ?? '' };
	}
	return { name: '', message: input.message ?? (typeof error === 'string' ? error : ''), stack: '' };
};

/** Script URLs of this page (same origin) or of nowhere in particular (inline, eval). */
const fromThisPage = (filename: string | undefined, origin: string): boolean => {
	if (!filename) return true;
	if (EXTENSION.test(filename)) return false;
	if (!/^https?:/i.test(filename)) return true;
	return !!origin && filename.startsWith(origin);
};

export const classifyClientError = (input: ClientErrorInput, origin = ''): ClientErrorKind => {
	const { name, message, stack } = textOf(input);
	const code = (input.error as any)?.code;

	if (name === 'ChunkLoadError' || CHUNK.test(message)) return 'update';
	if (input.source === 'preload') return 'update';
	// The error page (routes/+error.svelte) already tells about a route that failed to load.
	if (input.source === 'route') return 'ignore';

	if (QUIET_NAMES.has(name) || code === 'ERR_CANCELED' || ABORT.test(message)) return 'ignore';
	if (RESIZE_OBSERVER.test(message)) return 'ignore';
	if (name === 'TypeError' && NETWORK.test(message.trim())) return 'ignore';
	if (EXTENSION.test(stack) || EXTENSION.test(input.filename ?? '')) return 'ignore';

	if (input.source === 'rejection') {
		// The API helpers reject with the server's detail (a string or a JSON object); the
		// caller that forgot to catch it did not break the page.
		return isErrorLike(input.error) ? 'error' : 'ignore';
	}

	// window 'error': a cross-origin script hides everything but "Script error."
	if (/^Script error\.?$/i.test(message.trim()) && !isErrorLike(input.error)) return 'ignore';
	if (!fromThisPage(input.filename, origin)) return 'ignore';
	if (!message && !isErrorLike(input.error)) return 'ignore';
	return 'error';
};

/** One line that is the same for the same mistake thrown again (dedup), not for different ones. */
export const clientErrorSignature = (input: ClientErrorInput): string => {
	const { name, message, stack } = textOf(input);
	const frame =
		stack
			.split('\n')
			.map((line) => line.trim())
			.find((line) => /^at\s|@/.test(line)) ?? input.filename ?? '';
	return `${name}|${message.slice(0, 200)}|${frame.slice(0, 200)}`;
};

export type NoticeGate = {
	/** Whether this error gets a notice now; records it either way. */
	admit: (kind: ClientErrorKind, signature: string, now?: number) => boolean;
};

/**
 * The same error says so once per page; any error at most once per `cooldownMs`. "There is a new
 * version" is said once per page; after it, errors say nothing (the reload fixes both).
 */
export const createNoticeGate = ({ cooldownMs = 10 * 60 * 1000 } = {}): NoticeGate => {
	const seen = new Set<string>();
	let lastErrorAt = -Infinity;
	let updateShown = false;
	return {
		admit(kind, signature, now = Date.now()) {
			if (kind === 'ignore') return false;
			if (kind === 'update') {
				if (updateShown) return false;
				updateShown = true;
				return true;
			}
			const fresh = !seen.has(signature);
			seen.add(signature);
			if (!fresh || updateShown || now - lastErrorAt < cooldownMs) return false;
			lastErrorAt = now;
			return true;
		}
	};
};
