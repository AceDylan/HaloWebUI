/**
 * Marks <html data-keyboard-nav> while the page is being used with the keyboard (since the last
 * Tab), and clears it on the next pointer press. halo.css uses it to show where the focus is on
 * fields that turned their outline off (`outline-none`) and have no focus style of their own,
 * without adding a ring for mouse and touch users (text fields match :focus-visible on any focus).
 */
export const installKeyboardNavFlag = (doc: Document = document): (() => void) => {
	const root = doc.documentElement;
	const onKey = (event: KeyboardEvent) => {
		if (event.key === 'Tab') root.setAttribute('data-keyboard-nav', '');
	};
	const onPointer = () => root.removeAttribute('data-keyboard-nav');
	doc.addEventListener('keydown', onKey, true);
	doc.addEventListener('pointerdown', onPointer, true);
	return () => {
		doc.removeEventListener('keydown', onKey, true);
		doc.removeEventListener('pointerdown', onPointer, true);
		root.removeAttribute('data-keyboard-nav');
	};
};
