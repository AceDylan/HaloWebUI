import { afterEach, expect, it, vi } from 'vitest';
import { saveHermesWorkStrategy, type WorkStrategy } from './index';

afterEach(() => {
	vi.unstubAllGlobals();
});
it('sends the revision and rejects a stale write without falling back to the unguarded API', async () => {
	const fetch = vi.fn(async () => new Response(JSON.stringify({ detail: '配置已变化' }), { status: 409 }));
	vi.stubGlobal('fetch', fetch);
	const config = { version: 2 } as WorkStrategy;
	const revision = 'a'.repeat(64);
	await expect(saveHermesWorkStrategy('test-token', config, revision)).rejects.toMatchObject({ status: 409 });
	expect(fetch).toHaveBeenCalledOnce();
	expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/work-config\/checked$/), expect.objectContaining({
		method: 'PUT', body: JSON.stringify({ config, revision })
	}));
});
