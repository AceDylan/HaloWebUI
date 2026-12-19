/**
 * Accent colour and high contrast (Settings → Interface → 外观).
 *
 * - The accent is `settings.accentColor`; anything but the default puts `data-halo-accent` on
 *   <html>, and halo.css swaps the primary scale (blue utilities follow it).
 * - High contrast is `settings.highContrastMode`, or the system asking for more contrast; it puts
 *   `halo-hc` on <html>, and halo.css moves the text grays and hairlines further from the page.
 *
 * Both are remembered in localStorage so app.html's boot script can apply them before the first
 * paint (the splash, the sign-in and error pages come before the settings); keep the keys and
 * values in step with that script.
 */

export const ACCENT_IDS = ['ion', 'cyan', 'violet', 'teal', 'rose'] as const;
export type AccentId = (typeof ACCENT_IDS)[number];
export const DEFAULT_ACCENT: AccentId = 'ion';

/** Swatch colours for the picker: the 500 step of each scale in halo.css. */
export const ACCENT_SWATCHES: Record<AccentId, string> = {
	ion: 'oklch(0.6 0.215 266)',
	cyan: 'oklch(0.6 0.109 222)',
	violet: 'oklch(0.6 0.215 300)',
	teal: 'oklch(0.6 0.108 178)',
	rose: 'oklch(0.6 0.215 355)'
};

export const ACCENT_KEY = 'halo.accent';
export const CONTRAST_KEY = 'halo.contrast';
const CONTRAST_QUERY = '(prefers-contrast: more)';

export const normalizeAccent = (value: unknown): AccentId =>
	typeof value === 'string' && (ACCENT_IDS as readonly string[]).includes(value)
		? (value as AccentId)
		: DEFAULT_ACCENT;

const readStorage = (key: string): string | null => {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
};

const writeStorage = (key: string, value: string) => {
	try {
		if (localStorage.getItem(key) !== value) localStorage.setItem(key, value);
	} catch {
		/* private mode: the boot screens keep the default */
	}
};

/** What app.html's boot script applied. */
export const rememberedAccent = (): AccentId => normalizeAccent(readStorage(ACCENT_KEY));
export const rememberedContrast = (): boolean => readStorage(CONTRAST_KEY) === '1';

export const systemPrefersContrast = (): boolean => {
	try {
		return typeof window !== 'undefined' && !!window.matchMedia?.(CONTRAST_QUERY).matches;
	} catch {
		return false;
	}
};

export const applyAccent = (accent: AccentId, remember = true) => {
	if (typeof document === 'undefined') return;
	const root = document.documentElement;
	if (accent === DEFAULT_ACCENT) root.removeAttribute('data-halo-accent');
	else root.setAttribute('data-halo-accent', accent);
	if (remember) writeStorage(ACCENT_KEY, accent);
};

/** `on` is the user's switch; the system preference turns it on as well. */
export const applyContrast = (on: boolean, remember = true) => {
	if (typeof document === 'undefined') return;
	document.documentElement.classList.toggle('halo-hc', on || systemPrefersContrast());
	if (remember) writeStorage(CONTRAST_KEY, on ? '1' : '0');
};

/** Follows the system's contrast setting while the page is open; returns the unsubscribe. */
export const watchSystemContrast = (getUserSetting: () => boolean): (() => void) => {
	if (typeof window === 'undefined' || !window.matchMedia) return () => {};
	const media = window.matchMedia(CONTRAST_QUERY);
	const onChange = () => applyContrast(getUserSetting(), false);
	media.addEventListener?.('change', onChange);
	return () => media.removeEventListener?.('change', onChange);
};
