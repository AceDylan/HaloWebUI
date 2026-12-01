import { describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');
const { installKeyboardNavFlag } = await import('./keyboard-nav');

const fire = (type: string, extra: Record<string, unknown> = {}) =>
	document.dispatchEvent(Object.assign(new (window as unknown as { Event: typeof Event }).Event(type), extra));

describe('keyboard navigation flag', () => {
	it('is set by Tab, cleared by a pointer press, and removed with its listeners', () => {
		const stop = installKeyboardNavFlag(document);
		const html = document.documentElement;
		fire('keydown', { key: 'a' });
		expect(html.hasAttribute('data-keyboard-nav')).toBe(false);
		fire('keydown', { key: 'Tab' });
		expect(html.hasAttribute('data-keyboard-nav')).toBe(true);
		fire('pointerdown');
		expect(html.hasAttribute('data-keyboard-nav')).toBe(false);
		stop();
		fire('keydown', { key: 'Tab' });
		expect(html.hasAttribute('data-keyboard-nav')).toBe(false);
	});
});
