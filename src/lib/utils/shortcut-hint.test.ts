import { describe, expect, it } from 'vitest';
import { KEYBOARD_POINTER_QUERY, isMacPlatform, submitShortcutLabel } from './shortcut-hint';

describe('submit shortcut hint', () => {
	it('reads ⌘ on a Mac and Ctrl elsewhere', () => {
		expect(submitShortcutLabel(isMacPlatform({ platform: 'MacIntel' }))).toBe('⌘ ↵');
		expect(submitShortcutLabel(isMacPlatform({ platform: 'Win32' }))).toBe('Ctrl ↵');
		expect(submitShortcutLabel(isMacPlatform({ platform: '', userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0)' }))).toBe('⌘ ↵');
		expect(submitShortcutLabel(isMacPlatform(null))).toBe('Ctrl ↵');
	});

	it('is shown by input method, not by width', () => {
		expect(KEYBOARD_POINTER_QUERY).toContain('pointer: fine');
		expect(KEYBOARD_POINTER_QUERY).toContain('hover: hover');
		expect(KEYBOARD_POINTER_QUERY).not.toMatch(/width/);
	});
});
