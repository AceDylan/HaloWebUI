import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
	NOTIFICATION_CLICK_MESSAGE,
	listenForNotificationClicks,
	notificationClickPath,
	notify,
	type NotifyEnv
} from './notify';

const constructorApi = (impl?: (title: string, options?: NotificationOptions) => void) => {
	const calls: Array<[string, NotificationOptions | undefined]> = [];
	const Api = function (this: unknown, title: string, options?: NotificationOptions) {
		calls.push([title, options]);
		impl?.(title, options);
	} as unknown as NonNullable<NotifyEnv['Notification']>;
	Api.permission = 'granted';
	return { Api, calls };
};

describe('notify', () => {
	it('shows it through the service worker when there is one', async () => {
		const showNotification = vi.fn().mockResolvedValue(undefined);
		const { Api, calls } = constructorApi();
		const route = await notify(
			'Done | Halo',
			{ body: 'the reply', icon: '/static/favicon.png', tag: 'chat:c1', url: '/c/c1' },
			{ serviceWorker: { ready: Promise.resolve({ showNotification }) }, Notification: Api }
		);
		expect(route).toBe('service-worker');
		expect(showNotification).toHaveBeenCalledWith('Done | Halo', {
			body: 'the reply',
			icon: '/static/favicon.png',
			tag: 'chat:c1',
			renotify: true,
			data: { url: '/c/c1' }
		});
		expect(calls).toEqual([]);
	});

	it('falls back to the constructor without a usable service worker', async () => {
		const { Api, calls } = constructorApi();
		expect(await notify('A', { body: 'b', tag: 't' }, { serviceWorker: null, Notification: Api })).toBe(
			'constructor'
		);
		expect(calls[0][0]).toBe('A');
		expect(calls[0][1]).toMatchObject({ body: 'b', tag: 't', renotify: true });

		// the worker refuses (no active worker yet)
		const refused = vi.fn().mockRejectedValue(new TypeError('no active worker'));
		expect(
			await notify('B', {}, {
				serviceWorker: { ready: Promise.resolve({ showNotification: refused }) },
				Notification: Api
			})
		).toBe('constructor');

		// none registered: `ready` never settles
		expect(
			await notify('C', {}, {
				serviceWorker: { ready: new Promise(() => {}) },
				Notification: Api,
				readyTimeoutMs: 10
			})
		).toBe('constructor');
		expect(calls.map(([title]) => title)).toEqual(['A', 'B', 'C']);
	});

	it('stays quiet when neither works (Android Chrome without a worker)', async () => {
		const { Api } = constructorApi(() => {
			throw new TypeError("Failed to construct 'Notification': Illegal constructor.");
		});
		await expect(notify('A', { body: 'b' }, { serviceWorker: null, Notification: Api })).resolves.toBe(
			null
		);
		const refused = vi.fn().mockRejectedValue(new Error('nope'));
		await expect(
			notify('B', {}, {
				serviceWorker: { ready: Promise.resolve({ showNotification: refused }) },
				Notification: Api
			})
		).resolves.toBe(null);
		// no Notification API at all
		await expect(notify('C', {}, { serviceWorker: null, Notification: null })).resolves.toBe(null);
		// a broken environment never escapes either
		const broken = {
			get serviceWorker(): never {
				throw new Error('boom');
			},
			Notification: Api
		} as unknown as NotifyEnv;
		await expect(notify('D', {}, broken)).resolves.toBe(null);
	});

	it('does nothing without permission', async () => {
		const showNotification = vi.fn();
		const { Api, calls } = constructorApi();
		Api.permission = 'default';
		expect(
			await notify('A', {}, {
				serviceWorker: { ready: Promise.resolve({ showNotification }) },
				Notification: Api
			})
		).toBe(null);
		expect(showNotification).not.toHaveBeenCalled();
		expect(calls).toEqual([]);
	});
});

