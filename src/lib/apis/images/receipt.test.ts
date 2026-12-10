import { afterEach, expect, it, vi } from 'vitest';
import { joinImageGeneration, imageGenerations } from './index';
import { CONNECTION_LOST, RECEIPT_ABSENT, RECEIPT_UNKNOWN } from '$lib/utils/image-studio-run';

afterEach(() => { vi.unstubAllGlobals(); });

it('reads only the receipt, never posts a generation when a worker does not have it', async () => {
	const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ state: 'unknown' })));
	vi.stubGlobal('fetch', fetch);
	await expect(joinImageGeneration('t', 'same-id', Date.now())).rejects.toBe(RECEIPT_UNKNOWN);
	expect(fetch).toHaveBeenCalledTimes(1);
	const [url, options] = fetch.mock.calls[0];
	expect(url).toMatch(/\/generations\/same-id$/);
	expect(options.method ?? 'GET').toBe('GET');
	expect(options.body).toBeUndefined();
	expect(options.headers.authorization).toBe('Bearer t');
});

it('a gateway timeout or unreadable lookup does not confirm that a run failed', async () => {
	const fetch = vi.fn()
		.mockResolvedValueOnce(new Response('gateway timeout', { status: 504 }))
		.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));
	vi.stubGlobal('fetch', fetch);
	await expect(imageGenerations('t', { prompt: 'cat', client_request_id: 'r' })).rejects.toBe(CONNECTION_LOST);
	await expect(joinImageGeneration('t', 'r', Date.now())).rejects.toBe(CONNECTION_LOST);
});

it('distinguishes a confirmed failure from an unavailable receipt', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ state: 'failed', detail: 'bad size' }))));
	await expect(joinImageGeneration('t', 'r', Date.now())).rejects.toBe('bad size');
});

it('calls a run absent only when the server kept records since before it began', async () => {
	const reply = (body: object) => vi.fn().mockImplementation(async () => new Response(JSON.stringify({ state: 'unknown', ...body })));
	const began = Date.now() - 60_000;
	vi.stubGlobal('fetch', reply({ covers_seconds: 600 }));
	await expect(joinImageGeneration('t', 'r', began)).rejects.toBe(RECEIPT_ABSENT);
	// restarted after the run began, just before it, or an older server that does not say
	for (const body of [{ covers_seconds: 20 }, { covers_seconds: 62 }, {}]) {
		vi.stubGlobal('fetch', reply(body));
		await expect(joinImageGeneration('t', 'r', began)).rejects.toBe(RECEIPT_UNKNOWN);
	}
});
