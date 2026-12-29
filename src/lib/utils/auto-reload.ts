/**
 * Reloads an open page into the build that is serving, by itself, once that disturbs nobody.
 * (app-update.ts wires it to this app; the Hub, the notes, the gateway and the monitor carry
 * their own copy of the same rules.)
 *
 * - quiet: the page is hidden, or nobody touched it for `IDLE_MS`, or somebody just came back to
 *   it and has not touched it yet;
 * - not busy: no text half written, dialog open, upload, recording, reply being written;
 * - right before reloading the server is asked again: it must answer, with another build;
 * - one automatic reload per build and tab, remembered in sessionStorage. A page that comes back
 *   old all the same (a stale cache) then only offers 「刷新」; it can never loop.
 */

export const IDLE_MS = 30_000;
/** Long enough for a draft typed just before leaving to be stored. */
export const HIDDEN_IDLE_MS = 5_000;
export const RETURN_MS = 15_000;
/** Waiting this long for a quiet moment, the page says there is a new version. */
export const NOTICE_MS = 60_000;
const TICK_MS = 5_000;
const CHECK_GAP_MS = 15_000;
const TRIED_MAX = 10;

export type Moment = { now: number; hidden: boolean; lastInput: number; shownAt: number };

/** Whether a reload now would go unnoticed. */
export const isQuiet = ({ now, hidden, lastInput, shownAt }: Moment): boolean => {
	if (hidden) return now - lastInput >= HIDDEN_IDLE_MS;
	if (now - Math.max(lastInput, shownAt) >= IDLE_MS) return true;
	return lastInput < shownAt && now - shownAt < RETURN_MS;
};

export type PageActivity = {
	moment: () => Moment;
	/** A field somebody typed into still holds the text. `kept`: fields whose text survives a reload. */
	hasUnsavedText: (kept?: (el: Element) => boolean) => boolean;
	dispose: () => void;
};

const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove', 'input'] as const;

export const createPageActivity = (
	win: Window = window,
	now: () => number = () => Date.now()
): PageActivity => {
	const doc = win.document;
	let lastInput = 0;
	let shownAt = now();
	const edited = new Set<Element>();

	const onInput = (event: Event) => {
		if (!event.isTrusted) return;
		lastInput = now();
		if (event.type !== 'input') return;
		const target = event.target as (HTMLInputElement & Element) | null;
		if (!target?.matches) return;
		if (target.matches('input:is([type="checkbox"], [type="radio"], [type="range"], [type="file"])')) return;
		edited.add(target.closest('[contenteditable="true"]') ?? target);
	};
	const onVisibility = () => {
		if (!doc.hidden) shownAt = now();
	};
	const options = { capture: true, passive: true } as const;
	INPUTS.forEach((type) => win.addEventListener(type, onInput, options));
	doc.addEventListener('visibilitychange', onVisibility);

	return {
		moment: () => ({ now: now(), hidden: doc.hidden, lastInput, shownAt }),
		hasUnsavedText(kept = () => false) {
			for (const el of [...edited]) {
				const value = (el as HTMLInputElement).value;
				const text = typeof value === 'string' ? value : (el.textContent ?? '');
				if (!el.isConnected || !text.trim()) edited.delete(el);
				else if (!kept(el)) return true;
			}
			return false;
		},
		dispose() {
			INPUTS.forEach((type) => win.removeEventListener(type, onInput, options));
			doc.removeEventListener('visibilitychange', onVisibility);
		}
	};
};

export type AutoReloadOptions = {
	/** The build this page runs. */
	running: string;
	/** The build serving now; null when the server does not answer. */
	serving: () => Promise<string | null>;
	moment: () => Moment;
	busy: () => boolean;
	reload: () => void;
	/** No quiet moment for a while (`false`), or the one automatic reload is spent (`true`). */
	onWaiting: (spent: boolean) => void;
	/** The new build is gone again (rolled back). */
	onGone?: () => void;
	storage: Pick<Storage, 'getItem' | 'setItem'> | null;
	storageKey: string;
};

export type AutoReload = {
	/** Asks which build is serving (`now`: even if it just asked); reloads as soon as the page is quiet. */
	check: (now?: boolean) => Promise<void>;
	/** Nobody is in the middle of something here (the Hub asks before it reloads us with it). */
	idle: () => boolean;
	/** A part of this page's build is gone: do not wait for a pause. False when it is the newest build. */
	lost: () => Promise<boolean>;
	dispose: () => void;
};

export const createAutoReload = (options: AutoReloadOptions): AutoReload => {
	const { running, serving, moment, busy, reload, onWaiting, onGone, storage, storageKey } = options;
	let pending = '';
	let pendingSince = 0;
	let timer: ReturnType<typeof setInterval> | null = null;
	let lastCheck = -Infinity;
	let working = false;
	let told: boolean | null = null;
	let left = false;

	const tried = (): string[] => {
		try {
			const list = JSON.parse(storage?.getItem(storageKey) || '[]');
			return Array.isArray(list) ? list.filter((one) => typeof one === 'string') : [];
		} catch {
			return [];
		}
	};
	/** False when it cannot be remembered: then nothing would stop a loop, so no reload. */
	const remember = (build: string): boolean => {
		if (!storage) return false;
		try {
			storage.setItem(storageKey, JSON.stringify([...tried(), build].slice(-TRIED_MAX)));
			return tried().includes(build);
		} catch {
			return false;
		}
	};
	const tell = (spent: boolean) => {
		if (told === spent) return;
		told = spent;
		onWaiting(spent);
	};
	const stop = () => {
		if (timer) clearInterval(timer);
		timer = null;
	};
	const settle = (build: string | null) => {
		if (build === null) return;
		if (build === running) {
			if (pending) onGone?.();
			pending = '';
			told = null;
			stop();
			return;
		}
		if (build !== pending) {
			pending = build;
			pendingSince = moment().now;
			told = null;
		}
		timer ??= setInterval(() => void attempt(), TICK_MS);
	};
	const attempt = async (urgent = false) => {
		if (!pending || working || left) return;
		if (tried().includes(pending)) {
			stop();
			tell(true);
			return;
		}
		const free = () => !busy() && (urgent || isQuiet(moment()));
		if (!free()) {
			const at = moment();
			if (urgent || (!at.hidden && at.now - pendingSince >= NOTICE_MS)) tell(false);
			return;
		}
		working = true;
		try {
			// The server may be down again, or the deploy rolled back, since it was last asked.
			const build = await serving();
			settle(build);
			if (build === null || !pending || tried().includes(pending) || !free()) return;
			if (!remember(pending)) {
				stop();
				tell(true);
				return;
			}
			left = true;
			stop();
			reload();
		} finally {
			working = false;
		}
	};

	return {
		async check(force = false) {
			const { now } = moment();
			if (left || (!force && now - lastCheck < CHECK_GAP_MS)) return attempt();
			lastCheck = now;
			const build = await serving();
			if (build === null) lastCheck = -Infinity;
			settle(build);
			await attempt();
		},
		idle: () => !busy() && isQuiet(moment()),
		async lost() {
			settle(await serving());
			if (!pending) return false;
			await attempt(true);
			return true;
		},
		dispose() {
			left = true;
			stop();
		}
	};
};
