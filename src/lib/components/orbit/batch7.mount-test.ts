// Mount tests for 玩法融入正事第七批:
// WebSearchScoutBar, SelectionVerifyBar, CargoAuditBar, ToolboxCraftBar,
// MissionDebriefBar, VoyageLogBar, and Taste integration.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const clipboard = vi.hoisted(() => ({ copyToClipboard: vi.fn<[string], Promise<boolean>>(async () => true) }));
vi.mock('$lib/utils/clipboard', () => ({
	copyToClipboard: clipboard.copyToClipboard
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: { 'coin.in': 500 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 })),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s),
	getRunnerVoyages: vi.fn(async () => ({ voyages: [], later: {} }))
}));
vi.mock('$lib/apis/hermes', async (original) => ({
	...((await original()) as object),
	getOrbitState: hermesApi.getOrbitState,
	saveOrbitState: hermesApi.saveOrbitState,
	getRunnerVoyages: hermesApi.getRunnerVoyages
}));
vi.mock('$lib/apis/image-studio', async (original) => ({
	...((await original()) as object),
	getImageTaste: vi.fn(async () => ({ themes: [] }))
}));

const sleep = (ms = 35) => new Promise((r) => setTimeout(r, ms));

let stores: typeof import('$lib/stores');
let saveMod: typeof import('./save');
let craftMod: typeof import('./toolbox-craft');
let WebSearchScoutBar: ComponentType;
let SelectionVerifyBar: ComponentType;
let CargoAuditBar: ComponentType;
let ToolboxCraftBar: ComponentType;
let MissionDebriefBar: ComponentType;
let VoyageLogBar: ComponentType;
let Taste: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	saveMod = await import('./save');
	craftMod = await import('./toolbox-craft');
	WebSearchScoutBar = (await import('./WebSearchScoutBar.svelte')).default;
	SelectionVerifyBar = (await import('./SelectionVerifyBar.svelte')).default;
	CargoAuditBar = (await import('./CargoAuditBar.svelte')).default;
	ToolboxCraftBar = (await import('./ToolboxCraftBar.svelte')).default;
	MissionDebriefBar = (await import('./MissionDebriefBar.svelte')).default;
	VoyageLogBar = (await import('./VoyageLogBar.svelte')).default;
	Taste = (await import('./Taste.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	for (const kind of ['cargo-audit-bar', 'toolbox-craft-bar', 'voyage-log-bar']) localStorage.setItem(`halo.play.open.${kind}`, '1');
	localStorage.token = 'tok';
	stores.user.set({ id: 'batch7-u', role: 'admin', name: 'Tester' } as never);
	stores.settings.set({ playLayer: true } as never);
	stores.config.set({ features: { enable_agent_teams: true, enable_image_generation: true } } as never);
	stores.models.set([{ id: 'm-gpt', name: 'GPT-5' }] as never);
	saveMod.save.set({ n: { 'coin.in': 500 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });
	craftMod.latestCompressSignal.set(null);
	nav.goto.mockReset();
	clipboard.copyToClipboard.mockClear();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as unknown as T;
/** what was put into the message box of the chat */
let filled: string[] = [];
const onFill = (e: Event) => filled.push((e as CustomEvent).detail.prompt);
beforeEach(() => {
	filled = [];
	window.addEventListener('chat:set-input', onFill);
});
afterEach(() => window.removeEventListener('chat:set-input', onFill));

describe('batch 7 mount tests', () => {
	it('WebSearchScoutBar grades sources, marks trust/doubt, copies followup, and claims coins', async () => {
		app = new WebSearchScoutBar({
			target: document.body,
			props: {
				query: 'Svelte 5 runes',
				urls: ['https://svelte.dev/docs/svelte/what-are-runes', 'https://example.org/post'],
				owner: 'batch7-u'
			}
		});
		await sleep();
		expect(q('[data-halo-web-scout]')?.textContent).toContain('1 条来自官方站');

		q<HTMLButtonElement>('[data-halo-ws-toggle]').click();
		await sleep(15);
		q<HTMLButtonElement>('[data-halo-ws-trust="svelte.dev"]').click();
		q<HTMLButtonElement>('[data-halo-ws-doubt="example.org"]').click();
		await sleep(15);

		q<HTMLButtonElement>('[data-halo-ws-copy]').click();
		await sleep(20);
		expect(filled).toHaveLength(1);
		expect(filled[0]).toContain('svelte.dev');
		expect(q('[data-halo-ws-done]')?.textContent).toContain('+30 星币');
	});

	it('SelectionVerifyBar keeps out of the way while checking, then stamps and copies a correction', async () => {
		app = new SelectionVerifyBar({
			target: document.body,
			props: {
				threadId: 'th-verify-1',
				quote: 'HTTP/3 基于 TCP',
				replyText: '',
				isVerify: true,
				busy: true,
				done: false,
				owner: 'batch7-u'
			}
		});
		await sleep();
		expect(q('[data-halo-selection-verify]')).toBeFalsy();

		app.$set({
			busy: false,
			done: true,
			replyText: '⚠️ **有出入**：HTTP/3 基于 QUIC（UDP）而非 TCP。'
		});
		await sleep(20);
		expect(q('[data-halo-sv-copy]')).toBeTruthy();

		q<HTMLButtonElement>('[data-halo-sv-stamp="bug"]').click();
		await sleep(15);
		expect(q('[data-halo-sv-done]')?.textContent).toContain('+35 星币');

		q<HTMLButtonElement>('[data-halo-sv-copy]').click();
		await sleep(15);
		expect(filled).toHaveLength(1);
		expect(filled[0]).toContain('HTTP/3 基于 TCP');
	});

	it('stays folded to one row until asked for, and remembers it', async () => {
		localStorage.removeItem('halo.play.open.cargo-audit-bar');
		app = new CargoAuditBar({
			target: document.body,
			props: { files: [{ id: 'f1', name: 'a.png', mime: 'image/png', size: 3_500_000, generated: true, favorite: false, created: 200 }], totalCount: 1, totalBytes: 3_500_000, owner: 'batch7-u' }
		});
		await sleep();
		expect(q('[data-halo-cargo-audit] .plb-note')).toBeFalsy();
		q<HTMLButtonElement>('[data-halo-play-fold]').click();
		await sleep(15);
		expect(q('[data-halo-cargo-audit] .plb-note')).toBeTruthy();
		expect(localStorage.getItem('halo.play.open.cargo-audit-bar')).toBe('1');
	});

	it('CargoAuditBar highlights large/duplicate/unstarred files and triggers explicit callbacks', async () => {
		const onSelectFiles = vi.fn();
		const onStarFiles = vi.fn();
		app = new CargoAuditBar({
			target: document.body,
			props: {
				files: [
					{ id: 'f1', name: 'hero.png', mime: 'image/png', size: 3_500_000, generated: true, favorite: false, created: 200 },
					{ id: 'f2', name: 'hero.png', mime: 'image/png', size: 120_000, generated: false, favorite: false, created: 100 }
				],
				totalCount: 2,
				totalBytes: 3_620_000,
				owner: 'batch7-u',
				onSelectFiles,
				onStarFiles
			}
		});
		await sleep();
		expect(q('[data-halo-cargo-audit]')?.textContent).toContain('有盘点线索');

		q<HTMLButtonElement>('[data-halo-ca-large]').click();
		await sleep(15);
		expect(onSelectFiles).toHaveBeenCalledTimes(1);
		// looking is not tidying
		expect(q('[data-halo-ca-done]')).toBeFalsy();
		q<HTMLButtonElement>('[data-halo-ca-star]').click();
		await sleep(15);
		expect(onStarFiles).toHaveBeenCalledWith(['f1']);
		expect(q('[data-halo-ca-done]')?.textContent).toContain('+35 星币');
	});

	it('ToolboxCraftBar lights a badge by itself once something came out of a tool, and keeps a line', async () => {
		const shared = await import('$lib/components/toolbox/shared');
		shared.enterTool('image');
		craftMod.publishCompressBatch(2, 1_000_000, 350_000);
		app = new ToolboxCraftBar({
			target: document.body,
			props: { tool: 'image', owner: 'batch7-u' }
		});
		await sleep();
		expect(q('[data-halo-tc-compress]')?.textContent).toContain('超轻量化大师');

		// looking at a tool is no result
		expect(q('[data-halo-tc-done]')).toBeFalsy();
		shared.madeResult();
		await sleep(15);
		expect(q('[data-halo-tc-done]')?.textContent).toContain('+30 星币');
		expect(q('[data-halo-tc-fuel]')?.textContent).toContain('635 KB');

		// the same files through three tools: a line to keep
		shared.handFiles('image', 'watermark', []);
		shared.enterTool('watermark');
		app.$set({ tool: 'watermark' });
		await sleep(15);
		expect(q('[data-halo-tc-trail]')?.textContent).toContain('图片压缩 → 图片水印');
		expect(q('[data-halo-tc-keep]')).toBeFalsy();
		shared.handFiles('watermark', 'stitch', []);
		shared.enterTool('stitch');
		app.$set({ tool: 'stitch' });
		await sleep(15);
		q<HTMLButtonElement>('[data-halo-tc-keep]').click();
		await sleep(15);
		expect(q('[data-halo-tc-trail]')?.textContent).toContain('已存成流水线');

		// another tool lights up its badge the same way; coming without files ends the way
		shared.enterTool('qr');
		app.$set({ tool: 'qr' });
		await sleep(15);
		expect(q('[data-halo-tc-trail]')).toBeFalsy();
		shared.madeResult();
		await sleep(15);
		expect(q('[data-halo-tc-done]')?.textContent).toContain('+30 星币');

		// Index view shows codex chips with lit tools
		app.$set({ tool: null });
		await sleep(15);
		expect(q('[data-halo-tc-badge="image"]')?.className).toContain('is-lit');
		expect(q('[data-halo-tc-badge="qr"]')?.className).toContain('is-lit');
		expect(q('[data-halo-tc-badge="stitch"]')?.className).not.toContain('is-lit');
		q('[data-halo-tc-line="image-watermark-stitch"]').querySelector('button')!.click();
		expect(nav.goto).toHaveBeenCalledWith('/workspace/toolbox?tool=image');
		expect(shared.plannedStop(['image', 'watermark', 'stitch'], [], 'image')).toBe('watermark');
		expect(shared.plannedStop(['image', 'watermark', 'stitch'], ['image', 'watermark'], 'watermark')).toBe('stitch');
		expect(shared.plannedStop(['image', 'watermark', 'stitch'], ['image', 'stitch'], 'stitch')).toBe('');
		shared.enterTool('');
	});

	it('MissionDebriefBar grades mission, picks MVP, copies unmet followups, and signs off', async () => {
		app = new MissionDebriefBar({
			target: document.body,
			props: {
				input: {
					teamId: 'team-99',
					title: '星港第七批',
					phase: 'completed',
					done: 3,
					total: 3,
					tookSec: 300,
					acceptanceVerdict: 'partial',
					acceptanceItems: [
						{ text: '功能可用', result: 'pass' },
						{ text: '补充边界用例', result: 'fail' }
					],
					deployStatus: 'succeeded',
					runners: ['Claude', 'Codex'],
					crewNames: ['主程', '测试']
				},
				owner: 'batch7-u'
			}
		});
		await sleep();
		expect(q('[data-halo-mission-debrief]')?.getAttribute('data-halo-mission-debrief')).toBe('B');

		q<HTMLButtonElement>('[data-halo-md-mvp="主程"]').click();
		q<HTMLButtonElement>('[data-halo-md-copy]').click();
		await sleep(15);
		expect(nav.goto).toHaveBeenCalledWith('/teams/team-99');
		const { leadNote, takeNote } = await import('$lib/utils/prefill');
		expect(takeNote(leadNote, 'another')).toBe('');
		expect(takeNote(leadNote, 'team-99')).toContain('补充边界用例');
		expect(takeNote(leadNote, 'team-99')).toBe('');

		q<HTMLButtonElement>('[data-halo-md-claim]').click();
		await sleep(15);
		expect(q('[data-halo-md-done]')?.textContent).toContain('+45 星币');
	});

	it('VoyageLogBar surfaces waypoints, jumps, starts excerpt, and archives logbook', async () => {
		const onJump = vi.fn();
		const onStartExcerpt = vi.fn();
		app = new VoyageLogBar({
			target: document.body,
			props: {
				chatId: 'c-42',
				rows: [
					{ id: 'u1', role: 'user', text: '排查线上 502' },
					{ id: 'r1', role: 'assistant', text: '已修复', report: '502 修复报告' },
					{ id: 'a2', role: 'assistant', text: '```bash\nnginx -t\n```' + '说明'.repeat(80) }
				],
				owner: 'batch7-u',
				onJump,
				onStartExcerpt
			}
		});
		await sleep();
		q<HTMLButtonElement>('[data-halo-vl-wp="report"]').click();
		expect(onJump).toHaveBeenCalledWith('r1');
		await sleep(15);
		expect(q('[data-halo-vl-done]')?.textContent).toContain('+30 星币');

		q<HTMLButtonElement>('[data-halo-vl-excerpt]').click();
		expect(onStartExcerpt).toHaveBeenCalledTimes(1);
	});

	it('Taste renders all 6 batch 7 ops stats and play cards', async () => {
		saveMod.save.set({
			n: {
				'coin.in': 800,
				'perk.source': 2,
				'source.trusted': 4,
				'source.doubted': 1,
				'perk.verify': 3,
				'verify.bugs': 1,
				'perk.cargo': 2,
				'cargo.touched': 9,
				'perk.craft': 4,
				'craft.saved_kb': 512,
				'perk.debrief': 2,
				'debrief.s': 1,
				'perk.logbook': 2,
				'logbook.jumps': 5
			},
			lo: {},
			own: ['tb.image', 'tb.qr'],
			day: {},
			pref: {},
			doc: {},
			at: 0
		});
		app = new Taste({ target: document.body, props: { leave: vi.fn() } });
		await sleep();
		const ops = q('[data-halo-taste-played]')?.textContent || '';
		expect(ops).toContain('联网信源雷达');
		expect(ops).toContain('选句证物官');
		expect(ops).toContain('星港货舱盘点');
		expect(ops).toContain('星港维修工坊');
		expect(ops).toContain('远征结案授勋');
		expect(ops).toContain('航线黑匣子');
		for (const id of [
			'web-scout',
			'selection-verify',
			'cargo-audit',
			'toolbox-craft',
			'mission-debrief',
			'voyage-log'
		]) {
			expect(q(`[data-halo-play="${id}"]`)).toBeTruthy();
		}
	});
});
