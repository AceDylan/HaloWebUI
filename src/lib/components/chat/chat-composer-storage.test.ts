import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createComposerStorage } from './chat-composer-storage';

class MemoryStorage {
	map = new Map<string, string>();
	token?: string;
	get length() {
		return this.map.size;
	}
	key = (i: number) => [...this.map.keys()][i] ?? null;
	getItem = (key: string) => this.map.get(key) ?? null;
	setItem = (key: string, value: string) => void this.map.set(key, value);
	removeItem = (key: string) => void this.map.delete(key);
}

let local: MemoryStorage;
let session: MemoryStorage;
let page: { userId: unknown; chatId: string };
const storage = () =>
	createComposerStorage({ userId: () => page.userId, chatId: () => page.chatId });

beforeEach(() => {
	vi.useFakeTimers();
	local = new MemoryStorage();
	session = new MemoryStorage();
	page = { userId: 'me', chatId: 'open' };
	vi.stubGlobal('localStorage', local);
	vi.stubGlobal('sessionStorage', session);
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('composer storage', () => {
	it('writes a draft after a pause in typing, and always before reading it back', () => {
		const store = storage();
		store.writeInput({ prompt: 'a' });
		store.writeInput({ prompt: 'ab' });
		expect(local.getItem('chat-input-open::me')).toBeNull();
		expect(store.readInput()).toEqual({ prompt: 'ab' });
		store.writeInput({ prompt: 'abc' });
		vi.advanceTimersByTime(400);
		expect(local.getItem('chat-input-open::me')).toBe('{"prompt":"abc"}');
		store.removeInput();
		expect(store.readInput()).toBeNull();
	});

	it('keeps chats and accounts apart; an entry without a user is moved to the first who reads it', () => {
		local.setItem('chat-input-open', '{"prompt":"old"}');
		const store = storage();
		expect(store.readInput('other')).toBeNull();
		expect(store.readInput()).toEqual({ prompt: 'old' });
		expect(local.getItem('chat-input-open')).toBeNull();
		page.userId = 'someone-else';
		expect(store.readInput()).toBeNull();
	});

	it('takes the account from the token until the user is loaded', () => {
		page.userId = undefined;
		local.token = `x.${btoa(JSON.stringify({ id: 'from-token' }))}.y`;
		storage().writeSession({ a: 1 });
		expect(local.getItem('chat-session-state-open::from-token')).toBe('{"a":1}');
		local.token = 'broken';
		storage().writeSession({ a: 2 });
		expect(local.getItem('chat-session-state-open::anonymous')).toBe('{"a":2}');
	});

	it('reads the toggles from the draft when they have no entry, and past a broken one', () => {
		const store = storage();
		store.writeInput({ webSearchMode: 'halo' });
		expect(store.readSession()).toEqual({ webSearchMode: 'halo' });
		local.setItem('chat-session-state-open::me', '{broken');
		expect(store.readSession()).toEqual({ webSearchMode: 'halo' });
		store.writeSession({ webSearchMode: 'off' });
		expect(store.readSession()).toEqual({ webSearchMode: 'off' });
	});

	it("moves a new chat's toggles to its ID, and can write the new chat's again", () => {
		const store = storage();
		store.writeSession({ a: 1 }, '');
		store.moveSession('', 'created');
		expect(local.getItem('chat-session-state-new::me')).toBeNull();
		expect(store.readSession('created')).toEqual({ a: 1 });
		store.writeSession({ a: 1 }, '');
		expect(local.getItem('chat-session-state-new::me')).toBe('{"a":1}');
	});

	it('keeps the picked models for this tab and adopts an older entry only when asked', () => {
		session.setItem('selectedModels', '["m"]');
		const store = storage();
		const stored = store.readSelectedModels();
		expect(stored.value).toBe('["m"]');
		expect(session.getItem('selectedModels')).toBe('["m"]');
		stored.adopt();
		expect([...session.map]).toEqual([['selectedModels::me', '["m"]']]);
		store.writeSelectedModels(['n']);
		expect(store.readSelectedModels().value).toBe('["n"]');
		store.removeSelectedModels();
		expect(session.length).toBe(0);
	});
});
