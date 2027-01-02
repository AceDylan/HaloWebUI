/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn()
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
const promptsUse = vi.hoisted(() => ({
	getSaid: vi.fn(async () => []),
	markPromptUsed: vi.fn()
}));
const promptsApi = vi.hoisted(() => ({
	createNewPrompt: vi.fn(),
	deletePromptById: vi.fn()
}));
const autoApi = vi.hoisted(() => ({
	correctAutoRoute: vi.fn()
}));
const discussApi = vi.hoisted(() => ({
	keepDiscussionSide: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/apis/prompts/use', () => promptsUse);
vi.mock('$lib/apis/prompts', () => promptsApi);
vi.mock('$lib/apis/auto', () => autoApi);
vi.mock('$lib/apis/discussions', () => discussApi);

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
	nav.goto.mockReset();
	api.getOrbitState.mockReset().mockResolvedValue({
		n: { 'tower.guess': 2, 'tower.hit': 2, 'tw.best': 2, 'deck.draws': 4, 'deck.cast': 1, 'side.n': 4, 'side.moved': 2 },
		lo: {},
		own: ['tb.image', 'tb.pdf', 'tb.json', 'tb.qr'],
		day: {},
		pref: { mute: true, 'tw.run': 2 },
		doc: {},
		at: 1
	});
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({ live: true, voyages: [] });
});

afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	const { closeSave } = await import('./save');
	closeSave();
});

describe('星港第七批深化：DOM 挂载核验', () => {
	it('renders AutoTower streak badge while routing', async () => {
		const { default: AutoTower } = await import('./AutoTower.svelte');
		app = new AutoTower({
			target: document.body,
			props: { routeId: 'at-b7', status: 'routing', owner: 'u-b7' }
		});
		await waitFor(() => q('[data-halo-tower-streak="2"]'));
		expect(q('[data-halo-tower-streak="2"]')?.textContent).toContain('连中 ×2');
	});

	it('renders AssistantDexBar blind-roll spotlight card with chat link', async () => {
		const { openSave } = await import('./save');
		await openSave('u-b7');
		const { default: AssistantDexBar } = await import('./AssistantDexBar.svelte');
		app = new AssistantDexBar({
			target: document.body,
			props: {
				ready: true,
				rows: [
					{ id: 'm-lit', name: '主力助手' },
					{ id: 'm-new', name: '冷门宝藏助手' }
				],
				stats: { 'm-lit': { total_uses: 10, last_used_at: Math.floor(Date.now() / 1000) } } as any
			}
		});
		await waitFor(() => q('[data-halo-dex-roll]'));
		q('[data-halo-dex-roll]').click();
		await waitFor(() => q('[data-halo-dex-spotlight="m-new"]'));
		expect(q('[data-halo-dex-spotlight="m-new"]')?.textContent).toContain('冷门宝藏助手');
		expect(q('[data-halo-dex-spotlight="m-new"] a')?.getAttribute('href')).toContain('m-new');
	});

	it('renders ToolboxCraftBar milestone claim button and clickable index tool chips', async () => {
		const { TOOL_KEYS } = await import('./toolbox-craft');
		api.getOrbitState.mockResolvedValue({
			n: {},
			lo: {},
			own: TOOL_KEYS.slice(0, 4).map((k) => `tb.${k}`),
			day: {},
			pref: { mute: true },
			doc: {},
			at: 1
		});
		localStorage.setItem('halo.play.open.toolbox-craft-bar', '1');
		const { default: ToolboxCraftBar } = await import('./ToolboxCraftBar.svelte');
		app = new ToolboxCraftBar({ target: document.body, props: { tool: null, owner: 'u-b7' } });
		await waitFor(() => q('[data-halo-tc-milestone="m4"]'));

		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		q('[data-halo-tc-milestone="m4"]').click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(120);

		const badge = q(`[data-halo-tc-badge="${TOOL_KEYS[0]}"]`);
		badge.click();
		expect(nav.goto).toHaveBeenCalled();
	});

	it('renders PromptDeckBar 3-card chooser pack and mastery tag', async () => {
		const { default: PromptDeckBar } = await import('./PromptDeckBar.svelte');
		app = new PromptDeckBar({
			target: document.body,
			props: {
				owner: 'u-b7',
				prompts: [
					{ id: 'p1', name: '代码审查', command: '/rev', content: '审阅 {{code}}' },
					{ id: 'p2', name: '周报提炼', command: '/wk', content: '总结 {{week}}' },
					{ id: 'p3', name: '方案对比', command: '/cmp', content: '对比 {{a}}' }
				]
			}
		});
		await waitFor(() => q('[data-halo-pd-pack]') && q('[data-halo-pd-mastery]'));
		expect(q('[data-halo-pd-mastery]')?.textContent).toContain('出牌 4');

		q('[data-halo-pd-pack]').click();
		await waitFor(() => q('[data-halo-pd-slots]'));
		const slots = Array.from(document.querySelectorAll('[data-halo-pd-slot]')) as any[];
		expect(slots).toHaveLength(3);
		slots[0].click();
		await waitFor(() => q('[data-halo-pd-card]'));
		expect(q('[data-halo-pd-card]')).toBeTruthy();
	});

	it('renders DebateSide moderator match line and personal debate stance style', async () => {
		const { default: DebateSide } = await import('./DebateSide.svelte');
		app = new DebateSide({
			target: document.body,
			props: {
				owner: 'u-b7',
				chatId: 'dc-1',
				ask: {
					id: 'ask-1',
					mode: 'debate',
					status: 'done',
					seats: [
						{ id: 's1', label: 'Claude', role: '正方' },
						{ id: 's2', label: 'GPT', role: '反方' }
					],
					conclusion: { status: 'done', winner: 'pro' }
				} as any,
				note: { before: 'con', after: 'pro', by: 's1' } as any
			}
		});
		await waitFor(() => q('[data-halo-side-match]') && q('[data-halo-side-persona]'));
		expect(q('[data-halo-side-match]')?.textContent).toContain('与主持人英雄所见略同');
		expect(q('[data-halo-side-persona]')?.textContent).toContain('兼听则明派');
	});
});
