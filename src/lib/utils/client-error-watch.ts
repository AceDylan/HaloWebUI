/**
 * The page's net for uncaught errors (installed by hooks.client.ts): window `error`,
 * `unhandledrejection`, Vite's `vite:preloadError`, and SvelteKit's handleError for routes.
 * What deserves a word is decided in client-errors.ts; page-notices.ts says it.
 *
 * It also gets Svelte going again. An error thrown while Svelte 4 updates the page (a `$:`
 * statement, a template expression) leaves its scheduler marked as busy for good: from then on
 * no component on the page updates, which is the "nothing is broken but nothing moves" state.
 * Running the pending update once more (svelte/internal `flush`) clears that mark, so the rest
 * of the page carries on; the component that threw stays as it was, which is what the notice
 * says. Errors that get a notice are also reported to the server (client-error-report.ts).
 */
// Svelte 4's own update loop (the compiled components import it from here too).
import { flush } from 'svelte/internal';
import {
	classifyClientError,
	clientErrorSignature,
	createNoticeGate,
	type ClientErrorInput
} from './client-errors';
import { partLost } from './app-update';
import { pageNotices } from './page-notices';
import { WEBUI_API_BASE_URL, WEBUI_BUILD_HASH } from '$lib/constants';
import {
	buildClientErrorReport,
	createClientErrorReporter,
	postClientError
} from './client-error-report';

const gate = createNoticeGate();
// what gets a notice also goes to the server (client-error-report.ts: deduped, rate-limited, silent)
const report = createClientErrorReporter({
	send: postClientError(WEBUI_API_BASE_URL, () =>
		typeof localStorage === 'undefined' ? null : localStorage.token
	)
});
let installed = false;
let leaving = false;
let resumeQueued = false;

/** Runs the pending update once more (see above). Exported for client-error-watch.mount-test.ts. */
export const resumeSvelteUpdates = () => {
	resumeQueued = false;
	// A component that throws again here is dropped from the pass (Svelte empties its queue
	// before rethrowing), so the next pass has less to do and ends by clearing the busy mark.
	for (let attempt = 0; attempt < 3; attempt += 1) {
		try {
			flush();
			return;
		} catch (error) {
			console.error(error);
			note({ error, source: 'rejection' });
		}
	}
};

const queueResume = () => {
	if (resumeQueued) return;
	resumeQueued = true;
	// a task later: never inside an update that is still running
	setTimeout(resumeSvelteUpdates, 0);
};

// (a hoisted function: resumeSvelteUpdates above reports through it)
function note(input: ClientErrorInput) {
	if (leaving) return;
	const kind = classifyClientError(input, typeof location === 'undefined' ? '' : location.origin);
	if (kind === 'ignore') return;
	const signature = clientErrorSignature(input);
	if (kind === 'error') {
		try {
			report(
				signature,
				buildClientErrorReport(input, {
					route: typeof location === 'undefined' ? '' : location.pathname,
					version: WEBUI_BUILD_HASH
				})
			);
		} catch {
			// reporting must never become the next error
		}
	}
	if (gate.admit(kind, signature)) {
		if (kind === 'update') void partLost();
		else pageNotices().show(kind);
	}
}

/** SvelteKit's handleError (a route's load or render failed; its error page is already up). */
export const noteRouteError = (error: unknown, status?: number) => {
	if (status === 404) return;
	note({ error, source: 'route' });
};

export const installClientErrorWatch = (win: Window = window) => {
	if (installed) return;
	installed = true;
	// requests cut off by leaving the page are not errors of the page
	win.addEventListener('pagehide', () => (leaving = true));
	win.addEventListener('pageshow', () => (leaving = false));
	win.addEventListener('error', (event: ErrorEvent) => {
		note({ error: event.error, message: event.message, filename: event.filename, source: 'error' });
		queueResume();
	});
	win.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
		note({ error: event.reason, source: 'rejection' });
		queueResume();
	});
	// A lazily loaded part of the app is gone after a deploy (Vite's preload helper).
	win.addEventListener('vite:preloadError', (event: Event) => {
		note({ error: (event as Event & { payload?: unknown }).payload, source: 'preload' });
	});
};
