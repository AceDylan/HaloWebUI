/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// Mount tests for deep HaloWebUI ↔ 星港 integrations:
// 1. Quiet mini live ticker inside games + in-place top-layer command approval (no game loss!)
// 2. Real-work fishing tides
// 3. Gallery album filter in 图库寻宝 & artwork extraction / resonance in 灵感炼金
// 4. Live duty & fault alert surfaces in 小队演武 / 星牌秘境 / 星际塔防
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const now = Date.now() / 1000;
const empty = () => ({
	n: {} as Record<string, number>,
	lo: {},
	own: [] as string[],
	day: {} as Record<string, Record<string, number>>,
	pref: { mute: true },
	doc: {} as Record<string, { v: string; at: number }>,
	at: 1
});

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn(),
	listHermesJobs: vi.fn(),
	getOrbitToday: vi.fn(),
	getOrbitTotals: vi.fn(),
	getOrbitCrew: vi.fn()
}));
const studio = vi.hoisted(() => ({
	getImageStudioItemPage: vi.fn(),
	setGalleryFavorite: vi.fn(),
	getGalleryAlbums: vi.fn(),
	getImageTaste: vi.fn()
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/utils', () => ({ copyToClipboard: vi.fn(async () => true) }));

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
let app: any;
let closed = 0;
let real: ((name: string) => HTMLElement) | undefined;

const q = (sel: string) => document.querySelector(sel) as any;

async function openPanel(place: string, more: Record<string, unknown> = {}) {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u-int', role: 'admin' } as any);
	const { default: Panel } = await import('./Panel.svelte');
	app = new Panel({ target: document.body, props: { place, ...more } as any });
	closed = 0;
	app.$on('close', () => closed++);
	await sleep(45);
	return stores;
}

beforeEach(async () => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	g.requestAnimationFrame = (run: (t: number) => void) => setTimeout(() => run(performance.now()), 16);
	g.cancelAnimationFrame = clearTimeout;
	real ??= document.createElement.bind(document);
	(document as any).createElement = (name: string) => {
		const el = real!(name) as any;
		const put = (key: string, value: unknown) => Object.defineProperty(el, key, { configurable: true, writable: true, value });
		put('clientWidth', 720);
		put('clientHeight', 600);
		put('getBoundingClientRect', () => ({ left: 0, top: 0, width: 720, height: 600 }));
		if (name === 'canvas') put('getContext', () => null);
		if (name === 'dialog') {
			put('showModal', () => {});
			put('close', () => {
				put('close', () => {});
				el.dispatchEvent(new Event('close'));
			});
		}
		return el;
	};
	g.Image = class {
		width = 64;
		height = 64;
		onload?: () => void;
		set src(_: string) {
			setTimeout(() => this.onload?.(), 0);
		}
	};

	const stores = await import('$lib/stores');
	stores.hermesBackgroundRuns.set([]);
	stores.hermesActiveRuns.set([]);
	stores.workActivity.set([]);

	const bridge = await import('./approval-bridge');
	bridge.orbitPanelOpen.set(false);
	bridge.orbitApproval.set(null);

	api.getOrbitState.mockReset().mockResolvedValue({ ...empty(), n: { 'coin.in': 500 } });
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({
		live: true,
		running: [],
		voyages: [{ id: 'v1', agent: 'officlaude', at: now - 120, title: '测试任务', duration_s: 360 }]
	});
	api.listHermesJobs.mockReset().mockResolvedValue([]);
	api.getOrbitToday.mockReset().mockResolvedValue({ task: 1, draw: 1 });
	api.getOrbitTotals.mockReset().mockResolvedValue({ teams: 49, models: { 'gpt-chat': 20 } });
	api.getOrbitCrew.mockReset().mockResolvedValue({
		calls: {
			today: { 'gpt-chat': { n: 24, bad: 0, gone: 0, ms: 900, tokens: 0, cost: 0 } },
			week: { 'gpt-chat': { n: 120, bad: 1, gone: 0, ms: 900, tokens: 0, cost: 0 } },
			month: { 'gpt-chat': { n: 320, bad: 1, gone: 0, ms: 900, tokens: 0, cost: 0 } },
			days: [],
			hours: {},
			latest: {},
			running: [],
			feed: [],
			faults: [{ kind: 'limit', model: 'gpt-chat', channel: 'c1', n: 2, at: Math.floor(now) - 60 }],
			served: ['gpt-chat']
		},
		halo: { today: {}, week: {}, month: {}, rooms: {} }
	});
	studio.getGalleryAlbums.mockReset().mockResolvedValue({ albums: [], unsorted: 0 });
	studio.getImageTaste.mockReset().mockResolvedValue({ themes: [] });
	studio.getImageStudioItemPage.mockReset().mockResolvedValue({
		items: [
			{ id: 'img-a', kind: 'gallery', data: { url: '/a.png', prompt: '白狐少女 水墨', album: 'sword' }, created_at: Math.floor(now) - 10 },
			{ id: 'img-b', kind: 'gallery', data: { url: '/b.png', prompt: '橘猫早餐店', album: 'pets' }, created_at: Math.floor(now) - 20 }
		],
		next: null
	});
	nav.goto.mockReset();
});

afterEach(async () => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
	const bridge = await import('./approval-bridge');
	bridge.orbitPanelOpen.set(false);
	bridge.orbitApproval.set(null);
});

describe('in-game mini task ticker and top-layer in-place command approval', () => {
	it('shows compact step ticker inside fishing and handles command approval without closing the game', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{
				run_id: 'r-live-1',
				agent: 'officlaude',
				chat_id: 'chat-7',
				started_at: now - 180,
				updated_at: now - 10,
				step: 19,
				last_activity: '正在跑定向单测'
			} as any
		]);

		await openPanel('fishing');

		// Quiet mini bar is visible inside a game with real step count (no percentage).
		const mini = q('[data-halo-port-mini]');
		expect(Boolean(mini)).toBe(true);
		expect(mini.textContent).toContain('第 19 步');
		expect(mini.textContent).not.toContain('%');

		// Tapping expands the detail drawer with last_activity.
		q('[data-halo-port-mini-toggle]').click();
		await sleep(20);
		expect(q('[data-halo-port-mini-list]')?.textContent).toContain('正在跑定向单测');

		// Real-work meteor tide badge also renders inside Fishing.
		expect(Boolean(q('[data-halo-fishing-tide="meteor"]'))).toBe(true);

		// Now a live Hermes command approval arrives while playing Fishing!
		const bridge = await import('./approval-bridge');
		const cb = vi.fn();
		const claimed = bridge.offerOrbitApproval(
			'chat-7',
			{
				request_id: 'req-top-1',
				run_id: 'h-1',
				chat_id: 'chat-7',
				title: '命令审批',
				command: 'git status',
				choices: ['once', 'deny'],
				timeout: 120,
				requested_at: Math.floor(Date.now() / 1000)
			},
			cb
		);
		expect(claimed).toBe(true);
		await sleep(30);

		const sheet = q('[data-halo-port-approval="req-top-1"]');
		expect(Boolean(sheet)).toBe(true);
		expect(q('[data-halo-port-approval-risk="low"]')?.textContent).toContain('绿牌');

		// Anti-accidental-click arming delay blocks clicks within the first 600ms.
		q('[data-halo-port-approval-choice="once"]').click();
		expect(cb).not.toHaveBeenCalled();

		// Can minimize to top bar and reopen without closing 星港.
		q('[data-halo-port-approval-minimize]').click();
		await sleep(20);
		expect(Boolean(q('[data-halo-port-approval="req-top-1"]'))).toBe(false);
		expect(Boolean(q('[data-halo-port-approve-here]'))).toBe(true);
		q('[data-halo-port-approve-here]').click();
		await sleep(640);

		q('[data-halo-port-approval-choice="once"]').click();
		await sleep(20);
		expect(cb).toHaveBeenCalledWith('once');
		expect(Boolean(q('[data-halo-port-approval="req-top-1"]'))).toBe(false);
		// 星港 stayed open on Fishing!
		expect(closed).toBe(0);
		expect(q('h2')?.textContent).toBe('星海垂钓');
	});
});

