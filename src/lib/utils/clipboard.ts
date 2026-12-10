import { buildFormattedCopyHtml } from './formatted-copy';

/** Report what the browser actually wrote. In particular, legacy execCommand
 * can return false without throwing. Never log the payload or leave it in the DOM. */
export async function copyToClipboard(text: string, formatted = false): Promise<boolean> {
	if (typeof navigator === 'undefined') return false;
	const clipboard = navigator.clipboard;
	if (formatted && clipboard?.write && typeof ClipboardItem !== 'undefined') {
		try {
			const item = new ClipboardItem({
				'text/html': new Blob([buildFormattedCopyHtml(text)], { type: 'text/html' }),
				'text/plain': new Blob([text], { type: 'text/plain' })
			});
			await clipboard.write([item]);
			return true;
		} catch {
			// Some browsers only accept text/plain. Its write must succeed in its own right.
		}
	}
	if (typeof clipboard?.writeText === 'function') {
		try {
			await clipboard.writeText(text);
			return true;
		} catch {
			return false;
		}
	}

	if (typeof document === 'undefined') return false;
	const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	const field = document.createElement('textarea');
	field.value = text;
	field.style.cssText = 'position: fixed; top: 0; left: -9999px';
	try {
		document.body.appendChild(field);
		field.focus();
		field.select();
		return document.execCommand('copy') === true;
	} catch {
		return false;
	} finally {
		field.remove();
		previous?.focus({ preventScroll: true });
	}
}
