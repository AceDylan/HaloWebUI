/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const now = Date.now() / 1000;
const empty = () => ({
	n: {
		'coin.in': 500,
		'sky.needle': 3,
		'sky.bug': 3,
		'sky.dragonfly': 3,
		'sky.bridge': 3,
		'perk.check': 6,
		'perk.drill': 4
	} as Record<string, number>,
	lo: {},
	own: [] as string[],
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
const autoApi = vi.hoisted(() => ({
	listAutoCorrections: vi.fn(),
	forgetAutoCorrection: vi.fn()
}));
const promptsUse = vi.hoisted(() => ({
	getAsked: vi.fn()
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$lib/apis/auto', () => autoApi);
vi.mock('$lib/apis/prompts/use', () => promptsUse);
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

async function open(place: string, readySelector?: string) {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u-b4', role: 'admin' } as any);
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
		// 各在不同的日子：三位同一天到齐会换成特殊邮票，同一天与否又随时区变（CI 是 UTC）
		voyages: [
			{ id: 'v1', agent: 'officlaude', at: Date.parse('2027-01-02T12:00:00+08:00') / 1000, title: '远洋1', duration_s: 1200 },
			{ id: 'v2', agent: 'codex', at: Date.parse('2027-01-03T12:00:00+08:00') / 1000, title: '远洋2', duration_s: 1200 },
			{ id: 'v3', agent: 'agy', at: Date.parse('2027-01-04T12:00:00+08:00') / 1000, title: '远洋3', duration_s: 1200 }
		]
	});
	api.listHermesJobs.mockReset().mockResolvedValue([]);
	api.getOrbitToday.mockReset().mockResolvedValue({ task: 1, ask: 1 });
	api.getOrbitTotals.mockReset().mockResolvedValue({});
	api.getOrbitCrew.mockReset().mockResolvedValue({
		halo: {
			today: { 'claude-sonnet-4': 5, 'gpt-4o': 4 },
			week: { 'claude-sonnet-4': 20, 'gpt-4o': 12 },
			month: { 'claude-sonnet-4': 40, 'gpt-4o': 25 },
			rooms: {
				chat: { 'claude-sonnet-4': 15, 'gpt-4o': 10 },
				answer: { 'claude-sonnet-4': 5, 'gpt-4o': 2 }
			}
		},
		calls: {
			today: {
				'claude-sonnet-4': { n: 5, cost: 0.1, bad: 0, gone: 0, tokens: 0, ms: 2100 },
				'gpt-4o': { n: 4, cost: 0.05, bad: 0, gone: 0, tokens: 0, ms: 900 }
			},
			week: {
				'claude-sonnet-4': { n: 20, cost: 0.4, bad: 0, gone: 0, tokens: 0, ms: 2100 },
				'gpt-4o': { n: 12, cost: 0.2, bad: 0, gone: 0, tokens: 0, ms: 900 }
			},
			month: {
				'claude-sonnet-4': { n: 40, cost: 0.8, bad: 0, gone: 0, tokens: 0, ms: 2100 },
				'gpt-4o': { n: 25, cost: 0.4, bad: 0, gone: 0, tokens: 0, ms: 900 }
			},
			hours: {},
			running: [],
			latest: {},
			faults: [],
			served: ['claude-chat', 'gpt-chat']
		}
	});
	api.getOrbitCity.mockReset().mockResolvedValue(null);
	studio.getImageTaste.mockReset().mockResolvedValue({ themes: [] });
	studio.getGalleryAlbums.mockReset().mockResolvedValue({ albums: [], unsorted: 0 });
	studio.getImageStudioItemPage.mockReset().mockResolvedValue({ items: [], next: null });
	autoApi.listAutoCorrections.mockReset().mockResolvedValue([]);
	promptsUse.getAsked.mockReset().mockResolvedValue([{ text: '帮我修一下这段 typescript 报错', at: Math.floor(now - 3600) }]);
});

afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
});

describe('星港第四批深化：DOM 挂载核验', () => {
	it('renders Scope star groups, claims group bonus, and jumps to linked room', async () => {
		const { openSave, save } = await import('./save');
		await openSave('u-b4');
		const { default: Scope } = await import('./Scope.svelte');
		const jumped: string[] = [];
		app = new Scope({ target: document.body, props: { onClose: () => {}, onGo: (p: string) => jumped.push(p) } });
		await waitFor(() => q('[data-halo-scope-groups]'));

		const claim = q('[data-halo-scope-group-claim="eng"]');
		expect(claim).toBeTruthy();
		const { get } = await import('svelte/store');
		const before = get(save).n['coin.in'];
		claim.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 300);

		q('[data-halo-scope-star="needle"]').click();
		await sleep(20);
		q('[data-halo-scope-jump="tower"]').click();
		expect(jumped).toEqual(['tower']);
	});

	it('renders Crew MVP board with daily cheer and pair comparison panel', async () => {
		await open('crew', '[data-halo-crew-mvp]');
		expect(q('[data-halo-crew-mvp]')).toBeTruthy();
		const cheerBtn = q('[data-halo-crew-cheer]');
		expect(cheerBtn).toBeTruthy();
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		const before = get(save).n['coin.in'];
		cheerBtn.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 30);

		q('[data-halo-crew-compare-btn]').click();
		await sleep(20);
		expect(q('[data-halo-crew-compare]')).toBeTruthy();
	});

	it('renders StampBook thematic sets and claims completed deep-sea set', async () => {
		await open('stamps', '[data-halo-stamp-sets]');
		const claim = q('[data-halo-stamp-set-claim="deep"]');
		expect(claim).toBeTruthy();
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		const before = get(save).n['coin.in'];
		claim.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 250);
	});

	it('renders Taste commander persona and today reachable play picks', async () => {
		await open('taste', '[data-halo-taste-persona]');
		expect(q('[data-halo-taste-persona]')?.textContent).toContain('星际考据家');
		expect(q('[data-halo-taste-today]')).toBeTruthy();
	});

	it('renders Arena smart-pair button and per-kind scoreboard', async () => {
		const stores = await import('$lib/stores');
		stores.user.set({ id: 'u-b4', role: 'admin' } as any);
		stores.models.set([
			{ id: 'claude-3-7', name: 'Claude', owned_by: 'openai' },
			{ id: 'gpt-4o', name: 'GPT', owned_by: 'openai' },
			{ id: 'gemini-2.5', name: 'Gemini', owned_by: 'openai' }
		] as any);
		stores.config.set({ hermes_agent_model_ids: [] } as any);
		stores.settings.set({ models: ['claude-3-7'] } as any);
		const { openSave, change } = await import('./save');
		const { settleBout } = await import('./arena');
		await openSave('u-b4');
		change((s) => {
			settleBout(
				s,
				{
					id: 'b-mount-1',
					question: '帮我修一下这段 typescript 报错',
					kind: 'code',
					sides: [
						{ model: 'claude-3-7', label: 'Claude', text: 'a' },
						{ model: 'gpt-4o', label: 'GPT', text: 'b' }
					]
				},
				'claude-3-7'
			);
		});
		const { default: Arena } = await import('./Arena.svelte');
		app = new Arena({ target: document.body, props: {} });
		await waitFor(() => q('[data-halo-arena-smart]') && q('[data-halo-arena-board]'));
		expect(q('[data-halo-arena-board]')?.textContent).toContain('Claude');
		q('[data-halo-arena-smart]').click();
		await sleep(20);
		expect(q('[data-halo-arena-hint]')?.textContent).toContain('Gemini');
		expect(q('[data-halo-arena-hint]')?.textContent).toContain('Claude');
	});
});
