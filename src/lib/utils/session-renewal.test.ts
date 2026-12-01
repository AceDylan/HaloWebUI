import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionRenewal, type SessionCheckResult } from './session-renewal';

const HOUR = 60 * 60 * 1000;
let token: string | null;
let answers: Array<SessionCheckResult | Error>;
let checked: string[];
let renewed: string[];
let signedOut: number;
let online: boolean;

const renewal = () =>
	createSessionRenewal({
		check: async (presented) => {
			checked.push(presented);
			const answer = answers.length ? answers.shift()! : { status: 200, token: presented };
			if (answer instanceof Error) throw answer;
			return answer;
		},
		getToken: () => token,
		onToken: (next) => {
			renewed.push(next);
			token = next;
		},
		onUnauthorized: () => (signedOut += 1),
		online: () => online
	});

beforeEach(() => {
	vi.useFakeTimers();
	token = 'old';
	answers = [];
	checked = [];
	renewed = [];
	signedOut = 0;
	online = true;
});
afterEach(() => vi.useRealTimers());

describe('session renewal', () => {
	it('asks every three hours and keeps a renewed token', async () => {
		const r = renewal();
		r.start();
		await vi.advanceTimersByTimeAsync(3 * HOUR - 1);
		expect(checked).toEqual([]);
		answers.push({ status: 200, token: 'old' }, { status: 200, token: 'new' });
		await vi.advanceTimersByTimeAsync(1);
		expect(checked).toEqual(['old']);
		expect(renewed).toEqual([]);
		await vi.advanceTimersByTimeAsync(3 * HOUR);
		expect(renewed).toEqual(['new']);
		expect(token).toBe('new');
		await vi.advanceTimersByTimeAsync(3 * HOUR);
		expect(checked).toEqual(['old', 'old', 'new']);
	});

	it('checks when the page comes back after half an hour, not sooner', async () => {
		const r = renewal();
		r.start();
		await vi.advanceTimersByTimeAsync(29 * 60 * 1000);
		r.visible();
		await vi.advanceTimersByTimeAsync(0);
		expect(checked).toEqual([]);
		await vi.advanceTimersByTimeAsync(60 * 1000);
		r.visible();
		r.visible();
		await vi.advanceTimersByTimeAsync(0);
		expect(checked).toEqual(['old']);
	});

	it('signs out on a 401 for the token it still uses, and stops', async () => {
		const r = renewal();
		r.start();
		answers.push({ status: 401 });
		await r.checkNow();
		expect(signedOut).toBe(1);
		await vi.advanceTimersByTimeAsync(10 * HOUR);
		expect(checked).toHaveLength(1);
	});

	it('never signs out when the network is down or the server fails', async () => {
		const r = renewal();
		r.start();
		answers.push(null, new Error('Failed to fetch'), { status: 502 }, { status: 503 });
		await r.checkNow();
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(checked).toHaveLength(4);
		expect(signedOut).toBe(0);
		// offline: it does not even ask, and tries again later
		online = false;
		await r.checkNow();
		expect(checked).toHaveLength(4);
		online = true;
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(checked).toHaveLength(5);
		expect(signedOut).toBe(0);
	});

	it('ignores a 401 for a token another tab has replaced meanwhile', async () => {
		const r = renewal();
		r.start();
		let release!: (value: SessionCheckResult) => void;
		const slow = createSessionRenewal({
			check: () => new Promise((resolve) => (release = resolve)),
			getToken: () => token,
			onToken: () => {},
			onUnauthorized: () => (signedOut += 1)
		});
		slow.start();
		const pending = slow.checkNow();
		token = 'signed-in-again';
		release({ status: 401 });
		await pending;
		expect(signedOut).toBe(0);
		r.stop();
		slow.stop();
	});

	it('does nothing without a token or after stop', async () => {
		token = null;
		const r = renewal();
		r.start();
		await vi.advanceTimersByTimeAsync(4 * HOUR);
		expect(checked).toEqual([]);
		token = 'old';
		r.stop();
		await vi.advanceTimersByTimeAsync(10 * HOUR);
		r.visible();
		expect(checked).toEqual([]);
	});
});
