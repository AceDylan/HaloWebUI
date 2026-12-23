// Where this browser keeps what belongs to one chat's composer: the unsent draft
// (`chat-input-<id>::<user>`), its toggles (`chat-session-state-<id>::<user>`) and the models
// picked in this tab. Entries of older versions carry no user; they are read once and moved.
// What the toggles mean is chat-composer-state.ts; the storage itself is lib/utils/storage.ts.
import { createDebouncedStore, readStored, removeStored, writeStored } from '$lib/utils/storage';

type ChatId = string | null | undefined;
type StoredRecord = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const safeParseStoredJson = <T>(rawValue: string | null | undefined, fallback: T): T => {
	if (!rawValue) {
		return fallback;
	}

	try {
		return JSON.parse(rawValue) as T;
	} catch {
		return fallback;
	}
};

const decodeTokenUserId = (token: string | null | undefined): string | null => {
	if (!token || typeof atob !== 'function') {
		return null;
	}

	try {
		const [, payload = ''] = token.split('.');
		if (!payload) {
			return null;
		}

		const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
		const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
		const decoded = JSON.parse(atob(padded));
		const value = typeof decoded?.id === 'string' ? decoded.id.trim() : '';
		return value || null;
	} catch {
		return null;
	}
};

const SELECTED_MODELS_KEY = 'selectedModels';
const sessionStateKey = (id: ChatId) => `chat-session-state-${id && id !== '' ? id : 'new'}`;
const inputKey = (id: ChatId) => `chat-input-${id ?? ''}`;

export const createComposerStorage = (page: {
	userId: () => unknown;
	/** The chat an omitted id stands for. */
	chatId: () => ChatId;
}) => {
	// Writes never throw (they run inside `$:` statements), skip what is already stored, and the
	// draft waits for a pause in typing; it is flushed before it is read and whenever the page is
	// hidden or Chat goes.
	const inputs = createDebouncedStore({ delayMs: 400 });
	const sessions = createDebouncedStore({ delayMs: 0 });

	const userScope = (): string => {
		const id = page.userId();
		const directUserId = typeof id === 'string' ? id.trim() : '';
		if (directUserId) {
			return directUserId;
		}
		const token = typeof localStorage !== 'undefined' ? localStorage.token : null;
		return decodeTokenUserId(token) ?? 'anonymous';
	};
	// Always "<name>::<user>", so it never equals the name alone.
	const scoped = (key: string) => `${key}::${userScope()}`;

	/** `adopt` moves an entry of an older version to its user; nothing to do for any other. */
	const read = (key: string, store: Storage) => {
		const own = readStored(scoped(key), store);
		const value = own ?? readStored(key, store);
		const adopt = () => {
			if (own !== null || value === null) return;
			writeStored(scoped(key), value, store);
			removeStored(key, store);
		};
		return { value, adopt };
	};
	const readRecord = (key: string) => {
		const { value, adopt } = read(key, localStorage);
		const parsed = safeParseStoredJson<StoredRecord | null>(value, null);
		if (parsed) adopt();
		return parsed;
	};

	const readInput = (id: ChatId = page.chatId()) => {
		inputs.flush();
		return readRecord(inputKey(id));
	};
	const removeInput = (id: ChatId = page.chatId()) => {
		inputs.remove(scoped(inputKey(id)));
		inputs.remove(inputKey(id));
	};

	return {
		flush: () => {
			inputs.flush();
			sessions.flush();
		},

		readInput,
		writeInput: (input: StoredRecord, id: ChatId = page.chatId()) => {
			inputs.set(scoped(inputKey(id)), JSON.stringify(input));
			inputs.remove(inputKey(id));
		},
		removeInput,

		/** The toggles; versions before they had an entry of their own kept them with the draft. */
		readSession: (id: ChatId = page.chatId()) => readRecord(sessionStateKey(id)) ?? readInput(id),
		writeSession: (state: StoredRecord, id: ChatId = page.chatId()) => {
			sessions.set(scoped(sessionStateKey(id)), JSON.stringify(state));
			sessions.flush();
			sessions.remove(sessionStateKey(id));
		},
		removeSession: (id: ChatId = page.chatId()) => {
			sessions.remove(scoped(sessionStateKey(id)));
			sessions.remove(sessionStateKey(id));
		},
		/** A new chat got its server ID: its toggles go with it. */
		moveSession: (fromId: ChatId = page.chatId(), toId: ChatId = page.chatId()) => {
			const fromKey = scoped(sessionStateKey(fromId));
			const toKey = scoped(sessionStateKey(toId));
			if (fromKey === toKey) {
				return;
			}

			sessions.flush();
			const state = readStored(fromKey);
			if (!state) {
				return;
			}

			writeStored(toKey, state);
			removeStored(fromKey);
			sessions.forget(fromKey);
			sessions.forget(toKey);
		},

		readSelectedModels: () => read(SELECTED_MODELS_KEY, sessionStorage),
		writeSelectedModels: (models: string[]) => {
			sessionStorage.setItem(scoped(SELECTED_MODELS_KEY), JSON.stringify(models));
			sessionStorage.removeItem(SELECTED_MODELS_KEY);
		},
		removeSelectedModels: () => {
			sessionStorage.removeItem(scoped(SELECTED_MODELS_KEY));
			sessionStorage.removeItem(SELECTED_MODELS_KEY);
		}
	};
};
