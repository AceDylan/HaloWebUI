/**
 * When to show the 「重连中」 mark for the socket (page-notices.ts draws it; routes/+layout.svelte
 * feeds the socket's events in).
 *
 * Only a connection that stays down is worth a mark: it appears after `delayMs` of being
 * disconnected and goes as soon as the socket is back. The first connect of a page load gets
 * `firstConnectMs` before it counts as down, so a slow start never flashes the mark. A hidden
 * page shows nothing, and coming back (the tab or the phone woke up, or the Bookmark Hub showed
 * its frame again) starts the wait anew: the socket usually reconnects in that time.
 * Closing the socket on purpose (`io client disconnect`) is not "down".
 */

export type ConnectionWatch = {
	/** A socket was created and starts connecting. */
	started: () => void;
	connected: () => void;
	/** socket.io's disconnect reason. */
	disconnected: (reason?: string) => void;
	/** The page became visible (true) or hidden (false). */
	visible: (visible: boolean) => void;
	/** The page was shown again without a visibility change (the Hub switched back to it). */
	shown: () => void;
	dispose: () => void;
};

type Timers = {
	setTimeout: (callback: () => void, ms: number) => unknown;
	clearTimeout: (handle: any) => void;
};

export const CLIENT_DISCONNECT = 'io client disconnect';

export const createConnectionWatch = ({
	onChange,
	delayMs = 3000,
	firstConnectMs = 10000,
	timers = { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (h) => clearTimeout(h) }
}: {
	onChange: (reconnecting: boolean) => void;
	delayMs?: number;
	firstConnectMs?: number;
	timers?: Timers;
}): ConnectionWatch => {
	let active = false; // a socket exists and is meant to be connected
	let connected = false;
	let everConnected = false;
	let pageVisible = true;
	let showing = false;
	let timer: unknown = null;

	const set = (next: boolean) => {
		if (next === showing) return;
		showing = next;
		onChange(next);
	};
	const stop = () => {
		if (timer !== null) timers.clearTimeout(timer);
		timer = null;
	};
	const wait = (ms: number) => {
		stop();
		if (!active || connected || !pageVisible) return;
		timer = timers.setTimeout(() => {
			timer = null;
			if (active && !connected && pageVisible) set(true);
		}, ms);
	};

	return {
		started() {
			active = true;
			connected = false;
			everConnected = false;
			set(false);
			wait(firstConnectMs);
		},
		connected() {
			active = true;
			connected = true;
			everConnected = true;
			stop();
			set(false);
		},
		disconnected(reason) {
			connected = false;
			if (reason === CLIENT_DISCONNECT) {
				active = false;
				stop();
				set(false);
				return;
			}
			if (!showing && timer === null) wait(everConnected ? delayMs : firstConnectMs);
		},
		visible(visible) {
			if (visible === pageVisible) return;
			pageVisible = visible;
			if (!visible) {
				stop();
				set(false);
				return;
			}
			wait(everConnected ? delayMs : firstConnectMs);
		},
		shown() {
			if (connected || !active) return;
			// A mark left from while the frame was hidden (timers and the socket are throttled
			// there) goes; it comes back only if the socket is still down after the wait.
			set(false);
			wait(everConnected ? delayMs : firstConnectMs);
		},
		dispose() {
			active = false;
			stop();
			set(false);
		}
	};
};
