/**
 * localStorage that never throws, and that does not fill up with one entry per chat ever opened.
 *
 * The chat page keeps a little state per chat in this browser (`chat-session-state-<id>::<user>`
 * for the composer's toggles, `chat-input-<id>::<user>` for an unsent draft). Nothing ever
 * removed them, and the writes ran inside `$:` statements without a try: a full storage threw
 * there, which stops every update on the page (client-error-watch.ts). Here:
 * - reads and writes catch; a write that finds the storage full drops the oldest per-chat
 *   entries and tries once more;
 * - per-chat entries are kept for the most recent PER_CHAT_KEEP chats (an index of their keys,
 *   most recent last); the new chat's own entries are never dropped;
 * - a one-time clean-up trims what piled up before (the composer's toggles are also saved on
 *   the server, so those go first; drafts are kept).
 * Only the chat page uses this so far; the app's other storage reads and writes are as before.
 */

export type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

export const PER_CHAT_KEEP = 50;
/** How many stay when the storage is full. */
export const PER_CHAT_KEEP_WHEN_FULL = 10;
export const PER_CHAT_INDEX_KEY = 'halo.per-chat-keys';

const PER_CHAT_KEY = /^chat-(?:session-state|input)-/;
const SESSION_STATE_KEY = /^chat-session-state-/;
/** The new chat's own entries (`chat-session-state-new`, `chat-input-`): never dropped. */
const NEW_CHAT_KEY = /^chat-(?:session-state-new|input-)(?:::|$)/;

export const isPerChatKey = (key: string) => PER_CHAT_KEY.test(key) && !NEW_CHAT_KEY.test(key);

export const isQuotaError = (error: unknown) => {
	const e = error as { name?: string; code?: number } | null;
	return (
		!!e &&
		(e.name === 'QuotaExceededError' ||
			e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
			e.code === 22 ||
			e.code === 1014)
	);
};

const defaultStore = (): KeyValueStore | null => {
	try {
		return typeof localStorage === 'undefined' ? null : localStorage;
	} catch {
		return null; // storage blocked (some private modes, sandboxed frames)
	}
};

const readIndex = (store: KeyValueStore): string[] | null => {
	try {
		const raw = store.getItem(PER_CHAT_INDEX_KEY);
		if (raw === null) return null;
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : [];
	} catch {
		return [];
	}
};
const writeIndex = (store: KeyValueStore, keys: string[]) => {
	try {
		store.setItem(PER_CHAT_INDEX_KEY, JSON.stringify(keys));
	} catch {
		// full even after the trim: the index catches up on the next write
	}
};

/** Drops the oldest per-chat entries beyond `keep` (and any `except` stays). */
export const prunePerChat = (store: KeyValueStore, keep = PER_CHAT_KEEP, except?: string) => {
	const keys = readIndex(store) ?? [];
	const over = keys.length - keep;
	const drop = over > 0 ? keys.filter((key) => key !== except).slice(0, over) : [];
	for (const key of drop) {
		try {
			store.removeItem(key);
		} catch {
			/* ignore */
		}
	}
	if (drop.length) writeIndex(store, keys.filter((key) => !drop.includes(key)));
	return drop.length;
};

const touch = (store: KeyValueStore, key: string) => {
	const keys = readIndex(store) ?? [];
	if (keys[keys.length - 1] === key) return; // typing in the same chat: no extra write
	writeIndex(store, [...keys.filter((existing) => existing !== key), key]);
	prunePerChat(store, PER_CHAT_KEEP, key);
};
const untrack = (store: KeyValueStore, key: string) => {
	const keys = readIndex(store);
	if (keys?.includes(key)) writeIndex(store, keys.filter((existing) => existing !== key));
};

export const readStored = (key: string, store: KeyValueStore | null = defaultStore()) => {
	try {
		return store?.getItem(key) ?? null;
	} catch {
		return null;
	}
};

/** Writes; false when it could not (blocked, or still full after trimming per-chat entries). */
export const writeStored = (
	key: string,
	value: string,
	store: KeyValueStore | null = defaultStore()
): boolean => {
	if (!store) return false;
	try {
		store.setItem(key, value);
	} catch (error) {
		if (!isQuotaError(error)) return false;
		prunePerChat(store, PER_CHAT_KEEP_WHEN_FULL, key);
		try {
			store.setItem(key, value);
		} catch {
			return false;
		}
	}
	if (isPerChatKey(key)) touch(store, key);
	return true;
};

export const removeStored = (key: string, store: KeyValueStore | null = defaultStore()) => {
	if (!store) return;
	try {
		store.removeItem(key);
	} catch {
		return;
	}
	if (isPerChatKey(key)) untrack(store, key);
};

/**
 * Once per browser: index the per-chat entries left from before, and trim them to PER_CHAT_KEEP.
 * Their age is unknown (no timestamps), so the composer toggles (saved on the server too) go
 * first and drafts last.
 */
export const cleanUpPerChatOnce = (store: KeyValueStore | null = defaultStore()) => {
	if (!store || readIndex(store) !== null) return 0;
	const sessionStates: string[] = [];
	const drafts: string[] = [];
	try {
		for (let i = 0; i < store.length; i += 1) {
			const key = store.key(i);
			if (!key || !isPerChatKey(key)) continue;
			(SESSION_STATE_KEY.test(key) ? sessionStates : drafts).push(key);
		}
	} catch {
		return 0;
	}
	writeIndex(store, [...sessionStates, ...drafts]);
	return prunePerChat(store, PER_CHAT_KEEP);
};

/**
 * A write that waits `delayMs` for the next one (typing), skips a value already written, and
 * can be flushed (page hidden or closing, chat switched) so nothing typed is lost.
 */
export const createDebouncedStore = ({
	delayMs = 400,
	write = (key: string, value: string) => writeStored(key, value),
	remove = (key: string) => removeStored(key),
	timers = {
		setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms) as unknown,
		clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
	}
}: {
	delayMs?: number;
	write?: (key: string, value: string) => unknown;
	remove?: (key: string) => unknown;
	timers?: { setTimeout: (cb: () => void, ms: number) => unknown; clearTimeout: (handle: unknown) => void };
} = {}) => {
	const pending = new Map<string, string>();
	const written = new Map<string, string | null>();
	let timer: unknown = null;

	const flush = () => {
		if (timer !== null) timers.clearTimeout(timer);
		timer = null;
		for (const [key, value] of pending) {
			if (written.get(key) !== value) {
				write(key, value);
				written.set(key, value);
			}
		}
		pending.clear();
	};

	return {
		set(key: string, value: string) {
			if (!pending.has(key) && written.get(key) === value) return;
			pending.set(key, value);
			if (timer !== null) timers.clearTimeout(timer);
			timer = timers.setTimeout(flush, delayMs);
		},
		/** Removes at once (and drops a pending write of the same key); once is enough. */
		remove(key: string) {
			pending.delete(key);
			if (written.get(key) === null) return;
			remove(key);
			written.set(key, null);
		},
		flush,
		/** Forget what was written (another tab or page may have changed it). */
		forget(key?: string) {
			if (key === undefined) written.clear();
			else written.delete(key);
		}
	};
};
