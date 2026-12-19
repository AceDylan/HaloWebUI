import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	ACCENT_IDS,
	ACCENT_KEY,
	ACCENT_SWATCHES,
	CONTRAST_KEY,
	DEFAULT_ACCENT,
	applyAccent,
	applyContrast,
	normalizeAccent,
	rememberedAccent,
	rememberedContrast
} from './appearance-accent';

const haloCss = readFileSync(new URL('../../halo.css', import.meta.url), 'utf8');
const appHtml = readFileSync(new URL('../../app.html', import.meta.url), 'utf8');

const stubDocument = () => {
	const attrs = new Map<string, string>();
	const classes = new Set<string>();
	const root = {
		setAttribute: (k: string, v: string) => attrs.set(k, v),
		removeAttribute: (k: string) => attrs.delete(k),
		getAttribute: (k: string) => attrs.get(k) ?? null,
		classList: {
			toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
			contains: (c: string) => classes.has(c)
		}
	};
	vi.stubGlobal('document', { documentElement: root });
	return root;
};

const stubStorage = () => {
	const store = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v)
	});
	return store;
};

describe('appearance accent', () => {
	beforeEach(() => {
		vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
	});
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('falls back to the default for unknown values', () => {
		expect(normalizeAccent('violet')).toBe('violet');
		expect(normalizeAccent('purple')).toBe(DEFAULT_ACCENT);
		expect(normalizeAccent(undefined)).toBe(DEFAULT_ACCENT);
	});

	it('puts the attribute on <html> only for a preset, and remembers it', () => {
		const root = stubDocument();
		const store = stubStorage();
		applyAccent('teal');
		expect(root.getAttribute('data-halo-accent')).toBe('teal');
		expect(store.get(ACCENT_KEY)).toBe('teal');
		expect(rememberedAccent()).toBe('teal');
		applyAccent('ion');
		expect(root.getAttribute('data-halo-accent')).toBeNull();
	});

	it('turns high contrast on from the switch or from the system', () => {
		const root = stubDocument();
		const store = stubStorage();
		applyContrast(true);
		expect(root.classList.contains('halo-hc')).toBe(true);
		expect(store.get(CONTRAST_KEY)).toBe('1');
		expect(rememberedContrast()).toBe(true);
		applyContrast(false);
		expect(root.classList.contains('halo-hc')).toBe(false);
		vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
		applyContrast(false, false);
		expect(root.classList.contains('halo-hc')).toBe(true);
	});

	it('has a primary scale in halo.css and a swatch for every preset', () => {
		for (const id of ACCENT_IDS) {
			expect(ACCENT_SWATCHES[id]).toMatch(/^oklch\(/);
			if (id === DEFAULT_ACCENT) continue;
			const block = haloCss.match(new RegExp(`html\\[data-halo-accent='${id}'\\] \\{([^}]*)\\}`));
			expect(block, id).not.toBeNull();
			for (const step of [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]) {
				expect(block![1]).toContain(`--color-primary-${step}:`);
			}
			// the swatch is the 500 step
			const swatch = ACCENT_SWATCHES[id].slice('oklch('.length, -1);
			expect(block![1]).toContain(`--color-primary-500: oklch(${swatch});`);
		}
	});

	it('carries every preset into the sci-fi cyan ramp and the mode pages', () => {
		const scifiCss = readFileSync(new URL('../../scifi.css', import.meta.url), 'utf8');
		const ramp = [...scifiCss.matchAll(/(--halo-cyan-[\w-]+-rgb):/g)].map((m) => m[1]);
		expect(ramp.length).toBeGreaterThanOrEqual(10);
		for (const id of ACCENT_IDS) {
			if (id === DEFAULT_ACCENT) continue;
			const block = haloCss.match(
				new RegExp(`html\\[data-halo-accent='${id}'\\] \\{([^}]*--halo-cyan[^}]*)\\}`)
			);
			expect(block, id).not.toBeNull();
			for (const name of ramp) expect(block![1], `${id} ${name}`).toContain(`${name}:`);
			expect(haloCss).toContain(`html.halo-scifi[data-halo-accent='${id}'] [data-teams-ui]`);
			expect(haloCss).toContain(`html.halo-scifi.dark[data-halo-accent='${id}'] [data-teams-ui]`);
		}
	});

	it("app.html's boot script knows every preset and the storage keys", () => {
		for (const id of ACCENT_IDS) {
			if (id !== DEFAULT_ACCENT) expect(appHtml).toContain(`'${id}'`);
		}
		expect(appHtml).toContain(`'${ACCENT_KEY}'`);
		expect(appHtml).toContain(`'${CONTRAST_KEY}'`);
		expect(appHtml).toContain('data-halo-accent');
		expect(appHtml).toContain('halo-hc');
	});
});

// Use the actual channel values, including the default cyan which has no preset selector.
const luminance = (rgb: string) => {
	const [r, g, b] = rgb.split(/\s+/).map((channel) => {
		const x = Number(channel) / 255;
		return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe('sci-fi accent contrast', () => {
	const css = postcss.parse(haloCss + readFileSync(new URL('../../scifi.css', import.meta.url), 'utf8'));
	const variables = (selector: string) => {
		const result: Record<string, string> = {};
		css.walkRules(selector, (rule) => {
			rule.walkDecls(/^--(halo-cyan-|scifi-)/, ({ prop, value }) => {
				result[prop] = value;
			});
		});
		return result;
	};
	const base = variables(':root');
	const dark = variables('.dark');

	it.each(ACCENT_IDS)('keeps small labels readable with %s', (id) => {
		const ramp = { ...base, ...variables(`html[data-halo-accent='${id}']`) };
		for (const night of [false, true]) {
			const theme = night ? { ...ramp, ...dark } : ramp;
			const foreground = theme['--scifi-text'].replace('var(--scifi-cyan)', theme['--scifi-cyan']);
			const channel = foreground.match(/^rgb\(var\((--halo-cyan-[\w-]+-rgb)\)\)$/)?.[1];
			expect(channel).toBeDefined();
			const ink = luminance(theme[channel!]);
			// The light lab and the dark glass panel.
			const page = luminance(night ? '16 18 27' : '248 250 254');
			const contrast = (Math.max(ink, page) + 0.05) / (Math.min(ink, page) + 0.05);
			expect(contrast).toBeGreaterThanOrEqual(4.5);
		}
	});
});
