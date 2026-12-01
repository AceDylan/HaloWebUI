/**
 * Keeps a long-open tab signed in (routes/+layout.svelte). A sign-in token lives 30 days, and the
 * session check (GET /api/v1/auths/, backend routers/auths.py) hands back a new one once it is
 * past half its life — but the page used to ask only when it loaded, so a tab left open for a
 * month (the Bookmark Hub's frame is never closed) was signed out. Now it asks every few hours,
 * and when the page comes back on screen after a while.
 *
 * Only a definite 401 for the token this tab still uses signs it out. A dropped network, a
 * server error, or a token another tab has replaced meanwhile never does: it asks again later.
 */

/** The session check's answer: the HTTP status and the token it handed back; null when the
 *  request did not get an answer at all (offline, network error). */
export type SessionCheckResult = { status: number; token?: string | null } | null;

type Handle = ReturnType<typeof setTimeout>;
type Timers = {
	setTimeout: (callback: () => void, ms: number) => Handle;
	clearTimeout: (handle: Handle) => void;
};

export const SESSION_CHECK_EVERY_MS = 3 * 60 * 60 * 1000;
/** Back on screen after this long without a check: check now. */
export const SESSION_STALE_MS = 30 * 60 * 1000;
/** After an unanswered check. */
export const SESSION_RETRY_MS = 5 * 60 * 1000;

export const createSessionRenewal = ({
	check,
	getToken,
	onToken,
	onUnauthorized,
	everyMs = SESSION_CHECK_EVERY_MS,
	staleMs = SESSION_STALE_MS,
	retryMs = SESSION_RETRY_MS,
	now = () => Date.now(),
	online = () => typeof navigator === 'undefined' || navigator.onLine !== false,
	timers = {
		setTimeout: (cb, ms) => setTimeout(cb, ms),
		clearTimeout: (handle) => clearTimeout(handle)
	}
}: {
	check: (token: string) => Promise<SessionCheckResult>;
	getToken: () => string | null | undefined;
	/** A renewed token for this session: store it where requests and the socket read it. */
	onToken: (token: string) => void;
	/** The server refused this tab's token: sign out. */
	onUnauthorized: () => void;
	everyMs?: number;
	staleMs?: number;
	retryMs?: number;
	now?: () => number;
	online?: () => boolean;
	timers?: Timers;
}) => {
	let running = false;
	let timer: Handle | null = null;
	let lastCheckAt = 0;
	let inFlight: Promise<void> | null = null;

	const schedule = (ms: number) => {
		if (timer !== null) timers.clearTimeout(timer);
		timer = running ? timers.setTimeout(() => void checkNow(), ms) : null;
	};

	const checkNow = (): Promise<void> => {
		if (!running) return Promise.resolve();
		if (inFlight) return inFlight;
		const token = getToken();
		if (!token) {
			schedule(everyMs);
			return Promise.resolve();
		}
		if (!online()) {
			schedule(retryMs);
			return Promise.resolve();
		}
		inFlight = (async () => {
			let result: SessionCheckResult = null;
			try {
				result = await check(token);
			} catch {
				result = null;
			}
			if (!running) return;
			const current = getToken();
			if (result && result.status >= 200 && result.status < 300) {
				lastCheckAt = now();
				if (result.token && result.token !== token && current === token) onToken(result.token);
				schedule(everyMs);
			} else if (result?.status === 401 && current === token) {
				stop();
				onUnauthorized();
			} else {
				// no answer, a server error, or the token changed meanwhile: ask again later
				schedule(result?.status === 401 ? everyMs : retryMs);
			}
		})().finally(() => {
			inFlight = null;
		});
		return inFlight;
	};

	const stop = () => {
		running = false;
		schedule(0);
	};

	return {
		/** Signed in (the page load has just checked): check every few hours from now. */
		start() {
			if (running) return;
			running = true;
			lastCheckAt = now();
			schedule(everyMs);
		},
		/** The page is on screen again: check if the last answer is old. */
		visible() {
			if (running && now() - lastCheckAt >= staleMs) void checkNow();
		},
		/** Signed out or the page is going away. */
		stop,
		checkNow
	};
};
