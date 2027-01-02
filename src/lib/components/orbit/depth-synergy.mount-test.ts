/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// Mount tests for the 5 HaloWebUI ↔ 星港 depth & synergy upgrades:
// 1. Gate brief shows team synergies & passes them into GateFight
// 2. Deck lobby surfaces today's real-work boons and campfire exposes 重铸一张牌
// 3. Squad lobby shows starter tool from real work & in-game toolbox equips onto units
// 4. Fishing HUD lets players switch between multiple active real-work tides
// 5. Base YardBook renders themed district combos & top bar allows claiming combo prizes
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
	getHermesJobExecutions: vi.fn(),
	getHermesJobOutputs: vi.fn(),
	getOrbitToday: vi.fn(),
	getOrbitTotals: vi.fn(),
	getOrbitCrew: vi.fn(),
	getOrbitCity: vi.fn(),
	getTaskInbox: vi.fn(),
	getTaskInboxAsk: vi.fn(),
	answerTaskInboxAsk: vi.fn()
}));
const studio = vi.hoisted(() => ({
	getImageStudioItemPage: vi.fn(),
	setGalleryFavorite: vi.fn(),
	getGalleryAlbums: vi.fn(),
	sortGalleryAlbums: vi.fn(),
	getImageTaste: vi.fn()
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/utils', () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | null | undefined, timeoutMs = 4000): Promise<T> {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const hit = fn();
		if (hit) return hit;
		await sleep(15);
	}
	throw new Error('waitFor timed out');
}

let app: any;
let real: ((name: string) => HTMLElement) | undefined;
const q = (sel: string) => document.querySelector(sel) as any;

async function openPanel(place: string) {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u-syn', role: 'admin' } as any);
	const { default: Panel } = await import('./Panel.svelte');
	app = new Panel({ target: document.body, props: { place } as any });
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
	api.getOrbitState.mockReset().mockResolvedValue(empty());
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({
		live: true,
		running: [],
		voyages: [{ id: 'v1', agent: 'officlaude', at: now - 300, duration_s: 200, tool_calls: 15, title: '测试任务' }]
	});
	api.listHermesJobs.mockReset().mockResolvedValue([]);
	api.getOrbitToday.mockReset().mockResolvedValue({ task: 1, draw: 2, ask: 1, discuss: 1, paper: 1 });
	api.getOrbitTotals.mockReset().mockResolvedValue({ teams: 15, chats: 40, pictures: 12, asks: 8, discussions: 4 });
	api.getOrbitCrew.mockReset().mockResolvedValue({
		calls: {
			today: { 'gpt-chat': { n: 35, bad: 0, gone: 0, ms: 900, tokens: 0, cost: 0 }, 'claude-chat': { n: 20, bad: 0, gone: 0, ms: 1100, tokens: 0, cost: 0 } },
			week: { 'gpt-chat': { n: 90, bad: 0, gone: 0, ms: 900, tokens: 0, cost: 0 }, 'claude-chat': { n: 60, bad: 0, gone: 0, ms: 1100, tokens: 0, cost: 0 } },
			month: {},
			days: [],
			hours: {},
			latest: {},
			running: [],
			feed: [],
			faults: [],
			served: ['gpt-chat', 'claude-chat']
		},
		halo: { today: {}, week: {}, month: {}, rooms: {} }
	});
	api.getOrbitCity.mockReset().mockResolvedValue({ tower: [12, 3, 1, 5, 1], library: [8, 1, 1, 2, 0] });
	api.getTaskInbox.mockReset().mockResolvedValue({ attention: [], running: [], ended: [], source_status: {} });
	studio.getGalleryAlbums.mockReset().mockResolvedValue({ albums: [], unsorted: 0 });
	studio.getImageStudioItemPage.mockReset().mockResolvedValue({ items: [], next: null });

	const stores = await import('$lib/stores');
	stores.hermesBackgroundRuns.set([{ run_id: 'r-live', agent: 'claude', title: '跑测试', started_at: now - 60 } as any]);
	stores.workActivity.set([]);
	stores.hermesActiveRuns.set([]);
});

afterEach(async () => {
	app?.$destroy?.();
	app = null;
	document.body.innerHTML = '';
	if (real) (document as any).createElement = real;
});

describe('深度玩法与 HaloWebUI 融合挂载测试', () => {
	it('renders Gate team synergies in stage brief and into combat arena', async () => {
		await openPanel('gate');
		const stepBtn = await waitFor(() => q('[data-halo-gate-step="0"]'));
		stepBtn.click();
		const synBox = await waitFor(() => q('[data-halo-gate-synergies]'));
		expect(synBox.textContent).toContain('后台三剑客');
		expect(synBox.textContent).toContain('四色破阵');
		q('[data-halo-gate-go]').click();
		const fightSyns = await waitFor(() => q('[data-halo-gate-fight-syns]'));
		expect(fightSyns.textContent).toContain('后台三剑客');
	});

	it('surfaces today real-work boons in Deck lobby and allows choosing one', async () => {
		await openPanel('deck');
		const boonBox = await waitFor(() => q('[data-halo-deck-boons]'));
		expect(boonBox.textContent).toContain('航线补给');
		expect(boonBox.textContent).toContain('灵感泼墨');
		expect(boonBox.textContent).toContain('追根究底');
		q('[data-halo-deck-boon="ask"]').click();
		await sleep(20);
		expect(q('[data-halo-deck-boon="ask"]').getAttribute('aria-pressed')).toBe('true');
	});

	it('shows real-work starter tool in Squad lobby and toolbox in-game', async () => {
		await openPanel('squad');
		const badge = await waitFor(() => q('[data-halo-squad-starter-tool="answer"]'));
		expect(badge.textContent).toContain('精答思维链');
		const startBtn = Array.from(document.querySelectorAll('button')).find((b: any) => b.textContent?.includes('新组一队')) as any;
		startBtn.click();
		const bag = await waitFor(() => q('[data-halo-squad-bag]'));
		expect(bag.textContent).toContain('精答思维链');
	});

	it('allows switching between multiple active real-work tides in Fishing', async () => {
		await openPanel('fishing');
		const tideBtn = await waitFor(() => q('[data-halo-fishing-tide="meteor"]'));
		expect(Boolean(q('[data-halo-fishing-tide-switch]'))).toBe(true);
		tideBtn.click();
		await waitFor(() => q('[data-halo-fishing-tide="aurora"]'));
		q('[data-halo-fishing-tide="aurora"]').click();
		await waitFor(() => q('[data-halo-fishing-tide="storm"]'));
	});

	it('shows themed district combos and claim button in Base', async () => {
		api.getOrbitState.mockResolvedValue({
			...empty(),
			n: { 'lv.dock': 1, 'lv.diner': 1, 'deco.snack': 1 },
			doc: { base: { v: 'dock@3.3 diner@0.0 snack@2.0', at: 10 } }
		});
		await openPanel('base');
		const claimBtn = await waitFor(() => q('[data-halo-base-take][title*="主题街区 1"]'));
		expect(q('[data-halo-base-combos-chip]').textContent).toContain('街区 1/8');
		claimBtn.click();
		await sleep(30);
		expect(document.body.textContent).toMatch(/含.*主题街区/);
		expect(Boolean(q('[data-halo-base-take][title*="主题街区"]'))).toBe(false);
	});
});
