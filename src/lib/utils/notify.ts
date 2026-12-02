/**
 * Browser notifications that also work on Android Chrome.
 *
 * Android Chrome has no `new Notification(...)`: the constructor throws ("Illegal
 * constructor"), only a service worker may show one. So the page asks its service worker
 * (static/sw.js) first and falls back to the constructor where there is none. One tag per
 * chat / channel / team: a newer notification replaces the older one instead of piling up.
 * A click lands in sw.js (notificationclick), which focuses an open tab and sends it here
 * (listenForNotificationClicks) to open `url`, or opens a new tab.
 *
 * Never throws and never rejects: a notification is a courtesy, never a reason for the chat
 * to fail. Permission is only read here; asking for it stays with the settings switch.
 */

export type NotifyOptions = {
	body?: string;
	icon?: string;
	/** Same tag, same notification: a newer one replaces it (and alerts again). */
	tag?: string;
	/** Same-origin path a click opens, e.g. `/c/<chat id>`. */
	url?: string;
};

export type NotifyRoute = 'service-worker' | 'constructor';

type Registration = {
	showNotification: (title: string, options?: NotificationOptions) => Promise<void>;
};

export type NotifyEnv = {
	serviceWorker?: { ready: Promise<Registration> } | null;
	Notification?:
		| ({ new (title: string, options?: NotificationOptions): unknown } & {
				permission?: NotificationPermission | string;
		  })
		| null;
	/** How long to wait for an active service worker before falling back. */
	readyTimeoutMs?: number;
};

/** The message sw.js posts to the tab it focused for a notification click. */
export const NOTIFICATION_CLICK_MESSAGE = 'halo:notification-click';

const READY_TIMEOUT_MS = 3000;

const browserEnv = (): NotifyEnv => {
	let serviceWorker: NotifyEnv['serviceWorker'] = null;
	try {
		if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
			serviceWorker = navigator.serviceWorker as unknown as NotifyEnv['serviceWorker'];
		}
	} catch {
		serviceWorker = null;
	}
	return {
		serviceWorker,
		Notification: typeof Notification === 'undefined' ? null : Notification
	};
};

// `ready` never settles on a page without a registered worker (plain http, a blocked
// registration): give up after a moment rather than leave the notification hanging.
const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T | null> =>
	new Promise((resolve) => {
		const timer = setTimeout(() => resolve(null), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			() => {
				clearTimeout(timer);
				resolve(null);
			}
		);
	});

export const notify = async (
	title: string,
	{ body, icon, tag, url }: NotifyOptions = {},
	env: NotifyEnv = browserEnv()
): Promise<NotifyRoute | null> => {
	try {
		const NotificationApi = env.Notification;
		// No permission (or no Notification API at all): nothing can be shown either way.
		if (!NotificationApi || NotificationApi.permission !== 'granted') return null;

		// `renotify` is missing from TypeScript's DOM types; Chrome honours it.
		const options: NotificationOptions & { renotify?: boolean } = {
			...(body !== undefined ? { body } : {}),
			...(icon ? { icon } : {}),
			...(tag ? { tag, renotify: true } : {}),
			data: { url: url ?? null }
		};

		const serviceWorker = env.serviceWorker;
		if (serviceWorker?.ready) {
			const registration = await withTimeout(
				Promise.resolve(serviceWorker.ready),
				env.readyTimeoutMs ?? READY_TIMEOUT_MS
			);
			if (registration && typeof registration.showNotification === 'function') {
				try {
					await registration.showNotification(title, options);
					return 'service-worker';
				} catch {
					// fall back to the constructor below
				}
			}
		}

		try {
			new NotificationApi(title, options);
			return 'constructor';
		} catch {
			return null; // Android Chrome without a service worker
		}
	} catch {
		return null;
	}
};

/** The same-origin path a notification-click message asks this tab to open, or null. */
export const notificationClickPath = (data: unknown, origin: string): string | null => {
	if (!data || typeof data !== 'object') return null;
	const message = data as { type?: unknown; url?: unknown };
	if (message.type !== NOTIFICATION_CLICK_MESSAGE || typeof message.url !== 'string') return null;
	try {
		const target = new URL(message.url, origin);
		if (target.origin !== origin) return null;
		return `${target.pathname}${target.search}${target.hash}`;
	} catch {
		return null;
	}
};

type MessageSource = {
	addEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
	removeEventListener: (type: 'message', listener: (event: MessageEvent) => void) => void;
	startMessages?: () => void;
};

/** Open what sw.js says a clicked notification points at; returns the cleanup. */
export const listenForNotificationClicks = (
	open: (path: string) => void,
	source: MessageSource | null = typeof navigator !== 'undefined' && 'serviceWorker' in navigator
		? (navigator.serviceWorker as unknown as MessageSource)
		: null,
	origin: string = typeof location === 'undefined' ? '' : location.origin
): (() => void) => {
	if (!source) return () => {};
	const onMessage = (event: MessageEvent) => {
		const path = notificationClickPath(event?.data, origin);
		if (path) open(path);
	};
	try {
		source.addEventListener('message', onMessage);
		// addEventListener alone may leave the worker's messages queued until the page loads.
		source.startMessages?.();
	} catch {
		return () => {};
	}
	return () => {
		try {
			source.removeEventListener('message', onMessage);
		} catch {
			// ignored
		}
	};
};
