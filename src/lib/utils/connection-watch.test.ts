import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_DISCONNECT, createConnectionWatch } from './connection-watch';

let shown: boolean[];
const watch = () =>
	createConnectionWatch({ onChange: (on) => shown.push(on), delayMs: 3000, firstConnectMs: 10000 });
const last = () => shown.at(-1) ?? false;

beforeEach(() => {
	shown = [];
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('connection watch', () => {
	it('shows nothing while the first connect of a page load is under way, even a slow one', () => {
		const w = watch();
		w.started();
		vi.advanceTimersByTime(6000);
		w.connected();
		vi.advanceTimersByTime(20000);
		expect(shown).toEqual([]);
	});

	it('marks a first connect that never comes, after the longer grace', () => {
		const w = watch();
		w.started();
		vi.advanceTimersByTime(9999);
		expect(last()).toBe(false);
		vi.advanceTimersByTime(1);
		expect(last()).toBe(true);
	});

	it('ignores a blip, marks a drop that lasts three seconds and clears it on reconnect', () => {
		const w = watch();
		w.started();
		w.connected();
		w.disconnected('transport close');
		vi.advanceTimersByTime(2000);
		w.connected();
		vi.advanceTimersByTime(5000);
		expect(shown).toEqual([]);

		w.disconnected('ping timeout');
		vi.advanceTimersByTime(1500);
		w.disconnected('transport error'); // another failed attempt does not restart the wait
		vi.advanceTimersByTime(1500);
		expect(last()).toBe(true);
		w.connected();
		expect(shown).toEqual([true, false]);
	});

	it('says nothing when the socket is closed on purpose', () => {
		const w = watch();
		w.started();
		w.connected();
		w.disconnected(CLIENT_DISCONNECT);
		vi.advanceTimersByTime(60000);
		expect(shown).toEqual([]);
	});

	it('hides while the page is hidden and gives a page coming back its moment to reconnect', () => {
		const w = watch();
		w.started();
		w.connected();
		w.disconnected('transport close');
		vi.advanceTimersByTime(3000);
		expect(last()).toBe(true);
		w.visible(false);
		expect(last()).toBe(false);
		vi.advanceTimersByTime(60000);
		expect(last()).toBe(false);
		// back on screen: the socket reconnects within the wait, no flash
		w.visible(true);
		vi.advanceTimersByTime(1200);
		w.connected();
		vi.advanceTimersByTime(10000);
		expect(shown).toEqual([true, false]);
	});

	it('restarts the wait when the Hub shows its frame again, also over a mark left from hiding', () => {
		const w = watch();
		w.started();
		w.connected();
		w.disconnected('transport close');
		vi.advanceTimersByTime(2500);
		w.shown();
		vi.advanceTimersByTime(2500);
		expect(shown).toEqual([]);
		vi.advanceTimersByTime(500);
		expect(last()).toBe(true);
		// back from the Hub's other tab: the socket gets its moment, no stale mark
		w.shown();
		expect(last()).toBe(false);
		vi.advanceTimersByTime(1000);
		w.connected();
		vi.advanceTimersByTime(5000);
		expect(shown).toEqual([true, false]);
		// still down after the wait: the mark returns
		w.disconnected('transport close');
		vi.advanceTimersByTime(3000);
		w.shown();
		vi.advanceTimersByTime(3000);
		expect(shown).toEqual([true, false, true, false, true]);
		// connected all along: nothing to do
		w.connected();
		w.shown();
		expect(last()).toBe(false);
	});

	it('clears its mark and timers when disposed', () => {
		const w = watch();
		w.started();
		w.connected();
		w.disconnected('transport close');
		vi.advanceTimersByTime(3000);
		w.dispose();
		vi.advanceTimersByTime(60000);
		expect(shown).toEqual([true, false]);
	});
});
