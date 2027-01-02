/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const now = Date.now() / 1000;
const empty = () => ({
	n: { 'coin.in': 800, 'card.first': 1, 'card.who-0': 1, 'card.place-4': 1, 'card.style-0': 1, 'card.light-10': 1 } as Record<string, number>,
	lo: {},
	own: ['w.pet-cat'] as string[],
	day: {} as Record<string, Record<string, number>>,
	pref: { mute: true, 'w.pet': 'pet-cat' } as Record<string, unknown>,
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
	getOrbitCrew: vi.fn(),
	getOrbitCity: vi.fn(),
	gatewayVersions: vi.fn()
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check: () => unknown, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await sleep(20);
	}
}
let app: any;
let realCreate: ((name: string) => HTMLElement) | undefined;

const q = (selector: string) => document.querySelector(selector) as any;
const clickBtn = (text: string) => {
	const b = Array.from(document.querySelectorAll('button')).find((el) => el.textContent?.includes(text)) as any;
	expect(b, `button "${text}"`).toBeTruthy();
	b.click();
};

async function open(place: string, readySelector?: string) {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u-b2', role: 'admin' } as any);
	stores.hermesBackgroundRuns.set([]);
	stores.workActivity.set([]);
	const { default: Panel } = await import('./Panel.svelte');
	app = new Panel({ target: document.body, props: { place } as any });
	await waitFor(() => !q('.g-wait') && (!readySelector || q(readySelector)));
	await sleep(30);
	return stores;
}

beforeEach(() => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	g.requestAnimationFrame = (run: (t: number) => void) => setTimeout(() => run(performance.now()), 16);
	g.cancelAnimationFrame = clearTimeout;
	realCreate ??= document.createElement.bind(document);
	(document as any).createElement = (name: string) => {
		const el = realCreate!(name) as any;
		const put = (key: string, value: unknown) => Object.defineProperty(el, key, { configurable: true, writable: true, value });
		put('clientWidth', 760);
		put('clientHeight', 620);
		put('getBoundingClientRect', () => ({ left: 0, top: 0, width: 760, height: 620 }));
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
		voyages: [{ id: 'v1', agent: 'officlaude', at: now - 120, title: '部署测试', duration_s: 300 }]
	});
	api.listHermesJobs.mockReset().mockResolvedValue([
		{
			id: 'job-a',
			name: '晨间简报',
			repeat: { times: null, completed: 30 },
			enabled: true,
			state: 'scheduled',
			created_at: new Date(Date.now() - 30 * 3600_000).toISOString(),
			last_run_at: new Date(Date.now() - 1800_000).toISOString(),
			next_run_at: new Date(Date.now() + 1800_000).toISOString(),
			last_status: 'ok',
			schedule_display: '每小时'
		},
		{
			id: 'job-b',
			name: '晚间巡检',
			repeat: { times: null, completed: 10 },
			enabled: true,
			state: 'scheduled',
			created_at: new Date(Date.now() - 10 * 24 * 3600_000).toISOString(),
			last_run_at: new Date(Date.now() - 3600_000).toISOString(),
			next_run_at: new Date(Date.now() + 20 * 3600_000).toISOString(),
			last_status: 'ok',
			schedule_display: '每天'
		}
	]);
	api.getOrbitToday.mockReset().mockResolvedValue({ task: 1, draw: 1, ask: 1, discuss: 1 });
	api.getOrbitTotals.mockReset().mockResolvedValue({});
	api.getOrbitCrew.mockReset().mockRejectedValue(new Error('offline'));
	api.getOrbitCity.mockReset().mockResolvedValue(null);
	studio.getImageTaste.mockReset().mockResolvedValue({ themes: [] });
	studio.getGalleryAlbums.mockReset().mockResolvedValue({ albums: [], unsorted: 0 });
	studio.getImageStudioItemPage.mockReset().mockResolvedValue({ items: [], next: null });
});

afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
});

describe('星港第二批深化：DOM 挂载核验', () => {
	it('renders Tower real-work supports and carries active support into Defend', async () => {
		await open('tower', '[data-halo-tower-supports]');
		expect(q('[data-halo-tower-supports]')).toBeTruthy();
		expect(q('[data-halo-tower-support="task"]')).toBeTruthy();
		clickBtn('炮塔研究');
		await sleep(20);
		expect(q('[data-halo-tower-synergy-guide]')).toBeTruthy();
		clickBtn('布防');
		await sleep(20);
		clickBtn('开守');
		await waitFor(() => q('[data-halo-tower-synergies]'));
		expect(q('[data-halo-tower-synergies]')?.textContent).toContain('真活 · 后台算力补给');
	});

	it('renders Voyage real-work contracts and Hangar synergy guide', async () => {
		await open('voyage', '[data-halo-voyage-contracts]');
		expect(q('[data-halo-voyage-contracts]')).toBeTruthy();
		expect(q('[data-halo-voyage-contract="task"]')).toBeTruthy();
		clickBtn('机库');
		await sleep(20);
		expect(q('[data-halo-voyage-synergy-guide]')?.textContent).toContain('花影星链');
	});

	it('renders Cargo network status, daily orders, and one-click power optimizer', async () => {
		await open('cargo', '[data-halo-cargo-network]');
		expect(q('[data-halo-cargo-network]')).toBeTruthy();
		expect(q('[data-halo-cargo-orders]')).toBeTruthy();
		clickBtn('星区与能源');
		await sleep(20);
		const optBtn = q('[data-halo-cargo-optimize]');
		expect(optBtn).toBeTruthy();
		optBtn.click();
		await sleep(20);
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		expect(get(save).doc.power?.v).toContain('joba:3');
	});

	it('renders Alchemy live pot preview, master school badge, and daily work spark', async () => {
		await open('alchemy', '[data-halo-alchemy-spark]');
		expect(q('[data-halo-alchemy-spark]')).toBeTruthy();
		clickBtn('白狐少女');
		await sleep(15);
		clickBtn('竹林神社');
		await sleep(15);
		clickBtn('水墨');
		await sleep(20);
		expect(q('[data-halo-alchemy-preview]')).toBeTruthy();
		expect(q('[data-halo-alchemy-school="guofeng"]')).toBeTruthy();
	});

	it('renders Port live work pulses and interactive dressed pet paying daily bonus once', async () => {
		await open('port', '[data-halo-port-pulse]');
		const pulse = q('[data-halo-port-pulse]');
		expect(pulse).toBeTruthy();
		expect(q('[data-halo-port-pulse-item="tower"]')).toBeTruthy();
		expect(q('[data-halo-port-pulse-item="voyage"]')).toBeTruthy();
		expect(q('[data-halo-port-pulse-item="alchemy"]')).toBeTruthy();

		const petBtn = q('[data-halo-port-pet="pet-cat"]');
		expect(petBtn).toBeTruthy();
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		const before = get(save).n['coin.in'];
		petBtn.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 20);
		expect(q('.say')?.textContent).toContain('铃铛橘猫');
		petBtn.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 20);
	});
});
