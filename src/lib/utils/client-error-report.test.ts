import { describe, expect, it, vi } from 'vitest';
import {
	buildClientErrorReport,
	createClientErrorReporter,
	postClientError,
	scrubText
} from './client-error-report';

const at = { route: '/c/abc?x=1#y', version: 'abc123' };

describe('client error report', () => {
	it('keeps the error, not what was typed: quotes blanked, URL queries cut, frames only', () => {
		const error = new SyntaxError(`Unexpected token in JSON: "我的密码是 hunter2" at 'note text'`);
		error.stack = [
			`SyntaxError: Unexpected token in JSON: "我的密码是 hunter2"`,
			'    at JSON.parse (<anonymous>)',
			'    at load (https://halo.example.com/_app/immutable/chunks/a.js?v=1#x:12:5)',
			'    secret line the user typed',
			...Array.from({ length: 30 }, (_, i) => `    at f${i} (https://halo.example.com/_app/b.js:${i}:1)`)
		].join('\n');
		const report = buildClientErrorReport({ error, source: 'rejection' }, at);
		expect(report.message).toBe(`SyntaxError: Unexpected token in JSON: "…" at '…'`);
		expect(report.message).not.toContain('hunter2');
		expect(report.stack).not.toContain('hunter2');
		expect(report.stack).not.toContain('secret');
		expect(report.stack).not.toContain('?v=1');
		expect(report.stack.split('\n')).toHaveLength(15);
		expect(report.route).toBe('/c/abc');
		expect(report).toMatchObject({ version: 'abc123', kind: 'error' });
		expect(scrubText('see https://x.example/p?token=abc and `rm -rf /`')).toBe('see https://x.example/p and `…`');
	});

	it('reports the same error once and at most 5 a minute, 30 a page', () => {
		let t = 0;
		const send = vi.fn(async () => {});
		const report = createClientErrorReporter({ send, now: () => t });
		const r = buildClientErrorReport({ error: new Error('x'), source: 'error' }, at);
		expect(report('a', r)).toBe(true);
		expect(report('a', r)).toBe(false);
		for (const sig of ['b', 'c', 'd', 'e']) expect(report(sig, r)).toBe(true);
		expect(report('f', r)).toBe(false); // sixth in the minute
		t = 61_000;
		expect(report('f', r)).toBe(true);
		for (let i = 0; i < 40; i += 1) {
			t += 61_000;
			report(`g${i}`, r);
		}
		expect(send).toHaveBeenCalledTimes(30);
	});

	it('stays silent when sending fails in any way', async () => {
		const report = createClientErrorReporter({
			send: () => {
				throw new Error('sync boom');
			}
		});
		expect(() => report('a', buildClientErrorReport({ error: new Error('x'), source: 'error' }, at))).not.toThrow();
		const rejecting = createClientErrorReporter({ send: async () => Promise.reject(new Error('offline')) });
		rejecting('b', buildClientErrorReport({ error: new Error('y'), source: 'error' }, at));
		await new Promise((resolve) => setTimeout(resolve, 0));
	});

	it('posts with the token and keepalive; skips without a token; swallows network and HTTP errors', async () => {
		const fetchMock = vi.fn(async () => new Response('{}', { status: 429 }));
		vi.stubGlobal('fetch', fetchMock);
		const r = buildClientErrorReport({ error: new Error('x'), source: 'error' }, at);
		await postClientError('/api/v1', () => 't0k')(r);
		expect(fetchMock).toHaveBeenCalledWith(
			'/api/v1/utils/client-error',
			expect.objectContaining({
				method: 'POST',
				keepalive: true,
				headers: expect.objectContaining({ Authorization: 'Bearer t0k' })
			})
		);
		expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual(r);
		await postClientError('/api/v1', () => null)(r);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await expect(postClientError('/api/v1', () => 't0k')(r)).resolves.toBeUndefined();
		vi.unstubAllGlobals();
	});
});
