/** Work a page reload would cut off (an upload, a recording, a call): app-update.ts waits for it. */
const held = new Set<symbol>();

/** Holds automatic reloads back until the returned function is called. */
export const holdReload = (): (() => void) => {
	const key = Symbol('reload hold');
	held.add(key);
	return () => {
		held.delete(key);
	};
};

export const reloadHeld = (): boolean => held.size > 0;

/** A hold that follows a condition: `set(true)` holds, `set(false)` lets go. */
export const createReloadHold = () => {
	let release: (() => void) | null = null;
	return {
		set(on: boolean) {
			if (on) release ??= holdReload();
			else {
				release?.();
				release = null;
			}
		}
	};
};

/** Holds reloads back while `work` runs. */
export const whileHeld = async <T>(work: () => Promise<T>): Promise<T> => {
	const release = holdReload();
	try {
		return await work();
	} finally {
		release();
	}
};
