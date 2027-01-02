/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getOrbitToday: vi.fn(),
	getRunnerVoyages: vi.fn(),
	listHermesJobs: vi.fn()
}));
const studio = vi.hoisted(() => ({
	getGalleryAlbums: vi.fn(),
	sortGalleryAlbums: vi.fn()
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$app/navigation', () => nav);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check: () => unknown, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await sleep(20);
	}
}

let app: any;
const q = (selector: string) => document.querySelector(selector) as any;

beforeEach(() => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	api.getOrbitState.mockReset().mockResolvedValue({
		n: { 'perk.scout': 3, 'scout.picks': 7 },
		lo: {},
		own: ['tk.sp.0', 'tk.sp.1', 'tk.sp.2', 'tk.sp.3'],
		day: {},
		pref: { mute: true },
		doc: {},
		at: 1
	});
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getOrbitToday.mockReset().mockResolvedValue({});
	api.getRunnerVoyages.mockReset().mockResolvedValue({ live: true, voyages: [] });
	api.listHermesJobs.mockReset().mockResolvedValue([]);
	studio.getGalleryAlbums.mockReset().mockResolvedValue({
		unsorted: 0,
		albums: [
			{ id: 'sword', name: '仙侠剑客', count: 9, recent: [{ id: 'p1', url: '/1.png' }] },
			{ id: 'food', name: '美食小馆', count: 9, recent: [{ id: 'p2', url: '/2.png' }] },
			{ id: 'mecha', name: '科幻机甲', count: 2, recent: [{ id: 'p3', url: '/3.png' }] }
		]
	});
	studio.sortGalleryAlbums.mockReset().mockResolvedValue({ sorted: 0, left: 0 });
});

afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	const { closeSave } = await import('./save');
	closeSave();
});

describe('星港第九批深化：DOM 挂载核验', () => {
	it('filters YardBook by unplayed standing items and launches a random unplayed facility', async () => {
		const { openSave, change, add } = await import('./save');
		const { didKey } = await import('./wishes');
		await openSave('u-b9');
		change((s) => add(s, didKey('lamp'), 2));
		const played: string[] = [];
		const { default: YardBook } = await import('./YardBook.svelte');
		app = new YardBook({
			target: document.body,
			props: {
				standing: new Set(['lamp', 'bench']),
				onPlay: (kind: string) => played.push(kind)
			}
		});
		await waitFor(() => q('[data-halo-book-filter="fresh"]') && q('[data-halo-book-random]'));
		q('[data-halo-book-filter="fresh"]').click();
		await sleep(15);
		expect(document.querySelectorAll('.rows .card')).toHaveLength(1);

		q('[data-halo-book-random]').click();
		expect(played).toEqual(['bench']);
	});

	it('renders TodayRow streak milestone claim button when streak reaches 3 days', async () => {
		const { dayKey } = await import('./rand');
		api.getOrbitState.mockResolvedValue({
			n: {},
			lo: {},
			own: [],
			day: {
				[dayKey(0)]: { 'mission.all': 1 },
				[dayKey(-1)]: { 'mission.all': 1 },
				[dayKey(-2)]: { 'mission.all': 1 }
			},
			pref: { mute: true },
			doc: {},
			at: 1
		});
		const { default: TodayRow } = await import('./TodayRow.svelte');
		app = new TodayRow({ target: document.body, props: { owner: 'u-b9', tasks: true } });
		await waitFor(() => q('[data-halo-today-streak-claim="d3"]'));

		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		q('[data-halo-today-streak-claim="d3"]').click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(120);
		expect(get(save).own).toContain('ms.d3');
	});

	it('renders TakeoutBar daily streak boost badge and claims specialty collection milestone', async () => {
		const { dayKey } = await import('./rand');
		api.getOrbitState.mockResolvedValue({
			n: {},
			lo: {},
			own: ['tk.sp.0', 'tk.sp.1', 'tk.sp.2', 'tk.sp.3'],
			day: { [dayKey(0)]: { takeout: 2 } },
			pref: { mute: true },
			doc: {},
			at: 1
		});
		const { openSave, save } = await import('./save');
		await openSave('u-b9');
		const { default: TakeoutBar } = await import('./TakeoutBar.svelte');
		app = new TakeoutBar({ target: document.body, props: {} });
		await waitFor(() => q('[data-halo-takeout-boost]') && q('[data-halo-takeout-milestone="m4"]'));
		expect(q('[data-halo-takeout-boost]')?.textContent).toContain('+20%');

		const { get } = await import('svelte/store');
		q('[data-halo-takeout-milestone="m4"]').click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(160);
	});

	it('renders DigestScout cumulative stats and 1-click top-3 picker', async () => {
		const { default: DigestScout } = await import('./DigestScout.svelte');
		app = new DigestScout({
			target: document.body,
			props: {
				owner: 'u-b9',
				job: {
					id: 'dig-b9',
					status: 'done',
					title: '深度架构评测',
					url: 'https://example.com/a',
					text: '- 第一条关键性能数据说明非常清晰\n- 第二条架构选型权衡很有参考价值\n- 第三条回滚与灰度策略非常完善\n- 第四条补充细节'
				}
			}
		});
		await waitFor(() => q('[data-halo-scout-stats]') && q('[data-halo-scout-top3]'));
		expect(q('[data-halo-scout-stats]')?.textContent).toContain('累计拆包 3 篇');

		q('[data-halo-scout-top3]').click();
		await sleep(15);
		expect(document.querySelectorAll('[data-halo-scout-point][aria-pressed="true"]')).toHaveLength(3);
	});

	it('renders AlbumShelf batch claim-all button for multiple ready albums and random blank draw trigger', async () => {
		const onDraw = vi.fn();
		const { default: AlbumShelf } = await import('./AlbumShelf.svelte');
		app = new AlbumShelf({
			target: document.body,
			props: { owner: 'u-b9', picked: 'mecha', onPreview: vi.fn(), onDraw }
		});
		await waitFor(() => q('[data-halo-albums-claim-all]') && q('[data-halo-album-draw-any]'));

		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		q('[data-halo-albums-claim-all]').click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(160);

		q('[data-halo-album-draw-any]').click();
		expect(onDraw).toHaveBeenCalledTimes(1);
	});
});
