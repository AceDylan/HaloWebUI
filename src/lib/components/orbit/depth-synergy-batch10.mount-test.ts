// Mount tests for Batch 10: Reclaim, BeaconRadar, ShipInspectBar, PlanAuditBar, and Errand.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: { 'coin.in': 300 } as Record<string, number>, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 0 })),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s)
}));
vi.mock('$lib/apis/hermes', async (original) => ({
	...((await original()) as object),
	getOrbitState: hermesApi.getOrbitState,
	saveOrbitState: hermesApi.saveOrbitState
}));

const sleep = (ms = 35) => new Promise((r) => setTimeout(r, ms));
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as unknown as T;

let saveMod: typeof import('./save');
let reclaimMod: typeof import('./reclaim');
let errandsMod: typeof import('./errands');
let randMod: typeof import('./rand');
let Reclaim: ComponentType;
let BeaconRadar: ComponentType;
let ShipInspectBar: ComponentType;
let PlanAuditBar: ComponentType;
let Errand: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	saveMod = await import('./save');
	reclaimMod = await import('./reclaim');
	errandsMod = await import('./errands');
	randMod = await import('./rand');
	Reclaim = (await import('./Reclaim.svelte')).default;
	BeaconRadar = (await import('./BeaconRadar.svelte')).default;
	ShipInspectBar = (await import('./ShipInspectBar.svelte')).default;
	PlanAuditBar = (await import('./PlanAuditBar.svelte')).default;
	Errand = (await import('./Errand.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	localStorage.token = 'tok';
	hermesApi.getOrbitState.mockResolvedValue({
		n: { 'coin.in': 300 },
		lo: {},
		own: [],
		day: {},
		pref: { mute: true },
		doc: {},
		at: 0
	});
	saveMod.save.set({
		n: { 'coin.in': 300 },
		lo: {},
		own: [],
		day: {},
		pref: { mute: true },
		doc: {},
		at: 0
	});
	errandsMod.forgetErrands();
	nav.goto.mockReset();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('Batch 10 mount tests', () => {
	it('Reclaim shows codex milestones on menu, claims once, and surfaces chain recommendation during play', async () => {
		const board = Array(reclaimMod.CELLS).fill(0);
		board[0] = 1;
		board[1] = 1;
		board[3] = 2;
		board[8] = 2;
		const activeRun = {
			b: board,
			cur: 1,
			hold: 0,
			seed: 7,
			score: 120,
			coins: 12,
			turn: 0,
			top: 2,
			over: false,
			tools: { undo: 0, crystal: 0, hammer: 0 },
			date: ''
		};
		saveMod.save.set({
			n: { 'coin.in': 300, 'rc.made.cabin': 2, 'rc.made.cottage': 1 },
			lo: {},
			own: [],
			day: {},
			pref: { mute: true },
			doc: { reclaim: { v: JSON.stringify(activeRun), at: 1 } },
			at: 0
		});

		app = new Reclaim({ target: document.body, props: { onClose: vi.fn() } });
		await sleep();

		expect(q('[data-halo-rc-codex]')?.textContent).toContain('房型图鉴 2/6');
		q<HTMLButtonElement>('[data-halo-rc-claim="rc.m2"]').click();
		await sleep();
		expect(q('[data-halo-rc-done="rc.m2"]')).toBeTruthy();
		expect(q('[data-halo-rc-claimed]')?.textContent).toContain('+80 星币');
		expect(saveMod.coinsOf(get(saveMod.save))).toBe(380);

		// Resume active board and check best-move chain hint + execution banner
		const resumeBtn = Array.from(document.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('接着下')
		) as HTMLButtonElement;
		resumeBtn.click();
		await sleep();
		expect(q('[data-halo-rc-best]')?.textContent).toContain('2 连合');

		const cells = Array.from(document.querySelectorAll('.board button')) as HTMLButtonElement[];
		expect(cells[2].classList.contains('is-best')).toBe(true);
		cells[2].click();
		await sleep();
		expect(q('[data-halo-rc-cheer]')?.textContent).toContain('2 连合');
	});

	it('BeaconRadar shows domain diversity, filters beacons, and jumps to next untagged source', async () => {
		let picks: Array<{ url: string; title: string; tag: 'official' | 'focus' | 'suspect' }> = [];
		const beacons = [
			{ id: 'q:1', kind: 'query' as const, label: 'query', domain: '', url: '', planetIdx: 0, state: 'searching' as const, detail: 'searching' },
			{ id: 'src:1', kind: 'source' as const, label: 'docs.a.dev', domain: 'docs.a.dev', url: 'https://docs.a.dev/1', planetIdx: 1, state: 'lit' as const, detail: 'Doc A' },
			{ id: 'src:2', kind: 'source' as const, label: 'blog.b.org', domain: 'blog.b.org', url: 'https://blog.b.org/2', planetIdx: 2, state: 'lit' as const, detail: 'Blog B' }
		];

		app = new BeaconRadar({
			target: document.body,
			props: {
				beacons,
				live: true,
				enableIntel: true,
				intelPicks: picks,
				onIntelChange: (next: typeof picks) => {
					picks = next;
					app?.$set({ intelPicks: next });
				}
			}
		});
		await sleep();

		expect(q('[data-halo-beacon-domains]')?.textContent).toContain('2 站点');
		q<HTMLButtonElement>('[data-halo-beacon-filter="lit"]').click();
		await sleep();
		expect(document.querySelectorAll('[data-halo-beacon]').length).toBe(2);

		q<HTMLButtonElement>('[data-halo-beacon-next]').click();
		await sleep();
		expect(q('[data-halo-beacon-preview]')?.textContent).toContain('Doc A');
		q<HTMLButtonElement>('[data-halo-intel-tag="official"]').click();
		await sleep();
		expect(q('[data-halo-beacon-next]')?.textContent).toContain('1');
	});

	it('ShipInspectBar quick-passes only low-risk files and leaves high/medium files untouched', async () => {
		hermesApi.getOrbitState.mockResolvedValue({
			n: { 'coin.in': 300, 'perk.inspect': 4, 'inspect.files': 15, 'inspect.flagged': 3 },
			lo: {},
			own: [],
			day: {},
			pref: { mute: true },
			doc: {},
			at: 0
		});
		app = new ShipInspectBar({
			target: document.body,
			props: {
				teamId: 'tm-inspect-10',
				projectName: 'HaloWebUI',
				branch: 'feat/b10',
				owner: 'b10-u',
				files: [
					{ path: 'backend/open_webui/routers/auths.py', added: 20, removed: 4 },
					{ path: 'src/lib/utils/work.ts', added: 35, removed: 6 },
					{ path: 'src/lib/utils/work.test.ts', added: 40, removed: 0 },
					{ path: 'docs/guide.md', added: 10, removed: 0 }
				]
			}
		});
		await sleep();

		expect(q('[data-halo-inspect-rank]')?.textContent).toContain('资深验船师');
		q<HTMLButtonElement>('[data-halo-inspect-toggle]').click();
		await sleep();

		// only once one was looked at by hand
		expect(q('[data-halo-inspect-pass-low]')).toBeFalsy();
		q<HTMLButtonElement>('[data-halo-inspect-flag="backend/open_webui/routers/auths.py"]').click();
		await sleep();
		const passLow = q<HTMLButtonElement>('[data-halo-inspect-pass-low]');
		expect(passLow?.textContent).toContain('2');
		passLow.click();
		await sleep();

		// High-risk and medium-risk files MUST stay as they were
		expect(q('[data-halo-inspect-row="backend/open_webui/routers/auths.py"]')?.getAttribute('data-verdict')).toBe('flag');
		expect(q('[data-halo-inspect-row="src/lib/utils/work.ts"]')?.getAttribute('data-verdict')).toBe('pending');
		// Low-risk files were safely marked pass
		expect(q('[data-halo-inspect-row="src/lib/utils/work.test.ts"]')?.getAttribute('data-verdict')).toBe('pass');
		expect(q('[data-halo-inspect-row="docs/guide.md"]')?.getAttribute('data-verdict')).toBe('pass');

		q<HTMLButtonElement>('[data-halo-inspect-filter="high"]').click();
		await sleep();
		expect(document.querySelectorAll('[data-halo-inspect-row]').length).toBe(1);
	});

	it('PlanAuditBar surfaces high-risk count, rank badge, and 1-tap flags unresolved high items without auto-submitting', async () => {
		const onPrefillReplan = vi.fn();
		hermesApi.getOrbitState.mockResolvedValue({
			n: { 'coin.in': 300, 'perk.audit': 3, 'audit.flagged': 4 },
			lo: {},
			own: [],
			day: {},
			pref: { mute: true },
			doc: {},
			at: 0
		});
		app = new PlanAuditBar({
			target: document.body,
			props: {
				owner: 'b10-u',
				editable: true,
				onPrefillReplan,
				auditInput: {
					teamId: 'tm-audit-10',
					tasks: [
						{ key: '1', title: '写前端', description: '改样式', member: 'A' },
						{ key: '2', title: '写后端', description: '改路由', member: 'B' }
					],
					members: [
						{ name: 'A', executor: 'claude', blocked: true, changed: false },
						{ name: 'B', executor: 'codex', blocked: false, changed: false }
					],
					layersCount: 2,
					widestLayer: 2,
					repoChange: true,
					autoDeploy: false,
					hasReview: true
				}
			}
		});
		await sleep();

		expect(q('[data-halo-audit-high]')?.textContent).toContain('2 高危');
		expect(q('[data-halo-audit-rank]')?.textContent).toContain('战术总审');

		q<HTMLButtonElement>('[data-halo-audit-toggle]').click();
		await sleep();
		expect(q('[data-halo-audit-progress]')?.textContent).toContain('已审 0/2');

		q<HTMLButtonElement>('[data-halo-audit-flag-high]').click();
		await sleep();
		expect(q('[data-halo-audit-progress]')?.textContent).toContain('已审 2/2');
		expect(onPrefillReplan).not.toHaveBeenCalled();

		q<HTMLButtonElement>('[data-halo-audit-prefill]').click();
		expect(onPrefillReplan).toHaveBeenCalledTimes(1);
	});

	it('Errand displays today progress meter, remaining queue count, and claims daily clean-sweep bonus once', async () => {
		const today = randMod.dayKey();
		saveMod.save.set({
			n: { 'coin.in': 300, 'perk.errand': 3 },
			lo: {},
			own: [],
			day: { [today]: { 'errand.done': 3 } },
			pref: { mute: true },
			doc: {},
			at: 0
		});
		errandsMod.stock.set([
			{
				key: 'draft:d1',
				kind: 'draft',
				icon: 'icon-paper',
				from: '有句话写了一半',
				title: '草稿一',
				options: [{ id: 'drop', label: '不要了' }],
				act: async () => ({ said: '删掉了' })
			},
			{
				key: 'draft:d2',
				kind: 'draft',
				icon: 'icon-paper',
				from: '有句话写了一半',
				title: '草稿二',
				options: [{ id: 'drop', label: '不要了' }],
				act: async () => ({ said: '删掉了' })
			}
		]);

		app = new Errand({ target: document.body, props: {} });
		await sleep();

		const meter = q('[data-halo-errand-meter]');
		expect(meter?.textContent).toContain('今日顺手 3/3');
		expect(meter?.textContent).toContain('后续 1 件');

		q<HTMLButtonElement>('[data-halo-errand-bonus]').click();
		await sleep();
		expect(q('[data-halo-errand-bonus-done]')?.textContent).toContain('清场奖已领');
		expect(saveMod.coinsOf(get(saveMod.save))).toBe(345);
		expect(saveMod.stockOf(get(saveMod.save), 'candy')).toBe(1);
	});
});
