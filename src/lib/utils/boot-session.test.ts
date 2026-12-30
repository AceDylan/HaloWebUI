import { afterEach, describe, expect, it, vi } from 'vitest';
import { readBootConfig, restoreBootSession } from './boot-session';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api/v1' }));
const valid = () =>
	Response.json({
		id: 'alice',
		role: 'user',
		name: 'Alice',
		email: 'alice@example.test',
		profile_image_url: '',
		token: 'renewed'
	});
function boot(pathname = '/c/chat') {
	const values = new Map([['token', 'old']]);
	const options = {
		configToken: values.get('token') ?? null,
		storage: {
			getItem: (k: string) => values.get(k) ?? null,
			removeItem: (k: string) => values.delete(k),
			setItem: (k: string, v: string) => values.set(k, v)
		},
		location: { pathname, search: '?page=1', hash: '#answer' },
		isDisposed: () => false,
		loadConfig: vi.fn(async () => ({})),
		accept: vi.fn(),
		reauth: vi.fn(),
		redirect: vi.fn(async () => {})
	};
	return { ...options, run: () => restoreBootSession(options), values };
}
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('root layout session restoration', () => {
	it.each([
		['lost network', () => Promise.reject(new Error('offline'))],
		['upstream failed', () => new Response('', { status: 503 })],
		['forbidden without proof of logout', () => new Response('', { status: 403 })],
		['invalid gateway HTML', () => new Response('<html>not the API</html>')],
		['partial user', () => Response.json({ id: 'alice' })]
	])(
		'%s gates private routes without destroying sign-in; retry can open them',
		async (_, first) => {
			const f = boot();
			const fetch = vi
				.fn()
				.mockImplementationOnce(first as () => unknown)
				.mockResolvedValueOnce(valid());
			vi.stubGlobal('fetch', fetch);
			expect(await f.run()).toBe('retry');
			expect(f.values.get('token')).toBe('old');
			expect(f.accept).not.toHaveBeenCalled();
			expect(f.reauth).not.toHaveBeenCalled();
			expect(f.redirect).not.toHaveBeenCalled();
			expect(await f.run()).toBe('ready');
			expect(f.values.get('token')).toBe('renewed');
			expect(f.accept).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer old');
		}
	);

	it('aborts a hung check and offers retry', async () => {
		vi.useFakeTimers();
		vi.stubGlobal(
			'fetch',
			vi.fn(
				(_url, options) =>
					new Promise((_ok, reject) =>
						options.signal.addEventListener('abort', () => reject(new Error('timeout')))
					)
			)
		);
		const f = boot();
		const run = f.run();
		await vi.advanceTimersByTimeAsync(15000);
		expect(await run).toBe('retry');
		expect(f.values.get('token')).toBe('old');
		expect(f.reauth).not.toHaveBeenCalled();
	});

	it('only a definite 401 clears the checked credential and initiates sign-in', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('', { status: 401 }))
		);
		const f = boot();
		expect(await f.run()).toBe('ready');
		expect(f.values.has('token')).toBe(false);
		expect(f.redirect).toHaveBeenCalledWith('/auth?redirect=%2Fc%2Fchat%3Fpage%3D1%23answer');
		expect(f.reauth).toHaveBeenCalledOnce();
		expect(f.accept).not.toHaveBeenCalled();
	});
	it.each(['/auth', '/s/share-id', '/burn/note-id'])(
		'does not replace a public/explicit sign-in URL %s',
		async (path) => {
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => new Response('', { status: 502 }))
			);
			const f = boot(path);
			expect(await f.run()).toBe('ready');
			expect(f.accept).not.toHaveBeenCalled();
			expect(f.reauth).not.toHaveBeenCalled();
			expect(f.redirect).not.toHaveBeenCalled();
		}
	);
	it.each([401, 200])(
		'never overwrites a newer credential, even with a late %i',
		async (status) => {
			const f = boot();
			vi.stubGlobal(
				'fetch',
				vi.fn(async () => {
					f.values.set('token', 'new-account');
					return status === 200 ? valid() : new Response('', { status });
				})
			);
			expect(await f.run()).toBe('retry');
			expect(f.values.get('token')).toBe('new-account');
			expect(f.reauth).not.toHaveBeenCalled();
			expect(f.accept).not.toHaveBeenCalled();
		}
	);
	it('never opens a session using configuration fetched for an earlier account', async () => {
		const f = boot();
		f.values.set('token', 'another-account');
		const fetch = vi.fn();
		vi.stubGlobal('fetch', fetch);
		expect(await f.run()).toBe('retry');
		expect(f.accept).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it('bounds the cold config request before the login check', async () => {
		vi.useFakeTimers();
		const request = vi.fn(
			(token: string, signal: AbortSignal) =>
				new Promise((_ok, fail) => {
					signal.addEventListener('abort', () => fail(new Error('aborted')));
				})
		);
		const pending = expect(readBootConfig('presented', request)).rejects.toThrow('aborted');
		await vi.advanceTimersByTimeAsync(15000);
		await pending;
		expect(request.mock.calls[0][0]).toBe('presented');
	});

	it('rechecks the credential after authenticated config lookup', async () => {
		const f = boot();
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => valid())
		);
		f.loadConfig.mockImplementationOnce(async () => {
			f.values.delete('token');
			return {};
		});
		expect(await f.run()).toBe('retry');
		expect(f.values.has('token')).toBe(false);
		expect(f.accept).not.toHaveBeenCalled();
	});
});
