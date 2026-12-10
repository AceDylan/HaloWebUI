import { afterEach, expect, it, vi } from 'vitest';
import { steerHermesRun } from './index';

vi.mock('$lib/constants', () => ({ WEBUI_API_BASE_URL: '/api/v1' }));
afterEach(() => vi.unstubAllGlobals());

it('posts both target IDs and preserves the server target-conflict reason', async () => {
	const fetch = vi
		.fn()
		.mockResolvedValue(
			Response.json(
				{ detail: { code: 'steer_target_changed', message: 'changed' } },
				{ status: 409 }
			)
		);
	vi.stubGlobal('fetch', fetch);
	await expect(steerHermesRun('token', 'c', 'm', 'r', 'guide')).rejects.toMatchObject({
		status: 409,
		code: 'steer_target_changed',
		detail: 'changed',
		runEnded: false
	});
	const [url, init] = fetch.mock.calls[0];
	expect(url).toBe('/api/v1/hermes/steer');
	expect(init.method).toBe('POST');
	expect(JSON.parse(init.body)).toEqual({
		chat_id: 'c',
		message_id: 'm',
		run_id: 'r',
		text: 'guide'
	});
	expect(fetch).toHaveBeenCalledOnce();
});
