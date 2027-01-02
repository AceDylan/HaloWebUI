/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const empty = () => ({
	n: { 'coin.in': 600, 'perk.drill': 4, 'lv.dock': 2 } as Record<string, number>,
	lo: {},
	own: ['w.frame-1', 'w.pet-cat', 'w.sound-meow'] as string[],
	day: {} as Record<string, Record<string, number>>,
	pref: { mute: true } as Record<string, unknown>,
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
	stores.user.set({ id: 'u-b3', role: 'admin' } as any);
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
	api.getRunnerVoyages.mockReset().mockResolvedValue({ live: true, running: [], voyages: [] });
	api.listHermesJobs.mockReset().mockResolvedValue([]);
	api.getOrbitToday.mockReset().mockResolvedValue({ task: 1, draw: 1, ask: 1 });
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

describe('星港第三批深化：DOM 挂载核验', () => {
	it('renders Wardrobe theme sets, claims completed set bonus, and randomizes outfit', async () => {
		await open('wardrobe', '[data-halo-wardrobe-sets]');
		const claim = q('[data-halo-wardrobe-set-claim="cat"]');
		expect(claim).toBeTruthy();
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		const before = get(save).n['coin.in'];
		claim.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 250);
		expect(q('[data-halo-wardrobe-random]')).toBeTruthy();
		q('[data-halo-wardrobe-random]').click();
		await sleep(15);
	});

	it('renders Dex daily monster quiz and rewards coins + unlocks entry on correct answer', async () => {
		await open('dex', '[data-halo-dex-tab="foes"]');
		q('[data-halo-dex-tab="foes"]').click();
		await waitFor(() => q('[data-halo-dex-quiz]'));
		const { dailyDexQuiz } = await import('./dex-quiz');
		const quiz = dailyDexQuiz();
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		const before = get(save).n['coin.in'];
		const answerBtn = q(`[data-halo-dex-quiz-opt="${quiz.target.name}"]`);
		expect(answerBtn).toBeTruthy();
		answerBtn.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 80);
		expect(get(save).n[quiz.target.key]).toBe(1);
	});

	it('renders Pipes daily challenge mode inside Cargo', async () => {
		await open('cargo');
		clickBtn('接通航线');
		await waitFor(() => q('[data-halo-pipe-modes]'));
		const dailyBtn = q('[data-halo-pipe-mode="daily"]');
		expect(dailyBtn).toBeTruthy();
		dailyBtn.click();
		await sleep(20);
		expect(document.body.textContent).toContain('今日固定星图');
	});

	it('renders FeatWall near-complete tracker inside Honor', async () => {
		await open('feats', '[data-halo-feats-almost]');
		expect(q('[data-halo-feats-almost]')).toBeTruthy();
		expect(q('[data-halo-feat-almost="work_plays"]')).toBeTruthy();
	});

	it('renders Mastery live-work recommended tracks', async () => {
		await open('mastery', '[data-halo-mastery-picks]');
		const picks = document.querySelectorAll('[data-halo-mastery-pick]');
		expect(picks.length).toBe(2);
		expect(q('[data-halo-mastery-picks]')?.textContent).toContain('今日真活点亮');
	});
});
