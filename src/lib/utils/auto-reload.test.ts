import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAutoReload, isQuiet, type Moment } from './auto-reload';

const at = (over: Partial<Moment>): Moment => ({
	now: 1_000_000,
	hidden: false,
	lastInput: 0,
	shownAt: 0,
	...over
});

describe('isQuiet', () => {
	it('waits for a pause while somebody uses the page', () => {
		expect(isQuiet(at({ lastInput: 1_000_000 - 5_000 }))).toBe(false);
		expect(isQuiet(at({ lastInput: 1_000_000 - 30_000 }))).toBe(true);
	});
	it('takes a hidden page, a few seconds after the last key', () => {
		expect(isQuiet(at({ hidden: true, lastInput: 1_000_000 - 1_000 }))).toBe(false);
		expect(isQuiet(at({ hidden: true, lastInput: 1_000_000 - 6_000 }))).toBe(true);
	});
	it('takes a page somebody just came back to, until they touch it or start reading', () => {
		expect(isQuiet(at({ shownAt: 1_000_000 - 2_000 }))).toBe(true);
		expect(isQuiet(at({ shownAt: 1_000_000 - 2_000, lastInput: 1_000_000 - 1_000 }))).toBe(false);
		expect(isQuiet(at({ shownAt: 1_000_000 - 20_000 }))).toBe(false);
	});
});

describe('auto reload', () => {
	let build: string | null;
	let busy: boolean;
	let hidden: boolean;
	let lastInput: number;
	let stored: Map<string, string>;
	const reload = vi.fn();
	const onWaiting = vi.fn();
	const onGone = vi.fn();
	const make = (storage: Pick<Storage, 'getItem' | 'setItem'> | null = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) }) =>
		createAutoReload({
			running: 'old',
			serving: async () => build,
			moment: () => ({ now: Date.now(), hidden, lastInput, shownAt: 0 }),
			busy: () => busy,
			reload,
			onWaiting,
			onGone,
			storage,
			storageKey: 'k'
		});

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(1_000_000);
		build = 'new';
		busy = false;
		hidden = false;
		lastInput = 0;
		stored = new Map();
		[reload, onWaiting, onGone].forEach((fn) => fn.mockReset());
	});
	afterEach(() => vi.useRealTimers());

	it('reloads a quiet page into the new build, without a word', async () => {
		await make().check();
		expect(reload).toHaveBeenCalledTimes(1);
		expect(onWaiting).not.toHaveBeenCalled();
	});

	it('does nothing while the build is the same or the server is away', async () => {
		const page = make();
		build = 'old';
		await page.check();
		build = null;
		await page.check(true);
		await vi.advanceTimersByTimeAsync(300_000);
		expect(reload).not.toHaveBeenCalled();
	});

	it('waits for the person to finish, says so after a while, then reloads', async () => {
		busy = true;
		await make().check();
		await vi.advanceTimersByTimeAsync(50_000);
		expect(onWaiting).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(300_000);
		expect(onWaiting.mock.calls).toEqual([[false]]);
		busy = false;
		lastInput = Date.now();
		await vi.advanceTimersByTimeAsync(20_000);
		expect(reload).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(15_000);
		expect(reload).toHaveBeenCalledTimes(1);
	});

	it('asks again right before: a server that went down or back keeps the page', async () => {
		busy = true;
		const page = make();
		await page.check();
		busy = false;
		build = null;
		await vi.advanceTimersByTimeAsync(20_000);
		expect(reload).not.toHaveBeenCalled();
		build = 'old';
		await vi.advanceTimersByTimeAsync(20_000);
		expect(onGone).toHaveBeenCalledTimes(1);
		expect(reload).not.toHaveBeenCalled();
	});

	it('reloads once per build: a page that comes back old only offers it', async () => {
		await make().check();
		await make().check();
		await vi.advanceTimersByTimeAsync(300_000);
		expect(reload).toHaveBeenCalledTimes(1);
		expect(onWaiting.mock.calls).toEqual([[true]]);
		build = 'newer';
		await make().check();
		expect(reload).toHaveBeenCalledTimes(2);
	});

	it('never reloads when it cannot remember that it did', async () => {
		const refuses = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
		await make(null).check();
		await make(refuses).check();
		expect(reload).not.toHaveBeenCalled();
		expect(onWaiting).toHaveBeenCalledWith(true);
	});

	it('does not wait for a pause when a part of the build is gone, but still for work', async () => {
		lastInput = Date.now();
		busy = true;
		const page = make();
		expect(await page.lost()).toBe(true);
		expect(reload).not.toHaveBeenCalled();
		expect(onWaiting).toHaveBeenCalledWith(false);
		busy = false;
		expect(await page.lost()).toBe(true);
		expect(reload).toHaveBeenCalledTimes(1);

		build = 'old';
		expect(await make().lost()).toBe(false);
	});
});
