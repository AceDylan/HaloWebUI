// The 「⌘ ↵ / Ctrl ↵」 hint beside a workbench's submit button. It is for people with a keyboard,
// so it follows the input method, not the screen width: a fold's inner screen is as wide as a
// small tablet and is still touch (AGENTS.md). Macs (and iPads with a keyboard) read ⌘.

/** A mouse or trackpad that can hover: a keyboard is almost always there too. */
export const KEYBOARD_POINTER_QUERY = '(hover: hover) and (pointer: fine)';

type NavigatorLike = { platform?: string; userAgent?: string } | null | undefined;

export const isMacPlatform = (nav: NavigatorLike): boolean =>
	/Mac|iPhone|iPad/.test(nav?.platform || nav?.userAgent || '');

export const submitShortcutLabel = (mac: boolean): string => `${mac ? '⌘' : 'Ctrl'} ↵`;
