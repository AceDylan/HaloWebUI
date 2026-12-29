import { describe, expect, it, vi } from 'vitest';

import { fetchServingBuild, runningBuild } from './build-update';

const answer = (body: unknown, status = 200) =>
	vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('build update', () => {
	it('only compares real builds', () => {
		expect(runningBuild('aaa')).toBe('aaa');
		expect(runningBuild('dev-build')).toBe('');
		expect(runningBuild(undefined)).toBe(runningBuild());
		expect(runningBuild(null)).toBe('');
	});

	it('reads the serving build, and null while the server is away or does not say', async () => {
		const fetchImpl = answer({ version: '1.0', build: 'bbb' });
		expect(await fetchServingBuild(fetchImpl)).toBe('bbb');
		expect(vi.mocked(fetchImpl).mock.calls[0][1]).toMatchObject({ cache: 'no-store' });
		expect(await fetchServingBuild(answer({ build: 'bbb' }, 502))).toBeNull();
		expect(await fetchServingBuild(answer({ version: '1.0' }))).toBeNull();
		expect(await fetchServingBuild(answer({ build: 'dev-build' }))).toBeNull();
		expect(
			await fetchServingBuild(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))
		).toBeNull();
	});
});
