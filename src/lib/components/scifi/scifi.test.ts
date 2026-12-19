import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	applyScifi,
	BOOT_EVERY_MS,
	BOOT_KEY,
	isSectionJump,
	rememberedScifi,
	SCIFI_KEY,
	scifiEnabled,
	shouldBoot,
	markBooted,
	WARP_EVENT,
	warp
} from './scifi';

const storage = () => {
	const m = new Map<string, string>();
	return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
afterEach(() => vi.unstubAllGlobals());

describe('sci-fi layer switch', () => {
	it('is on unless the user turned it off', () => {
		expect(scifiEnabled(null)).toBe(true);
		expect(scifiEnabled({})).toBe(true);
		expect(scifiEnabled({ scifiEffects: false })).toBe(false);
	});

	const classes = () => {
		const set = new Set<string>();
		vi.stubGlobal('document', {
			documentElement: {
				classList: { toggle: (c: string, on: boolean) => void (on ? set.add(c) : set.delete(c)) }
			}
		});
		return set;
	};

	it('is remembered for the next boot once the settings are known', () => {
		const local = storage();
		vi.stubGlobal('localStorage', local);
		const html = classes();
		applyScifi(false, false);
		expect(html.has('halo-scifi')).toBe(false);
		expect(local.getItem(SCIFI_KEY)).toBeNull();
		applyScifi(false);
		expect(local.getItem(SCIFI_KEY)).toBe('0');
		expect(rememberedScifi()).toBe(false);
		applyScifi(true);
		expect(html.has('halo-scifi')).toBe(true);
		expect(local.getItem(SCIFI_KEY)).toBe('1');
		expect(rememberedScifi()).toBe(true);
	});

	it('counts as on with no record or no storage', () => {
		vi.stubGlobal('localStorage', storage());
		expect(rememberedScifi()).toBe(true);
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('denied');
			},
			setItem: () => {
				throw new Error('denied');
			}
		});
		expect(rememberedScifi()).toBe(true);
		const html = classes();
		expect(() => applyScifi(true)).not.toThrow();
		expect(html.has('halo-scifi')).toBe(true);
	});
});

describe("app.html's boot script for the layer", () => {
	// The inline script that puts the class on before the splash paints.
	const html = readFileSync(new URL('../../../app.html', import.meta.url), 'utf8');
	const start = html.indexOf('// The sci-fi layer before anything paints');
	const source = html.slice(start, html.indexOf('</script>', start));

	const boot = ({ stored = null as string | null, framed = false, denied = false, moreContrast = false } = {}) => {
		const classes = new Set<string>();
		const win = {
			parent: undefined as unknown,
			matchMedia: (query: string) => ({ matches: moreContrast && query === '(prefers-contrast: more)' })
		};
		win.parent = framed ? {} : win;
		const env = {
			window: win,
			document: { documentElement: { classList: { add: (c: string) => classes.add(c) } } },
			localStorage: {
				getItem: (k: string) => {
					if (denied) throw new Error('denied');
					return k === SCIFI_KEY ? stored : null;
				}
			}
		};
		new Function(...Object.keys(env), source)(...Object.values(env));
		return [...classes];
	};

	it('reads the key scifi.ts remembers', () => {
		expect(source).toContain(`'${SCIFI_KEY}'`);
	});

	it('puts the layer on unless it was turned off', () => {
		expect(boot()).toEqual(['halo-scifi']);
		expect(boot({ stored: '1' })).toEqual(['halo-scifi']);
		expect(boot({ stored: '0' })).toEqual([]);
		expect(boot({ denied: true })).toEqual(['halo-scifi']);
	});

	it('applies system contrast on first paint even when storage is blocked', () => {
		expect(boot({ denied: true, moreContrast: true })).toContain('halo-hc');
	});

	it("keeps the splash to the mark in the Hub's frame", () => {
		expect(boot({ framed: true })).toEqual(['halo-scifi', 'halo-framed']);
		expect(boot({ framed: true, stored: '0' })).toEqual(['halo-framed']);
	});

	it('draws the stage only under the layer, and nothing on it moves', () => {
		const style = html.slice(html.lastIndexOf('<style'));
		expect(style).toMatch(/#halo-splash-stage,\s*#halo-splash-hud\s*\{\s*display: none;/);
		expect(style).toContain('html.halo-scifi:not(.halo-framed) #halo-splash-stage {');
		const stage = style.slice(
			style.indexOf('#halo-splash-stage,'),
			style.indexOf('#halo-splash-hud i')
		);
		expect(stage).not.toMatch(/animation|transition/);
	});
});

describe('opening titles', () => {
	it('play at most every 6 hours, never framed, never with reduced motion', () => {
		const local = storage();
		vi.stubGlobal('localStorage', local);
		vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
		const t0 = 1_000_000_000_000;
		expect(shouldBoot(true, t0)).toBe(false);
		expect(shouldBoot(false, t0)).toBe(true);
		markBooted(t0);
		expect(local.getItem(BOOT_KEY)).toBe(String(t0));
		expect(shouldBoot(false, t0 + 60_000)).toBe(false);
		expect(shouldBoot(false, t0 + BOOT_EVERY_MS)).toBe(true);
		vi.stubGlobal('localStorage', storage());
		vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
		expect(shouldBoot(false, t0)).toBe(false);
	});
	it('warp announces itself with its length', () => {
		const seen: unknown[] = [];
		vi.stubGlobal('window', { dispatchEvent: (e: CustomEvent) => seen.push([e.type, e.detail]) });
		warp(500);
		expect(seen).toEqual([[WARP_EVENT, { ms: 500 }]]);
	});
});

describe('page jumps', () => {
	it('streak the stars between parts of the app, not within one', () => {
		expect(isSectionJump('/', '/settings/interface')).toBe(true);
		expect(isSectionJump('/discuss', '/teams')).toBe(true);
		expect(isSectionJump('/', '/c/abc')).toBe(true);
		expect(isSectionJump('/c/abc', '/c/def')).toBe(false);
		expect(isSectionJump('/settings/interface', '/settings/account')).toBe(false);
		expect(isSectionJump(undefined, '/teams')).toBe(false);
	});
});

describe('panel spotlight', () => {
	it('puts the mouse position on the panel under it, mouse only, once a frame', async () => {
		const { trackSpotlight } = await import('./scifi');
		const frames: FrameRequestCallback[] = [];
		vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
		vi.stubGlobal('cancelAnimationFrame', () => {});
		let handler: (e: unknown) => void = () => {};
		const root = {
			addEventListener: (_: string, h: (e: unknown) => void) => (handler = h),
			removeEventListener: vi.fn()
		};
		const props = new Map<string, string>();
		const panel = {
			getBoundingClientRect: () => ({ left: 100, top: 40 }),
			style: { setProperty: (k: string, v: string) => props.set(k, v) }
		};
		const target = { closest: () => panel };
		const stop = trackSpotlight(root as never);
		handler({ pointerType: 'touch', target, clientX: 0, clientY: 0 });
		expect(frames.length).toBe(0);
		handler({ pointerType: 'mouse', target, clientX: 150, clientY: 60 });
		handler({ pointerType: 'mouse', target, clientX: 160.4, clientY: 70 });
		expect(frames.length).toBe(1);
		frames[0](0);
		expect(props.get('--sf-x')).toBe('60px');
		expect(props.get('--sf-y')).toBe('30px');
		stop();
		expect(root.removeEventListener).toHaveBeenCalled();
	});
});
