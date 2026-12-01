import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	toast: { loading: vi.fn(), dismiss: vi.fn(), error: vi.fn() },
	show: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast: mocks.toast }));
vi.mock('./page-notices', () => ({ pageNotices: () => ({ show: mocks.show }) }));

const { lazy } = await import('./lazy-load');

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	Object.values(mocks.toast).forEach((fn) => fn.mockReset());
	mocks.show.mockReset();
});

const deferred = <T>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
	return { promise, resolve, reject };
};

describe('lazy', () => {
	it('loads once, then hands the module over at once', async () => {
		const importer = vi.fn(async () => ({ default: 'Dialog' }));
		const part = lazy(importer);
		expect(part.loaded).toBeNull();
		const [a, b] = await Promise.all([part.load(), part.load()]);
		expect([a, b, part.loaded]).toEqual(['Dialog', 'Dialog', 'Dialog']);
		await part.load();
		expect(importer).toHaveBeenCalledTimes(1);
	});

	it('says 「正在加载…」 for a slow load the person asked for, and clears it', async () => {
		const gate = deferred<{ default: string }>();
		const part = lazy(() => gate.promise, { feedback: true });
		const loading = part.load();
		await vi.advanceTimersByTimeAsync(399);
		expect(mocks.toast.loading).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(mocks.toast.loading).toHaveBeenCalledWith('正在加载…', expect.anything());
		gate.resolve({ default: 'Dialog' });
		expect(await loading).toBe('Dialog');
		expect(mocks.toast.dismiss).toHaveBeenCalled();
	});

	it('offers the new version when the part is gone after a deploy, and tries again next time', async () => {
		let fail = true;
		const part = lazy(
			async () => {
				if (fail) throw new TypeError('Failed to fetch dynamically imported module: /_app/x.js');
				return { default: 'Dialog' };
			},
			{ feedback: true }
		);
		expect(await part.load()).toBeNull();
		expect(mocks.show).toHaveBeenCalledWith('update');
		expect(mocks.toast.error).not.toHaveBeenCalled();
		fail = false;
		expect(await part.load()).toBe('Dialog');
	});

	it('says it could not load otherwise; quiet for loads the page makes on its own', async () => {
		const asked = lazy(() => Promise.reject(new Error('boom')), { feedback: true });
		expect(await asked.load()).toBeNull();
		expect(mocks.toast.error).toHaveBeenCalledTimes(1);
		const own = lazy(() => Promise.reject(new Error('boom')));
		expect(await own.load()).toBeNull();
		expect(mocks.toast.error).toHaveBeenCalledTimes(1);
		expect(mocks.show).not.toHaveBeenCalled();
	});
});
