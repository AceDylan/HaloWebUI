// Mount tests for Batch 11: CargoAuditBar, ChatSortBar, WebSearchScoutBar, VoyageLogBar, and CronFleetBar.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const clipboard = vi.hoisted(() => ({
	copyToClipboard: vi.fn<[string], Promise<boolean>>(async () => true)
}));
vi.mock('$lib/utils', async (original) => ({
	...((await original()) as object),
	copyToClipboard: clipboard.copyToClipboard
}));
vi.mock('$lib/utils/clipboard', () => ({
	copyToClipboard: clipboard.copyToClipboard
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: { 'coin.in': 400 } as Record<string, number>, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 0 })),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s),
	hermesJobAction: vi.fn(async () => ({}))
}));
vi.mock('$lib/apis/hermes', async (original) => ({
	...((await original()) as object),
	getOrbitState: hermesApi.getOrbitState,
	saveOrbitState: hermesApi.saveOrbitState,
	hermesJobAction: hermesApi.hermesJobAction
}));

const sleep = (ms = 35) => new Promise((r) => setTimeout(r, ms));
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as unknown as T;

let saveMod: typeof import('./save');
let CargoAuditBar: ComponentType;
let ChatSortBar: ComponentType;
let WebSearchScoutBar: ComponentType;
let VoyageLogBar: ComponentType;
let CronFleetBar: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	saveMod = await import('./save');
	CargoAuditBar = (await import('./CargoAuditBar.svelte')).default;
	ChatSortBar = (await import('./ChatSortBar.svelte')).default;
	WebSearchScoutBar = (await import('./WebSearchScoutBar.svelte')).default;
	VoyageLogBar = (await import('./VoyageLogBar.svelte')).default;
	CronFleetBar = (await import('./CronFleetBar.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	localStorage.token = 'tok';
	localStorage.setItem('halo.play.open.cargo-audit-bar', '1');
	localStorage.setItem('halo.play.open.voyage-log-bar', '1');
	hermesApi.getOrbitState.mockResolvedValue({
		n: { 'coin.in': 400 },
		lo: {},
		own: [],
		day: {},
		pref: { mute: true },
		doc: {},
		at: 0
	});
	saveMod.save.set({
		n: { 'coin.in': 400 },
		lo: {},
		own: [],
		day: {},
		pref: { mute: true },
		doc: {},
		at: 0
	});
	nav.goto.mockReset();
	clipboard.copyToClipboard.mockClear();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('Batch 11 mount tests', () => {
	it('CargoAuditBar shows rank, redundant savings, and selects a category on chip click', async () => {
		hermesApi.getOrbitState.mockResolvedValue({
			n: { 'coin.in': 400, 'perk.cargo': 4, 'cargo.touched': 16 },
			lo: {},
			own: [],
			day: {},
			pref: { mute: true },
			doc: {},
			at: 0
		});
		const onSelectFiles = vi.fn();
		app = new CargoAuditBar({
			target: document.body,
			props: {
				owner: 'b11-u',
				onSelectFiles,
				files: [
					{ id: 'img1', name: 'art.png', mime: 'image/png', size: 1_200_000 },
					{ id: 'img2', name: 'art.png', mime: 'image/png', size: 1_200_000 },
					{ id: 'doc1', name: 'plan.md', mime: 'text/markdown', size: 8_000 }
				]
			}
		});
		await sleep();

		expect(q('[data-halo-ca-rank]')?.textContent).toContain('资深理货官');
		expect(q('[data-halo-ca-redundant]')?.textContent).toContain('1.1 MB');

		q<HTMLButtonElement>('[data-halo-ca-cat="image"]').click();
		expect(onSelectFiles).toHaveBeenCalledTimes(1);
		expect(onSelectFiles.mock.calls[0][0].map((f: { id: string }) => f.id)).toEqual(['img1', 'img2']);
	});

	it('ChatSortBar shows insights, accepts current recommended folder explicitly, and restores skipped items', async () => {
		hermesApi.getOrbitState.mockResolvedValue({
			n: { 'coin.in': 400, 'perk.sort': 3, 'sort.moved': 15, 'sort.best': 5 },
			lo: {},
			own: [],
			day: {},
			pref: { mute: true },
			doc: {},
			at: 0
		});
		let chats = [
			{ id: 'c1', title: '修复 HaloWebUI 侧栏', folder_id: null as string | null },
			{ id: 'c2', title: '排查 nginx 网关日志', folder_id: null as string | null }
		];
		const onMoveFolder = vi.fn(async (chatId: string, folderId: string | null) => {
			chats = chats.map((c) => (c.id === chatId ? { ...c, folder_id: folderId } : c));
			app?.$set({ chats });
		});

		app = new ChatSortBar({
			target: document.body,
			props: {
				owner: 'b11-u',
				chats,
				folders: [
					{ id: 'f-halo', name: 'HaloWebUI 开发' },
					{ id: 'f-ops', name: '服务器运维' }
				],
				onMoveFolder
			}
		});
		await sleep();

		expect(q('[data-halo-sort-rank]')?.textContent).toContain('航道归档师');
		q<HTMLButtonElement>('[data-halo-sort-toggle]').click();
		await sleep();

		expect(q('[data-halo-sort-insights]')?.textContent).toContain('2/2');
		q<HTMLButtonElement>('[data-halo-sort-accept]').click();
		await sleep();
		expect(onMoveFolder).toHaveBeenCalledWith('c1', 'f-halo');

		// Skip second card then restore it
		q<HTMLButtonElement>('[data-halo-sort-skip]').click();
		await sleep();
		expect(q('[data-halo-sort-card]')).toBeFalsy();
		q<HTMLButtonElement>('[data-halo-sort-restore]').click();
		await sleep();
		expect(q('[data-halo-sort-card="c2"]')).toBeTruthy();
	});

	it('WebSearchScoutBar filters by tier and batch-marks official links as trusted without auto-sending', async () => {
		hermesApi.getOrbitState.mockResolvedValue({
			n: { 'coin.in': 400, 'perk.source': 2, 'source.trusted': 5, 'source.doubted': 1 },
			lo: {},
			own: [],
			day: {},
			pref: { mute: true },
			doc: {},
			at: 0
		});
		const filled: string[] = [];
		const onFill = (e: Event) => filled.push((e as CustomEvent).detail.prompt);
		window.addEventListener('chat:set-input', onFill);

		app = new WebSearchScoutBar({
			target: document.body,
			props: {
				owner: 'b11-u',
				query: 'SvelteKit',
				urls: [
					'https://svelte.dev/docs/kit',
					'https://docs.python.org/3/',
					'https://example.org/post'
				]
			}
		});
		await sleep();

		expect(q('[data-halo-ws-rank]')?.textContent).toContain('情报核查员');
		q<HTMLButtonElement>('[data-halo-ws-toggle]').click();
		await sleep();

		q<HTMLButtonElement>('[data-halo-ws-filter="official"]').click();
		await sleep();
		expect(document.querySelectorAll('.plb-list .plb-item').length).toBe(2);

		q<HTMLButtonElement>('[data-halo-ws-trust-official]').click();
		await sleep();
		expect(filled).toHaveLength(0);
		expect(q('[data-halo-ws-copy]')?.textContent).toContain('采信 2');
		window.removeEventListener('chat:set-input', onFill);
	});

	it('VoyageLogBar shows reading pace, rank, and 1-tap jump to bookmarked turns', async () => {
		hermesApi.getOrbitState.mockResolvedValue({
			n: { 'coin.in': 400, 'perk.logbook': 4, 'logbook.jumps': 12, 'logbook.excerpts': 2 },
			lo: {},
			own: [],
			day: {},
			pref: { mute: true },
			doc: {},
			at: 0
		});
		const onJump = vi.fn();
		app = new VoyageLogBar({
			target: document.body,
			props: {
				chatId: 'chat-b11',
				owner: 'b11-u',
				onJump,
				rows: [
					{ id: 'u1', role: 'user', text: '总结这个方案' },
					{ id: 'k1', role: 'assistant', text: '关键结论：保持零迁移。', kept: true },
					{ id: 'a2', role: 'assistant', text: '```ts\nconst ok = true;\n```' + '说明'.repeat(60) }
				]
			}
		});
		await sleep();

		expect(q('[data-halo-vl-pace]')?.textContent).toContain('代码实战航程');
		expect(q('[data-halo-vl-rank]')?.textContent).toContain('黑匣子档案官');

		q<HTMLButtonElement>('[data-halo-vl-kept="k1"]').click();
		await sleep();
		expect(onJump).toHaveBeenCalledWith('k1');
		expect(q('[data-halo-vl-done]')?.textContent).toContain('+30 星币');
	});

	it('CronFleetBar shows next launch ETA, tier breakdown, and expands >3 failing alerts on click', async () => {
		const soon = new Date(Date.now() + 20 * 60_000).toISOString();
		app = new CronFleetBar({
			target: document.body,
			props: {
				owner: 'b11-u',
				jobs: [
					{ id: 'ok1', name: '每日备份', enabled: true, state: 'active', last_status: 'ok', repeat: { completed: 35 }, next_run_at: soon },
					{ id: 'p1', name: '周末清理', enabled: false, state: 'paused', last_status: 'ok', repeat: { completed: 12 } },
					{ id: 'e1', name: '告警一', enabled: true, state: 'active', last_status: 'error', last_error: '502' },
					{ id: 'e2', name: '告警二', enabled: true, state: 'active', last_status: 'error', last_error: '503' },
					{ id: 'e3', name: '告警三', enabled: true, state: 'active', last_status: 'error', last_error: '504' },
					{ id: 'e4', name: '告警四', enabled: true, state: 'active', last_status: 'error', last_error: 'timeout' }
				]
			}
		});
		await sleep();

		expect(q('[data-halo-cron-next]')?.textContent).toContain('每日备份');
		expect(q('[data-halo-cron-tiers]')?.textContent).toContain('星耀 1');
		expect(q('[data-halo-cron-tiers]')?.textContent).toContain('暂停 1');
		expect(document.querySelectorAll('.cf-alert').length).toBe(3);

		q<HTMLButtonElement>('[data-halo-cron-more]').click();
		await sleep();
		expect(document.querySelectorAll('.cf-alert').length).toBe(4);
		expect(q('[data-halo-cron-alerts]')?.textContent).toContain('告警四');
	});
});
