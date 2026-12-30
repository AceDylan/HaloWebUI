// Root layout wiring: mounting while the network is down must not expose its private slot.
// All requests and transports are local fixtures (no real credentials, socket or backend).
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { get } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/c/protected?tab=chat#reply');
const nav = vi.hoisted(() => ({ goto: vi.fn(), reauth: vi.fn() }));
vi.mock('$app/navigation', () => ({ goto: nav.goto }));
vi.mock('$app/stores', async () => ({
	page: (await import('svelte/store')).readable({ url: new URL('http://localhost/c/protected') })
}));
vi.mock('$lib/utils/hub-embed', async () => ({
	...(await vi.importActual<typeof import('$lib/utils/hub-embed')>('$lib/utils/hub-embed')),
	requestHubReauth: nav.reauth
}));
vi.mock('$lib/i18n', async () => ({
	default: (await import('svelte/store')).readable({ t: (s: string) => s }),
	initI18n: vi.fn(),
	getLanguages: vi.fn(),
	changeLanguage: vi.fn()
}));
vi.mock('$lib/apis', () => ({ getBackendConfig: vi.fn(), executeToolServer: vi.fn() }));
vi.mock('$lib/utils/pwa', () => ({ initPWAInstallSupport: async () => () => {} }));
vi.mock('$lib/utils/notify', () => ({
	listenForNotificationClicks: () => () => {},
	notify: vi.fn()
}));
vi.mock('$lib/utils/scrollbars', () => ({ initScrollbarAutohide: vi.fn() }));
vi.mock('socket.io-client', () => ({
	io: () => ({ on: vi.fn(), off: vi.fn(), emit: vi.fn(), disconnect: vi.fn() })
}));
vi.mock(
	'$lib/components/app/AppSidebar.svelte',
	() => import('$lib/test-support/PassThrough.svelte')
);
vi.mock(
	'$lib/components/NotificationToast.svelte',
	() => import('$lib/test-support/PassThrough.svelte')
);
vi.mock('svelte-sonner', async () => ({
	Toaster: (await import('$lib/test-support/PassThrough.svelte')).default,
	toast: { error: vi.fn() }
}));

let Layout: ComponentType;
let app: SvelteComponent;
const mount = () => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Layout({ target });
	return target;
};
beforeAll(async () => {
	Layout = (await import('./+layout.svelte')).default;
});
afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	(await import('$lib/stores')).user.set(undefined);
	localStorage.clear();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

it('keeps the private slot closed through a failed session check, then opens the original page on retry', async () => {
	const { getBackendConfig } = await import('$lib/apis');
	const { user } = await import('$lib/stores');
	vi.mocked(getBackendConfig).mockResolvedValue({
		status: true,
		features: {},
		default_prompt_suggestions: []
	});
	localStorage.setItem('token', 'stored');
	localStorage.setItem('locale', 'en-US');
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(new Response('', { status: 503 }))
		.mockResolvedValueOnce(
			Response.json({
				id: 'alice',
				role: 'user',
				name: 'Alice',
				email: 'alice@example.test',
				profile_image_url: '',
				token: 'renewed'
			})
		);
	vi.stubGlobal('fetch', fetch);
	const failed = mount();
	await vi.waitFor(() =>
		expect(failed.querySelector('[data-session-unavailable] button')?.textContent?.trim()).toBe(
			'Retry'
		)
	);
	expect(failed.querySelector('#main-content')).toBeFalsy();
	expect(get(user)).toBeUndefined();
	expect(nav.reauth).not.toHaveBeenCalled();
	expect(nav.goto).not.toHaveBeenCalled();
	expect(localStorage.getItem('token')).toBe('stored');
	// Domino has no browser navigation: model reload by remounting the same URL/storage.
	let retried: HTMLElement | undefined;
	const reload = vi.fn(() => {
		app.$destroy();
		retried = mount();
	});
	Object.defineProperty(window.location, 'reload', { value: reload, configurable: true });
	try {
		failed.querySelector('button')?.dispatchEvent(new window.Event('click'));
		expect(reload).toHaveBeenCalledOnce();
		await vi.waitFor(() => expect(retried?.querySelector('#main-content')).toBeTruthy());
	} finally {
		Reflect.deleteProperty(window.location, 'reload');
	}
	expect(get(user)?.id).toBe('alice');
	expect(localStorage.getItem('token')).toBe('renewed');
});

it('boots 置顶小窗 in the Hub without a session check, a socket or presence: it is no tab somebody looks at', async () => {
	const { getBackendConfig } = await import('$lib/apis');
	const { socket } = await import('$lib/stores');
	const { initScrollbarAutohide } = await import('$lib/utils/scrollbars');
	socket.set(null);
	localStorage.setItem('token', 'stored');
	const fetch = vi.fn();
	vi.stubGlobal('fetch', fetch);
	const path = window.location.pathname;
	window.location.pathname = '/task-window';
	try {
		const target = mount();
		await vi.waitFor(() => expect(target.querySelector('#main-content')).toBeTruthy());
		expect(getBackendConfig).not.toHaveBeenCalled();
		expect(initScrollbarAutohide).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
		expect(get(socket)).toBeNull();
		expect(localStorage.getItem('token')).toBe('stored');
	} finally {
		window.location.pathname = path;
	}
});
