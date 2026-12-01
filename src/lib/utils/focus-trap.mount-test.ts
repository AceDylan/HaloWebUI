// Tab stays inside an open dialog: past the last control back to the first and the other way.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
const { focusableIn, trapTab } = await import('./focus-trap');

afterEach(() => {
	document.body.innerHTML = '';
});

const dialog = () => {
	const root = document.createElement('div');
	root.innerHTML = `
		<button id="a">a</button>
		<input id="hidden" type="hidden" />
		<button id="off" disabled>off</button>
		<div hidden><button id="gone">gone</button></div>
		<a id="b" href="#">b</a>
		<textarea id="c"></textarea>`;
	document.body.appendChild(root);
	return root;
};
const key = (shiftKey = false) => ({ key: 'Tab', shiftKey, preventDefault: vi.fn() });

describe('focus trap', () => {
	it('lists only the controls a person can reach', () => {
		expect(focusableIn(dialog()).map((el) => el.id)).toEqual(['a', 'b', 'c']);
	});

	it('wraps Tab from the last control to the first, and Shift+Tab the other way', () => {
		const root = dialog();
		const [a, , c] = focusableIn(root);
		const focusA = vi.spyOn(a, 'focus');
		const focusC = vi.spyOn(c, 'focus');
		const forward = key();
		expect(trapTab(forward, root, c)).toBe(true);
		expect(forward.preventDefault).toHaveBeenCalled();
		expect(focusA).toHaveBeenCalled();
		const back = key(true);
		expect(trapTab(back, root, a)).toBe(true);
		expect(focusC).toHaveBeenCalled();
	});

	it('leaves Tab alone in the middle, and brings focus back from outside', () => {
		const root = dialog();
		const [a, b] = focusableIn(root);
		const middle = key();
		expect(trapTab(middle, root, b)).toBe(false);
		expect(middle.preventDefault).not.toHaveBeenCalled();
		const outside = document.createElement('button');
		document.body.appendChild(outside);
		const focusA = vi.spyOn(a, 'focus');
		expect(trapTab(key(), root, outside)).toBe(true);
		expect(focusA).toHaveBeenCalled();
		expect(trapTab({ key: 'Enter', shiftKey: false, preventDefault: vi.fn() }, root, a)).toBe(false);
	});
});
