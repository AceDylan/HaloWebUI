/**
 * What this tab tells the server about being on screen, so a finished reply or a
 * pending approval is pushed to the notification webhook when the page is open on a
 * desktop nobody looks at (backend utils/presence.py). Sent in the socket handshake
 * (every connect and reconnect) and on each visibilitychange: event-driven, no
 * heartbeat. `hidden_ms` lets a hidden tab that reconnects keep the time it went away.
 */
export type TabVisibilityReport = { visible: boolean; hidden_ms: number };

type VisibilitySource = { visibilityState?: string };

export const createTabVisibility = (
	doc: VisibilitySource = typeof document === 'undefined' ? {} : document,
	clock: () => number = Date.now
) => {
	let hiddenSince: number | null = null;

	const report = (): TabVisibilityReport => {
		// No document (server render, odd embeds): say visible, never "away".
		const visible = (doc.visibilityState ?? 'visible') === 'visible';
		if (visible) {
			hiddenSince = null;
			return { visible: true, hidden_ms: 0 };
		}
		const now = clock();
		if (hiddenSince === null) hiddenSince = now;
		return { visible: false, hidden_ms: Math.max(0, now - hiddenSince) };
	};

	return { report };
};
