/**
 * Keeping the keyboard inside an open dialog (Modal, ConfirmDialog, Drawer): Tab past the last
 * control comes back to the first, Shift+Tab before the first goes to the last, and focus that
 * has wandered outside is brought back in. Opening focuses the dialog; closing gives focus back
 * to where it was (rememberFocus).
 */
export const FOCUSABLE =
	'a[href], area[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, summary, [tabindex]:not([tabindex="-1"]), [contenteditable="true"], [contenteditable=""]';

const shown = (el: HTMLElement) => {
	if (el.hidden || el.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
	// A document without layout (the DOM the tests use) has no client rects at all: there, hidden
	// attributes are all there is to go by. In a browser an element without rects is not shown.
	const body = el.ownerDocument?.body;
	const laidOut = typeof body?.getClientRects === 'function' && body.getClientRects().length > 0;
	return !laidOut || el.getClientRects().length > 0;
};

export const focusableIn = (root: HTMLElement): HTMLElement[] =>
	Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(shown);

/** Handles Tab inside `root`; true when it moved the focus itself (the default was prevented). */
export const trapTab = (
	event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'preventDefault'>,
	root: HTMLElement,
	active: Element | null = root.ownerDocument?.activeElement ?? null
): boolean => {
	if (event.key !== 'Tab') return false;
	const items = focusableIn(root);
	if (items.length === 0) {
		event.preventDefault();
		root.focus({ preventScroll: true });
		return true;
	}
	const first = items[0];
	const last = items[items.length - 1];
	const inside = !!active && root.contains(active);
	if (event.shiftKey && (!inside || active === first || active === root)) {
		event.preventDefault();
		last.focus();
		return true;
	}
	if (!event.shiftKey && (!inside || active === last)) {
		event.preventDefault();
		first.focus();
		return true;
	}
	return false;
};

/** Remembers what had the focus; the returned function puts it back (if that is still there and
 *  focus was inside the dialog or nowhere in particular). */
export const rememberFocus = (doc: Document = document) => {
	const before = doc.activeElement instanceof HTMLElement && doc.activeElement !== doc.body ? doc.activeElement : null;
	return (dialog?: HTMLElement | null) => {
		const now = doc.activeElement;
		const focusWasInside = !!dialog && !!now && dialog.contains(now);
		if (before?.isConnected && (focusWasInside || !now || now === doc.body)) {
			before.focus({ preventScroll: true });
		}
	};
};
