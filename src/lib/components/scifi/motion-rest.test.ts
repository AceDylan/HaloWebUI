// motion-rest.ts: the backdrop decoration rests after a quiet minute and goes on at the first
// input; the class on <html> follows, and goes when nothing listens any more.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REST_AFTER_MS, REST_CLASS, motionRest } from './motion-rest';

let classes: Set<string>;
let win: EventTarget;

beforeEach(() => {
	vi.useFakeTimers();
	classes = new Set();
	win = new EventTarget();
	vi.stubGlobal('window', win);
	vi.stubGlobal('document', {
		documentElement: {
			classList: {
				toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name))
			}
		}
	});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('motionRest', () => {
	it('rests after a quiet minute and wakes at the first input', () => {
		const seen: boolean[] = [];
		const stop = motionRest.subscribe((on) => seen.push(on));
		expect(seen).toEqual([false]);

		vi.advanceTimersByTime(REST_AFTER_MS - 10_000);
		win.dispatchEvent(new Event('pointermove'));
		vi.advanceTimersByTime(REST_AFTER_MS - 10_000);
		// input within the minute keeps it going
		expect(seen).toEqual([false]);
		expect(classes.has(REST_CLASS)).toBe(false);

		vi.advanceTimersByTime(15_000);
		expect(seen).toEqual([false, true]);
		expect(classes.has(REST_CLASS)).toBe(true);

		win.dispatchEvent(new Event('scroll'));
		expect(seen).toEqual([false, true, false]);
		expect(classes.has(REST_CLASS)).toBe(false);
		stop();
	});

	it('takes the class off when the last listener leaves', () => {
		const stop = motionRest.subscribe(() => {});
		vi.advanceTimersByTime(REST_AFTER_MS + 5_000);
		expect(classes.has(REST_CLASS)).toBe(true);
		stop();
		expect(classes.has(REST_CLASS)).toBe(false);
		// nothing listens: no timer left running
		vi.advanceTimersByTime(REST_AFTER_MS * 2);
		expect(classes.has(REST_CLASS)).toBe(false);
	});
});