describe('notification clicks', () => {
	const origin = 'https://halo.example';

	it('reads only our own message and same-origin paths', () => {
		const message = (url: unknown) => ({ type: NOTIFICATION_CLICK_MESSAGE, url });
		expect(notificationClickPath(message('/c/abc'), origin)).toBe('/c/abc');
		expect(notificationClickPath(message(`${origin}/teams/t1?x=1#y`), origin)).toBe('/teams/t1?x=1#y');
		expect(notificationClickPath(message('https://evil.example/c/abc'), origin)).toBe(null);
		expect(notificationClickPath({ type: 'other', url: '/c/abc' }, origin)).toBe(null);
		expect(notificationClickPath(message(42), origin)).toBe(null);
		expect(notificationClickPath(null, origin)).toBe(null);
	});

	it('opens the path the service worker sends, until stopped', () => {
		const listeners = new Set<(event: MessageEvent) => void>();
		const source = {
			addEventListener: (_type: 'message', fn: (event: MessageEvent) => void) => listeners.add(fn),
			removeEventListener: (_type: 'message', fn: (event: MessageEvent) => void) =>
				listeners.delete(fn)
		};
		const open = vi.fn();
		const stop = listenForNotificationClicks(open, source, origin);
		const send = (data: unknown) =>
			listeners.forEach((fn) => fn({ data } as unknown as MessageEvent));
		send({ type: NOTIFICATION_CLICK_MESSAGE, url: '/c/abc' });
		send({ type: 'something-else' });
		expect(open).toHaveBeenCalledTimes(1);
		expect(open).toHaveBeenCalledWith('/c/abc');
		stop();
		expect(listeners.size).toBe(0);
		expect(listenForNotificationClicks(open, null, origin)).toBeTypeOf('function');
	});
});

// static/sw.js run in a sandbox: its click handler, and that the caching it does is still set up.
describe('service worker notificationclick', () => {
	const source = readFileSync(
		fileURLToPath(new URL('../../../static/sw.js', import.meta.url)),
		'utf8'
	);

	type FakeClient = {
		url: string;
		frameType?: string;
		focused?: boolean;
		visibilityState?: string;
		focus: ReturnType<typeof vi.fn>;
		postMessage: ReturnType<typeof vi.fn>;
	};

	const tab = (url: string, extra: Partial<FakeClient> = {}): FakeClient => {
		const client: FakeClient = {
			url,
			frameType: 'top-level',
			focus: vi.fn(),
			postMessage: vi.fn(),
			...extra
		};
		client.focus.mockResolvedValue(client);
		return client;
	};

	const loadWorker = (clients: FakeClient[]) => {
		const listeners: Record<string, (event: unknown) => void> = {};
		const openWindow = vi.fn().mockResolvedValue(null);
		const self = {
			location: { href: 'https://halo.example/sw.js?build=abc', origin: 'https://halo.example' },
			addEventListener: (type: string, fn: (event: unknown) => void) => {
				listeners[type] = fn;
			},
			skipWaiting: vi.fn(),
			clients: { matchAll: vi.fn().mockResolvedValue(clients), openWindow, claim: vi.fn() }
		};
		new Function('self', 'caches', 'fetch', source)(self, {}, vi.fn());

		const click = async (data: unknown) => {
			const close = vi.fn();
			let pending: Promise<unknown> = Promise.resolve();
			listeners.notificationclick({
				notification: { data, close },
				waitUntil: (promise: Promise<unknown>) => {
					pending = promise;
				}
			});
			await pending;
			return close;
		};
		return { listeners, click, openWindow };
	};

	it('keeps the caching listeners', () => {
		const { listeners } = loadWorker([]);
		expect(Object.keys(listeners).sort()).toEqual([
			'activate',
			'fetch',
			'install',
			'notificationclick'
		]);
	});

	it('focuses an open tab and has it open the chat in-app', async () => {
		const other = tab('https://halo.example/c/other', { focused: true });
		const { click, openWindow } = loadWorker([other]);
		const close = await click({ url: '/c/abc' });
		expect(close).toHaveBeenCalled();
		expect(other.focus).toHaveBeenCalled();
		expect(other.postMessage).toHaveBeenCalledWith({
			type: 'halo:notification-click',
			url: '/c/abc'
		});
		expect(openWindow).not.toHaveBeenCalled();
	});

	it('prefers a tab already on the chat, which only needs focus', async () => {
		const other = tab('https://halo.example/', { focused: true });
		const there = tab('https://halo.example/c/abc');
		const { click } = loadWorker([other, there]);
		await click({ url: '/c/abc' });
		expect(there.focus).toHaveBeenCalled();
		expect(there.postMessage).not.toHaveBeenCalled();
		expect(other.focus).not.toHaveBeenCalled();
	});

	it('opens a new tab when none is open, or only a frame in the Hub', async () => {
		const framed = tab('https://halo.example/c/x', { frameType: 'nested' });
		const { click, openWindow } = loadWorker([framed]);
		await click({ url: '/c/abc' });
		expect(openWindow).toHaveBeenCalledWith('https://halo.example/c/abc');
		expect(framed.focus).not.toHaveBeenCalled();
	});

	it('never leaves the site', async () => {
		const { click, openWindow } = loadWorker([]);
		await click({ url: 'https://evil.example/phish' });
		expect(openWindow).toHaveBeenCalledWith('https://halo.example/');
		await click(null);
		expect(openWindow).toHaveBeenLastCalledWith('https://halo.example/');
	});
});
