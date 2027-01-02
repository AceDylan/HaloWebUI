// What a play keeps on this device and in the save: the two are merged, and another account on the
// same device starts without what the last one left there.
import { beforeEach, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

const empty = () => ({ n: {}, lo: {}, own: [], day: {}, pref: {}, doc: {} as Record<string, { v: string; at: number }>, at: 0 });
const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);

import { closeSave, docOf, openSave, save } from './save';
import { syncedRows } from './synced';

const device = () =>
	Object.defineProperties({} as Record<string, string>, {
		getItem: { value(this: Record<string, string>, key: string) { return this[key] ?? null; } },
		setItem: { value(this: Record<string, string>, key: string, text: string) { this[key] = String(text); } },
		removeItem: { value(this: Record<string, string>, key: string) { delete this[key]; } }
	});
const rows = syncedRows<{ at: number; q?: string }>('play.test', 'halo.orbit.test.v1', 3, (row) => row.at);

beforeEach(() => {
	(globalThis as unknown as { localStorage: unknown }).localStorage = device();
	api.getOrbitState.mockReset().mockImplementation(async () => empty());
	api.saveOrbitState.mockReset().mockImplementation(async (_token: string, state: unknown) => state);
});

it('keeps the newest few, here and in the save, and reads the later of two', async () => {
	await openSave('alice');
	rows.write({ a: { at: 1 }, b: { at: 2 }, c: { at: 3 }, d: { at: 4 } });
	expect(Object.keys(rows.read()).sort()).toEqual(['b', 'c', 'd']);
	expect(Object.keys(JSON.parse(docOf(get(save), 'play.test')))).toEqual(['d', 'c', 'b']);
	localStorage.setItem('halo.orbit.test.v1', JSON.stringify({ d: { at: 9, q: 'later' } }));
	expect(rows.read().d).toEqual({ at: 9, q: 'later' });
	closeSave('alice');
});

it('does not hand the rows of one account to the next one on this device', async () => {
	await openSave('alice');
	rows.write({ hers: { at: 5, q: 'her own question' } });
	closeSave('alice');
	await openSave('alice');
	expect(rows.read().hers?.q).toBe('her own question');
	closeSave('alice');

	await openSave('bob');
	expect(rows.read()).toEqual({});
	rows.write({ his: { at: 6 } });
	expect(docOf(get(save), 'play.test')).not.toContain('hers');
	closeSave('bob');
});