describe('gallery albums in Treasure and artwork extraction / resonance in Alchemy', () => {
	it('renders album filters in Treasure and gallery resonance + artwork card extraction in Alchemy', async () => {
		await openPanel('treasure');
		await sleep(30);
		expect(Boolean(q('[data-halo-treasure-albums]'))).toBe(true);
		expect(Boolean(q('[data-halo-treasure-album="sword"]'))).toBe(true);
		expect(Boolean(q('[data-halo-treasure-album="pets"]'))).toBe(true);

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('alchemy');
		await sleep(40);
		expect(Boolean(q('[data-halo-alchemy-resonance]'))).toBe(true);
		expect(Boolean(q('[data-halo-alchemy-from-gallery]'))).toBe(true);

		q('[data-halo-alchemy-from-gallery]').click();
		await sleep(20);
		const firstThumb = q('[data-halo-alchemy-picker] .thumbs button');
		expect(Boolean(firstThumb)).toBe(true);
		firstThumb.click();
		await sleep(20);
		expect(Boolean(q('[data-halo-alchemy-extracted]'))).toBe(true);
	});
});

describe('live crew & gateway status inside Squad, Deck, and Tower', () => {
	it('surfaces real crew lead morale in Squad, live mate bonus in Deck, and gateway fault alert in Tower', async () => {
		await openPanel('squad');
		await sleep(50);
		expect(q('[data-halo-squad-live]')?.textContent).toContain('Claude 班');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('deck');
		await sleep(50);
		expect(Boolean(q('[data-halo-deck-live-mate]'))).toBe(true);

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('tower');
		await sleep(50);
		expect(q('[data-halo-tower-alert="limit"]')?.textContent).toContain('限流门神');
	});
});
