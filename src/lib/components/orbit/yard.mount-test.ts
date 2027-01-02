/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// 星港建设 with 数字城区: the partners are sent to use things, gifts are opened once, land is filled in,
// a home comes back from 开荒, a change can be undone, and the Hub's addresses lead to the right corner.
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(async (_t: string, s: unknown) => s), getOrbitCity: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/utils', () => ({ copyToClipboard: vi.fn(async () => true) }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (selector: string) => document.querySelector(selector) as any;
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as any;
const press = async (text: string) => {
	const b = button(text);
	expect(b, text).toBeTruthy();
	b.click();
	await sleep(20);
};
const text = () => document.body.textContent ?? '';
const CITY = { tower: [12, 4, 1, 3, 2], lab: [3, 0, 1, 0, 0] };
const SAVE = {
	n: { 'coin.in': 5000, 'lv.aqua': 2, 'deco.swing': 1, 'deco.tree': 3, 'gift.lab': 3, 'base.at': 1000 },
	doc: { base: { v: 'dock@3.3 road@5.4 road@6.4 road@7.4 road@4.5 road@4.6 aqua@1.1 swing@6.5', at: 1 } }
};

let app: any;
/** a canvas that takes every stroke: without one the view never learns its size */
let drawn = false;
const paper: any = new Proxy({}, { get: (_, key) => (key === 'measureText' ? () => ({ width: 10 }) : String(key).startsWith('create') ? () => ({ addColorStop() {} }) : () => {}), set: () => true });
let real: ((name: string) => HTMLElement) | undefined;
async function open(corner = '') {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u1', role: 'admin' } as any);
	stores.hermesBackgroundRuns.set([]);
	const store = await import('./save');
	store.save.set({ ...store.emptySave(), ...structuredClone(SAVE) } as any);
	const { yardCorner } = await import('./ui');
	yardCorner.set(corner as any);
	const { fleetOf } = await import('./orbit');
	const { default: Base } = await import('./Base.svelte');
	app = new Base({ target: document.body, props: { fleet: fleetOf([]), voyages: [], go: vi.fn() } as any });
	await sleep(60);
	return { store, now: () => get(store.save) };
}

beforeEach(() => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	// two seconds of theirs in each of ours: a walk to the swing need not be waited for
	let clock = performance.now();
	g.requestAnimationFrame = (run: (t: number) => void) => setTimeout(() => run((clock += 100)), 2);
	g.cancelAnimationFrame = clearTimeout;
	real ??= document.createElement.bind(document);
	(document as any).createElement = (name: string) => {
		const el = real!(name) as any;
		const put = (key: string, value: unknown) => Object.defineProperty(el, key, { configurable: true, writable: true, value });
		put('getBoundingClientRect', () => ({ left: 0, top: 0, width: 700, height: 600 }));
		if (name === 'canvas') put('getContext', () => (drawn ? paper : null));
		return el;
	};
	g.Image = class {
		set src(_: string) {}
	};
	api.getOrbitCity.mockReset().mockResolvedValue(CITY);
});
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
	drawn = false;
});

