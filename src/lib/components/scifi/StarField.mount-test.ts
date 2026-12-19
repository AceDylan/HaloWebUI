import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';
import { WARP_EVENT } from './scifi';

installDominoDom();

let Stars: ComponentType;
let app: SvelteComponent;
let host: HTMLElement;
let width: number;
let height: number;
let now: number;
let resize: () => void;
let reduced: boolean;
let fine: boolean;
const frames = new Map<number, FrameRequestCallback>();
const media = new Set<() => void>();
const ctx = {
	clearRect: vi.fn(),
	arc: vi.fn(),
	createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
	setTransform() {},
	beginPath() {},
	moveTo() {},
	lineTo() {},
	stroke() {},
	fill() {},
	fillRect() {}
};

const advance = (hz: number, ms: number) => {
	const before = ctx.clearRect.mock.calls.length;
	for (let i = 0; i < Math.round((ms * hz) / 1000); i++) {
		now += 1000 / hz;
		const pending = [...frames.values()];
		frames.clear();
		pending.forEach((callback) => callback(now));
	}
	return ctx.clearRect.mock.calls.length - before;
};

const mount = () => {
	app = new Stars({ target: host });
	return host.querySelector('canvas')!;
};

beforeAll(async () => {
	Stars = (await import('./StarField.svelte')).default;
});

beforeEach(() => {
	const create = document.createElement.bind(document);
	vi.spyOn(document, 'createElement').mockImplementation((tag) => {
		const element = create(tag);
		if (tag === 'canvas') Object.defineProperty(element, 'getContext', { value: () => ctx });
		return element;
	});
	now = 100;
	width = 771;
	height = 835;
	fine = reduced = false;
	host = document.createElement('div');
	document.body.appendChild(host);
	document.documentElement.classList.add('dark');
	Object.defineProperties(host, {
		clientWidth: { get: () => width },
		clientHeight: { get: () => height }
	});
	let id = 0;
	vi.spyOn(performance, 'now').mockImplementation(() => now);
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
		frames.set(++id, callback);
		return id;
	});
	vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
	vi.stubGlobal(
		'ResizeObserver',
		class {
			constructor(callback: () => void) {
				resize = callback;
			}
			observe() {}
			disconnect() {}
		}
	);
	vi.spyOn(window, 'matchMedia').mockImplementation(
		(query) =>
			({
				get matches() {
					return query.includes('reduced-motion') ? reduced : fine;
				},
				addEventListener: (_: string, listener: () => void) => media.add(listener),
				removeEventListener: (_: string, listener: () => void) => media.delete(listener)
			}) as unknown as MediaQueryList
	);
});

afterEach(() => {
	app.$destroy();
	host.remove();
	expect(frames.size).toBe(0);
	expect(media.size).toBe(0);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe('starfield motion', () => {
	it.each([false, true])(
		'paces drift independently of display refresh (fine pointer: %s)',
		(desktop) => {
			fine = desktop;
			mount();
			expect(advance(120, 1000)).toBe(30);
			expect(advance(60, 1000)).toBe(30);
			window.dispatchEvent(new CustomEvent(WARP_EVENT, { detail: { ms: 900 } }));
			expect(advance(120, 500)).toBe(desktop ? 30 : 15);
			expect(ctx.createRadialGradient).toHaveBeenCalled();
		}
	);

	it('fills a still frame, ignores jumps and resumes after the preference changes', () => {
		reduced = true;
		mount();
		expect(ctx.arc.mock.calls.length).toBeGreaterThan(100);
		window.dispatchEvent(new CustomEvent(WARP_EVENT));
		expect(advance(120, 500)).toBe(0);
		expect(ctx.createRadialGradient).not.toHaveBeenCalled();
		reduced = false;
		media.forEach((listener) => listener());
		expect(advance(60, 500)).toBeGreaterThan(0);
	});

	it('ends a jump immediately when reduced motion is enabled mid-flight', () => {
		mount();
		window.dispatchEvent(new CustomEvent(WARP_EVENT));
		advance(60, 200);
		expect(ctx.createRadialGradient).toHaveBeenCalled();
		ctx.createRadialGradient.mockClear();
		reduced = true;
		media.forEach((listener) => listener());
		expect(frames.size).toBe(0);
		reduced = false;
		media.forEach((listener) => listener());
		advance(60, 200);
		expect(ctx.createRadialGradient).not.toHaveBeenCalled();
	});

	it('keeps the buffer for address bar motion but releases it when folded', () => {
		const canvas = mount();
		const original = canvas.height;
		height = 780;
		resize();
		expect(canvas.height).toBe(original);
		width = 373;
		resize();
		expect(canvas.style.width).toBe('373px');
		expect(canvas.height).toBeLessThan(original);
		width = 0;
		resize();
		expect(advance(60, 500)).toBe(0);
		width = 771;
		resize();
		expect(advance(60, 500)).toBeGreaterThan(0);
	});
});
