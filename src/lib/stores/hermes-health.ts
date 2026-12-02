// The Hermes gateway's health for the composer's Hermes chip: a red dot when it cannot be
// reached, an amber one when it is degraded, nothing when all is well.
//
// Read only while someone shows it: the chip (HermesRunOptions, there only while the chat's
// model is Hermes) subscribes. Then it is checked once on subscribing, once when the window
// comes back to the foreground, and every 60 s while the page is visible; a hidden page does
// not poll. The server caches the answer (~10 s, GET /api/v1/hermes/health), so tabs coming
// back together do not each reach the gateway.

import { readable } from 'svelte/store';
import { toast } from 'svelte-sonner';
import { getHermesHealth, type HermesHealthState } from '$lib/apis/hermes';

export type HermesHealth = HermesHealthState | 'unknown';

export const HERMES_HEALTH_POLL_MS = 60_000;
/** A check this recent is not repeated when a chip mounts or the window comes back. */
export const HERMES_HEALTH_MIN_GAP_MS = 10_000;
export const HERMES_DOWN_SEND_NOTICE = 'Hermes 网关暂时连不上，消息会自动重试约 1 分钟';

type Listening = {
	addEventListener: (type: string, listener: () => void) => void;
	removeEventListener: (type: string, listener: () => void) => void;
};

export type HermesHealthEnv = {
	fetchState: () => Promise<HermesHealthState>;
	doc: (Listening & { visibilityState?: string }) | null;
	win: Listening | null;
	setInterval: (fn: () => void, ms: number) => unknown;
	clearInterval: (id: unknown) => void;
	now: () => number;
};

export const createHermesHealth = (env: HermesHealthEnv) => {
	let current: HermesHealth = 'unknown';
	let lastAt = Number.NEGATIVE_INFINITY;
	let inflight: Promise<void> | null = null;
	let publish: ((value: HermesHealth) => void) | null = null;

	const check = (force = false): Promise<void> => {
		if (inflight) return inflight;
		if (!force && env.now() - lastAt < HERMES_HEALTH_MIN_GAP_MS) return Promise.resolve();
		inflight = (async () => {
			try {
				current = await env.fetchState();
				publish?.(current);
			} catch {
				// HaloWebUI itself did not answer (offline, signed out, an older server): what
				// was known stays; this is not news about the gateway.
			} finally {
				lastAt = env.now();
				inflight = null;
			}
		})();
		return inflight;
	};

	const store = readable<HermesHealth>(current, (set) => {
		publish = set;
		set(current);
		let timer: unknown = null;
		const visible = () => env.doc?.visibilityState !== 'hidden';
		const startTimer = () => {
			if (timer === null) {
				timer = env.setInterval(() => {
					if (visible()) void check(true);
				}, HERMES_HEALTH_POLL_MS);
			}
		};
		const stopTimer = () => {
			if (timer !== null) {
				env.clearInterval(timer);
				timer = null;
			}
		};
		const onForeground = () => {
			if (visible()) {
				void check();
				startTimer();
			} else {
				stopTimer();
			}
		};
		env.doc?.addEventListener('visibilitychange', onForeground);
		env.win?.addEventListener('focus', onForeground);
		onForeground();
		return () => {
			env.doc?.removeEventListener('visibilitychange', onForeground);
			env.win?.removeEventListener('focus', onForeground);
			stopTimer();
			publish = null;
		};
	});

	return {
		subscribe: store.subscribe,
		/** Ask now (a recent answer is reused unless `force`). */
		check,
		/** The last known state, without subscribing (which would start polling). */
		current: () => current
	};
};

export type HermesHealthStore = ReturnType<typeof createHermesHealth>;

export const hermesHealth: HermesHealthStore = createHermesHealth({
	fetchState: () => getHermesHealth(localStorage.token),
	doc: typeof document === 'undefined' ? null : document,
	win: typeof window === 'undefined' ? null : window,
	setInterval: (fn, ms) => setInterval(fn, ms),
	clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
	now: () => Date.now()
});

/**
 * Sending to Hermes while its gateway is down: say so without holding the message back (the
 * server retries the start for about a minute). True when the notice was shown.
 */
export const noticeHermesDownOnSend = (health: HermesHealthStore = hermesHealth): boolean => {
	if (health.current() !== 'down') return false;
	toast.warning(HERMES_DOWN_SEND_NOTICE, { id: 'hermes-down-on-send' });
	void health.check();
	return true;
};

/** The chip's words for a state worth a dot; empty when there is nothing to say. */
export const hermesHealthTitle = (state: HermesHealth): string =>
	state === 'down'
		? 'Hermes 网关暂时连不上：发出的消息会自动重试约 1 分钟'
		: state === 'degraded'
			? 'Hermes 网关降级运行：有就绪检查没通过，回复可能变慢或失败'
			: '';
