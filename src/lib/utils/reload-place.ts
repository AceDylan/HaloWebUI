/**
 * Where somebody was reading in a chat, across an automatic reload: the message at the top of the
 * screen and how far it was scrolled. A chat opens at its end; after such a reload it goes back to
 * that message, when it is on the page. Kept in sessionStorage, used once, for a minute.
 */
const KEY = 'halo.reload.place';
const TTL_MS = 60_000;
const NEAR_END_PX = 80;
const MESSAGE = '[id^="message-"]:not([id*="edit"]):not([id*="input"]):not([id*="stats"])';

type Place = { path: string; id: string; offset: number; at: number };

const box = () => document.getElementById('messages-container');

export const saveReadingPlace = (store: Storage = sessionStorage, now = Date.now()) => {
	const container = box();
	if (!container) return;
	const { scrollHeight, scrollTop, clientHeight } = container;
	if (scrollHeight - scrollTop - clientHeight < NEAR_END_PX) return;
	const top = container.getBoundingClientRect().top;
	for (const el of container.querySelectorAll(MESSAGE)) {
		const rect = el.getBoundingClientRect();
		if (rect.bottom <= top + 1) continue;
		const place: Place = { path: location.pathname, id: el.id, offset: rect.top - top, at: now };
		try {
			store.setItem(KEY, JSON.stringify(place));
		} catch {
			// the chat opens at its end, as always
		}
		return;
	}
};

/** Scrolls back to the saved place; false when there is none for this address. */
export const restoreReadingPlace = (store: Storage = sessionStorage, now = Date.now()): boolean => {
	let place: Place | null = null;
	try {
		place = JSON.parse(store.getItem(KEY) || 'null');
		store.removeItem(KEY);
	} catch {
		return false;
	}
	if (!place || place.path !== location.pathname || !(now - place.at < TTL_MS)) return false;
	const container = box();
	const target = document.getElementById(place.id);
	if (!container || !target || !container.contains(target)) return false;
	const { offset } = place;
	const align = () => {
		container.scrollTop +=
			target.getBoundingClientRect().top - container.getBoundingClientRect().top - offset;
	};
	align();
	// messages above take their real height once they are drawn
	requestAnimationFrame(() => {
		align();
		requestAnimationFrame(align);
	});
	return true;
};
