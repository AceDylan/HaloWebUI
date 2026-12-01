import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	PER_CHAT_INDEX_KEY,
	PER_CHAT_KEEP,
	cleanUpPerChatOnce,
	createDebouncedStore,
	readStored,
	removeStored,
	writeStored
} from './storage';

/** A Storage of a given capacity (in characters) that throws like a full browser storage. */
const fakeStorage = (capacity = Infinity) => {
	const data = new Map<string, string>();
	const used = () => [...data].reduce((sum, [k, v]) => sum + k.length + v.length, 0);
	return {
		data,
		get length() {
			return data.size;
		},
		key: (i: number) => [...data.keys()][i] ?? null,
		getItem: (k: string) => (data.has(k) ? data.get(k)! : null),
		setItem: (k: string, v: string) => {
			const before = data.get(k);
			data.set(k, String(v));
			if (used() > capacity) {
				if (before === undefined) data.delete(k);
				else data.set(k, before);
				throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
			}
		},
		removeItem: (k: string) => void data.delete(k)
	};
};
const state = (id: string) => `chat-session-state-${id}::u1`;
const draft = (id: string) => `chat-input-${id}::u1`;
const index = (store: ReturnType<typeof fakeStorage>) => JSON.parse(store.getItem(PER_CHAT_INDEX_KEY) ?? '[]');

describe('safe storage', () => {
	it('never throws: blocked storage reads null and writes false', () => {
		const blocked = {
			length: 0,
			key: () => null,
			getItem: () => {
				throw new Error('SecurityError');
			},
			setItem: () => {
				throw new Error('SecurityError');
			},
			removeItem: () => {
				throw new Error('SecurityError');
			}
		};
		expect(readStored('a', blocked)).toBeNull();
		expect(writeStored('a', 'b', blocked)).toBe(false);
		expect(() => removeStored('a', blocked)).not.toThrow();
		expect(writeStored('a', 'b', null)).toBe(false);
	});

	it('keeps the most recent chats only, and never the new chat’s own entries', () => {
		const store = fakeStorage();
		writeStored(state('new'), '{}', store);
		writeStored(draft(''), '{"prompt":"x"}', store);
		for (let i = 0; i < PER_CHAT_KEEP + 5; i += 1) writeStored(state(`c${i}`), '{}', store);
		expect(store.getItem(state('c0'))).toBeNull();
		expect(store.getItem(state('c4'))).toBeNull();
		expect(store.getItem(state('c5'))).toBe('{}');
		expect(store.getItem(state('new'))).toBe('{}');
		expect(store.getItem(draft(''))).toBe('{"prompt":"x"}');
		expect(index(store)).toHaveLength(PER_CHAT_KEEP);
		// using an old chat again makes it recent
		writeStored(state('c5'), '{"a":1}', store);
		writeStored(state('z'), '{}', store);
		expect(store.getItem(state('c5'))).toBe('{"a":1}');
		expect(store.getItem(state('c6'))).toBeNull();
		removeStored(state('z'), store);
		expect(index(store)).not.toContain(state('z'));
	});

	it('makes room when the storage is full and tries once more', () => {
		const store = fakeStorage(4000);
		for (let i = 0; i < 30; i += 1) writeStored(state(`c${i}`), 'x'.repeat(100), store);
		expect(writeStored(draft('c29'), 'y'.repeat(800), store)).toBe(true);
		expect(store.getItem(draft('c29'))).toBe('y'.repeat(800));
		expect(store.getItem(state('c0'))).toBeNull();
		expect(store.getItem(state('c29'))).toBe('x'.repeat(100));
		// still too big after trimming: false, nothing thrown
		expect(writeStored('huge', 'z'.repeat(10000), store)).toBe(false);
	});

	it('trims what piled up before once, composer toggles first and drafts last', () => {
		const store = fakeStorage();
		for (let i = 0; i < 80; i += 1) store.setItem(state(`old${i}`), '{}');
		for (let i = 0; i < 10; i += 1) store.setItem(draft(`old${i}`), '{"prompt":"p"}');
		store.setItem('theme', 'dark');
		expect(cleanUpPerChatOnce(store)).toBe(40);
		expect([...store.data.keys()].filter((k) => k.startsWith('chat-input-'))).toHaveLength(10);
		expect([...store.data.keys()].filter((k) => k.startsWith('chat-session-state-'))).toHaveLength(40);
		expect(store.getItem('theme')).toBe('dark');
		expect(cleanUpPerChatOnce(store)).toBe(0);
	});
});

describe('debounced store', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('writes after a pause in typing, once, and not again for the same value', () => {
		const write = vi.fn();
		const store = createDebouncedStore({ delayMs: 400, write, remove: vi.fn() });
		store.set('k', '1');
		vi.advanceTimersByTime(300);
		store.set('k', '12');
		vi.advanceTimersByTime(300);
		expect(write).not.toHaveBeenCalled();
		vi.advanceTimersByTime(100);
		expect(write).toHaveBeenCalledWith('k', '12');
		expect(write).toHaveBeenCalledTimes(1);
		store.set('k', '12');
		vi.advanceTimersByTime(1000);
		expect(write).toHaveBeenCalledTimes(1);
	});

	it('loses nothing on flush (page hidden, chat switched) and removes at once', () => {
		const write = vi.fn();
		const remove = vi.fn();
		const store = createDebouncedStore({ delayMs: 400, write, remove });
		store.set('a', 'draft a');
		store.set('b', 'draft b');
		store.flush();
		expect(write.mock.calls).toEqual([
			['a', 'draft a'],
			['b', 'draft b']
		]);
		store.set('a', 'more');
		store.remove('a');
		vi.advanceTimersByTime(1000);
		expect(write).toHaveBeenCalledTimes(2);
		expect(remove).toHaveBeenCalledWith('a');
		expect(remove).toHaveBeenCalledTimes(1);
		store.remove('a');
		expect(remove).toHaveBeenCalledTimes(1);
		store.set('a', 'again');
		store.flush();
		expect(write).toHaveBeenLastCalledWith('a', 'again');
	});
});