describe('星港建设', () => {
	it('sends a partner to play, and the first time is paid once', async () => {
		const { now } = await open();
		const coins = now().n['coin.in'];
		await press('图鉴');
		expect(text()).toContain('玩过 0 / ');
		for (let round = 0; round < 2; round++) {
			await press('荡秋千');
			for (let i = 0; i < 300 && (now().n['did.swing'] ?? 0) <= round; i++) await sleep(20);
			expect(now().n['did.swing']).toBe(round + 1);
		}
		expect(now().n['coin.in']).toBe(coins + 40);
		expect(text()).toContain('玩过 1 / ');
	});
	it('opens the gifts of work that was finished, once', async () => {
		const { now } = await open('city');
		expect(button('城区').getAttribute('aria-pressed')).toBe('true');
		const coins = now().n['coin.in'];
		const take = q('[data-halo-base-take]');
		// the gifts, and the first title of the port
		expect(take.textContent).toContain('13 份奖');
		expect(take.getAttribute('title')).toContain('竣工礼包 12');
		take.click();
		await sleep(20);
		// the hours in the till come along: more than the gifts alone
		expect(now().n['coin.in']).toBeGreaterThan(coins + 360);
		expect(now().n['gift.tower']).toBe(12);
		expect(text()).toContain('含竣工礼包、「小码头」');
		expect(Number(now().doc.till.v)).toBeGreaterThan(0);
		const after = now().n['coin.in'];
		q('[data-halo-base-take]').click();
		await sleep(20);
		expect(now().n['coin.in']).toBe(after);
	});
	it('takes all for the Hub only once it knows the city', async () => {
		let answer: (v: unknown) => void = () => {};
		const { cityRows } = await import('./city-live');
		cityRows.set(null);
		api.getOrbitCity.mockImplementation(() => new Promise((done) => (answer = done)));
		const at = Date.now();
		vi.spyOn(Date, 'now').mockReturnValue(at + 120_000);
		const { now } = await open('collect');
		const coins = now().n['coin.in'];
		expect(now().n['gift.tower'] ?? 0).toBe(0);
		answer(CITY);
		await sleep(40);
		vi.mocked(Date.now).mockRestore();
		expect(now().n['gift.tower']).toBe(12);
		expect(now().n['coin.in']).toBeGreaterThan(coins + 360);
	});
	it('goes up to the house the address asked for', async () => {
		const { yardLot } = await import('./ui');
		yardLot.set('lab');
		await open('city');
		await sleep(600);
		expect(text()).toContain('研究所');
		expect(text()).toContain('自主代理系统');
		expect(get(yardLot)).toBe('');
	});
	it('offers what pays best, does it with one press, and takes it back', async () => {
		const { store, now } = await open();
		store.change((s: any) => (s.n['deco.villa'] = 1));
		await sleep(20);
		const before = now().doc.base.v;
		const step = (id: string) => q(`[data-halo-base-step="${id}"]`);
		expect(step('store').textContent).toContain('住进 12 人');
		step('store').click();
		await sleep(20);
		expect(now().doc.base.v).toMatch(/villa@2\d\./);
		expect(step('store')).toBeFalsy();
		await press('撤销');
		expect(now().doc.base.v).toBe(before);
		// gone while one looks at a shelf
		await press('装饰');
		expect(q('[data-halo-base-steps]')).toBeFalsy();
		await press('装饰');
		step('play').click();
		await sleep(20);
		for (let i = 0; i < 300 && !Object.keys(now().n).some((k) => k.startsWith('did.')); i++) await sleep(20);
		expect(Object.keys(now().n).some((k) => k.startsWith('did.'))).toBe(true);
	});
	it('drags what is picked to another place, and nothing that is not', async () => {
		drawn = true;
		(globalThis as any).Path2D ??= class {
			moveTo() {}
			lineTo() {}
			closePath() {}
		};
		const { now } = await open();
		const canvas = q('canvas');
		const view = async () => {
			const draw = await import('./base-draw');
			const { groundOf } = await import('./base-data');
			const b = draw.boundsOf(groundOf(now()), 'deck');
			const a = draw.aim(groundOf(now()), 'deck', 700, 600);
			const zoom = Math.max(a.zoom, Math.min(a.zoom * 1.45, (600 / (b.y1 - b.y0)) * 0.8));
			return (x: number, y: number) => draw.toScreen({ w: 700, h: 600, dpr: 1, ...a, zoom }, x, y);
		};
		const at = await view();
		const fire = (type: string, p: { x: number; y: number }) => {
			const e = new Event(type, { bubbles: true }) as any;
			Object.assign(e, { clientX: p.x, clientY: p.y, pointerId: 1, pointerType: 'touch' });
			canvas.dispatchEvent(e);
		};
		const drag = async (from: [number, number], to: [number, number]) => {
			fire('pointerdown', at(...from));
			await sleep(5);
			fire('pointermove', at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
			fire('pointermove', at(...to));
			await sleep(5);
			fire('pointerup', at(...to));
			await sleep(20);
		};
		const tap = async (x: number, y: number) => {
			fire('pointerdown', at(x, y));
			fire('pointerup', at(x, y));
			await sleep(20);
		};
		await tap(2, 2);
		expect(text()).toContain('水族馆');
		await drag([2, 2], [3, 7]);
		expect(now().doc.base.v).toContain('aqua@2.6');
		expect(button('撤销')).toBeTruthy();
		// onto the dock: it stays where it was
		await drag([3, 7], [4, 4]);
		expect(now().doc.base.v).toContain('aqua@2.6');
		expect(text()).toContain('这里放不下');
	});
	it('arranges what lies in the store, and takes it back', async () => {
		const { now } = await open();
		const before = now().doc.base.v;
		await press('装饰');
		await press('帮我摆');
		expect(now().doc.base.v.match(/tree@/g)).toHaveLength(3);
		await press('撤销');
		expect(now().doc.base.v).toBe(before);
		expect(button('撤销')).toBeFalsy();
		await press('装饰全收起');
		expect(now().doc.base.v).not.toContain('swing');
		expect(now().doc.base.v).toContain('aqua@1.1');
	});
	it('keeps what is chosen under 设置, and somebody answers', async () => {
		const { now } = await open();
		q('[aria-label="设置"]').click();
		await sleep(20);
		await press('特大');
		await press('夜晚');
		expect(now().pref['yard.people']).toBe('xl');
		expect(now().pref['yard.hour']).toBe('night');
		await press('心愿');
		expect(document.querySelectorAll('li')).toHaveLength(3);
		await press('换一个');
		expect(document.querySelectorAll('li')).toHaveLength(3);
	});
	it('takes a home from 开荒 to the city', async () => {
		const { store, now } = await open('reclaim');
		expect(text()).toContain('三个一样的挨在一起');
		await press('开一局');
		const { CELLS, keepRun, runOf } = await import('./reclaim');
		expect(document.querySelectorAll('.board button')).toHaveLength(CELLS);
		const free = runOf(now())!.b.indexOf(0);
		(document.querySelectorAll('.board button')[free] as any).click();
		await sleep(20);
		expect(runOf(now())!.turn).toBeLessThanOrEqual(1);
		// a house on the board, as if one had built it
		const run = runOf(now())!;
		run.b[CELLS - 1] = 4;
		store.change((s: any) => keepRun(s, run));
		app.$destroy();
		const { yardCorner } = await import('./ui');
		yardCorner.set('reclaim');
		const { fleetOf } = await import('./orbit');
		const { default: Base } = await import('./Base.svelte');
		app = new Base({ target: document.body, props: { fleet: fleetOf([]), voyages: [], go: vi.fn() } as any });
		await sleep(40);
		if (button('接着下')) await press('接着下');
		await press('收工');
		await press('收下，回去摆上');
		await sleep(30);
		expect(now().n['deco.cabin']).toBe(1);
		expect(now().n['rc.games']).toBe(1);
		expect(text()).toContain('小木屋');
		expect(button('不放了')).toBeTruthy();
	});
	it('has no city for an account the host does not count for', async () => {
		api.getOrbitCity.mockRejectedValue(new Error('401'));
		const { cityRows } = await import('./city-live');
		cityRows.set(null);
		await open();
		// the answer of an earlier round is a minute old at most; without one there is no city
		expect(text()).toContain('每小时');
	});
});

describe('the addresses the Hub leads to', () => {
	it('knows the port, its places and its corners, and nothing else', async () => {
		const { portPathOf } = await import('./launch');
		expect(portPathOf('/port')).toEqual({ place: 'port', corner: '' });
		expect(portPathOf('/port/fishing')).toEqual({ place: 'fishing', corner: '' });
		for (const corner of ['city', 'reclaim', 'collect']) expect(portPathOf(`/port/${corner}`)).toEqual({ place: 'base', corner });
		expect(portPathOf('/port/city?lot=tower')).toEqual({ place: 'base', corner: 'city', lot: 'tower' });
		expect(portPathOf('/port/base?lot=tower')).toEqual({ place: 'base', corner: '' });
		expect(portPathOf('/port/nowhere')).toEqual({ place: 'port', corner: '' });
		for (const other of ['/', '/c/abc', '/portal', '/port/a/b']) expect(portPathOf(other)).toBeNull();
	});
});
