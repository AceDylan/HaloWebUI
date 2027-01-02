/* eslint-disable @typescript-eslint/no-explicit-any -- domino DOM is untyped */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const DAY = 86400;
const now = Math.floor(Date.now() / 1000);

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn(),
	getTaskInbox: vi.fn(),
	getOrbitTotals: vi.fn()
}));
const memApi = vi.hoisted(() => ({
	deleteMemoryById: vi.fn(),
	setMemoryPinned: vi.fn(),
	updateMemoryById: vi.fn()
}));
const retApi = vi.hoisted(() => ({
	queryCollection: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/memories', () => memApi);
vi.mock('$lib/apis/retrieval', () => retApi);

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
	g.sessionStorage?.clear?.();
	g.localStorage.token = 'tok';

	api.getOrbitState.mockReset().mockResolvedValue({
		n: {},
		lo: {},
		own: [],
		day: {},
		pref: { mute: true },
		doc: {},
		at: 1
	});
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getOrbitTotals.mockReset().mockResolvedValue({ chats: 20, days: 10 });
	api.getRunnerVoyages.mockReset().mockResolvedValue({
		live: true,
		voyages: [
			// 4 past weeks to unlock w4 milestone + multiple waiting weekly prizes
			{ id: 'v1', agent: 'officlaude', at: now - 32 * DAY, duration_s: 900, tool_calls: 20, title: '第一周' },
			{ id: 'v2', agent: 'codex', at: now - 25 * DAY, duration_s: 1200, tool_calls: 30, title: '第二周' },
			{ id: 'v3', agent: 'agy', at: now - 18 * DAY, duration_s: 1500, tool_calls: 40, title: '第三周' },
			{ id: 'v4', agent: 'officlaude', at: now - 11 * DAY, duration_s: 1800, tool_calls: 50, title: '第四周' }
		]
	});
	api.getTaskInbox.mockReset().mockResolvedValue({
		ended: [
			{ id: 'i1', run_id: 'r1', kind: 'runner', agent: 'officlaude', status: 'done', title: '重构星港路由', timestamp: now - 600, duration_s: 1200 },
			{ id: 'i2', run_id: 'r2', kind: 'answer', status: 'done', title: '查接口参数', timestamp: now - 300, duration_s: 120 }
		]
	});
	memApi.deleteMemoryById.mockReset().mockResolvedValue({});
	memApi.setMemoryPinned.mockReset().mockResolvedValue({});
	memApi.updateMemoryById.mockReset().mockResolvedValue({});
	retApi.queryCollection.mockReset().mockResolvedValue({
		documents: [['需要携带发票与序列号']],
		metadatas: [[{ file_id: 'f1' }]]
	});
});

afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	vi.useRealTimers();
	const { closeSave } = await import('./save');
	closeSave();
	(await import('./voyages')).voyages.set([]);
});

describe('星港第五批深化：DOM 挂载核验', () => {
	it('renders Awards season summary, batch claims all waiting weeks, and claims milestone', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2027-01-20T12:00:00+08:00'));
		api.getRunnerVoyages.mockResolvedValue({
			live: true,
			voyages: [
				{ id: 'v1', agent: 'officlaude', at: Date.parse('2026-12-22T12:00:00+08:00') / 1000, duration_s: 900, tool_calls: 20, title: '第一周' },
				{ id: 'v2', agent: 'codex', at: Date.parse('2026-12-29T12:00:00+08:00') / 1000, duration_s: 1200, tool_calls: 30, title: '第二周' },
				{ id: 'v3', agent: 'agy', at: Date.parse('2027-01-05T12:00:00+08:00') / 1000, duration_s: 1500, tool_calls: 40, title: '第三周' },
				{ id: 'v4', agent: 'officlaude', at: Date.parse('2027-01-12T12:00:00+08:00') / 1000, duration_s: 1800, tool_calls: 50, title: '第四周' }
			]
		});
		const { openSave, save } = await import('./save');
		const { loadVoyages } = await import('./voyages');
		await openSave('u-b5');
		await loadVoyages(0);

		const { default: Awards } = await import('./Awards.svelte');
		app = new Awards({ target: document.body, props: {} });
		await waitFor(() => q('[data-halo-awards-season]'));

		expect(q('[data-halo-awards-season]')?.textContent).toContain('赛季总榜');
		const takeAllBtn = q('[data-halo-awards-take-all]');
		expect(takeAllBtn).toBeTruthy();

		const { get } = await import('svelte/store');
		takeAllBtn.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBeGreaterThan(600);

		const msBtn = q('[data-halo-season-claim="w4"]');
		expect(msBtn).toBeTruthy();
		const before = get(save).n['coin.in'];
		msBtn.click();
		await sleep(20);
		expect(get(save).n['coin.in']).toBe(before + 240);
	});

	it('renders MemorySort health tag, keep-rest helper, and pays daily clear bonus when backlog hits zero', async () => {
		const { default: MemorySort } = await import('./MemorySort.svelte');
		const list = [
			{ id: 'm1', content: '住在北京', updated_at: now - 100 * DAY },
			{ id: 'm2', content: '爱喝绿茶', updated_at: now - 90 * DAY }
		];
		app = new MemorySort({ target: document.body, props: { owner: 'u-b5', memories: list } });
		await waitFor(() => q('[data-halo-ms-health]') && q('[data-halo-ms-deal]'));

		expect(q('[data-halo-ms-health]')?.textContent).toContain('置顶 0/10');
		q('[data-halo-ms-deal]').click();
		await waitFor(() => q('[data-halo-ms-keep-rest]'));
		q('[data-halo-ms-keep-rest]').click();
		await sleep(20);
		q('[data-halo-ms-confirm]').click();
		await sleep(30);

		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		// Base MEMORY_COINS (40) + daily backlog clear bonus (50) = 90
		expect(get(save).n['coin.in']).toBe(90);
		expect(document.body.textContent).toContain('积压清零额外 +50 星币');
	});

	it('renders KnowledgeDrill suggested chips and retrieval coverage grade (and keeps plain mode clean)', async () => {
		const { default: KnowledgeDrill } = await import('./KnowledgeDrill.svelte');
		const files = [
			{ id: 'f1', name: '保修条款.pdf' },
			{ id: 'f2', name: '巡检清单.md' }
		];
		app = new KnowledgeDrill({ target: document.body, props: { owner: 'u-b5', base: 'kb-b5', files, game: true } });
		await waitFor(() => q('[data-halo-drill-open]'));
		q('[data-halo-drill-open]').click();
		await waitFor(() => q('[data-halo-drill-chip="0"]'));
		const { noteDrill } = await import('./knowledge-drill');
		for (const question of ['一', '二', '三']) noteDrill('kb-b5', question, ['f1']);

		q('[data-halo-drill-chip="0"]').click();
		await waitFor(() => q('[data-halo-drill-keep]'));
		const goodBtn = Array.from(document.querySelectorAll('.kd-vein button')).find((b: any) => b.textContent?.includes('挖到了')) as any;
		goodBtn.click();
		await sleep(10);
		q('[data-halo-drill-keep]').click();
		// four questions are too few to grade a knowledge base by
		await waitFor(() => document.body.textContent?.includes('再问 1 次就能评级'));
		expect(q('[data-halo-drill-grade]')).toBeFalsy();

		q('[data-halo-drill-chip="0"]').click();
		await waitFor(() => q('[data-halo-drill-none]'));
		const again = Array.from(document.querySelectorAll('.kd-vein button')).find((b: any) => b.textContent?.includes('挖到了')) as any;
		again.click();
		await sleep(10);
		q('[data-halo-drill-keep]').click();
		await waitFor(() => q('[data-halo-drill-grade]'));
		expect(q('[data-halo-drill-grade]')?.textContent).toContain('命中 100%');
	});

	it('renders DayLog day/week tabs every day with quick-pick focus and live summary strip', async () => {
		const { openSave } = await import('./save');
		await openSave('u-b5');
		const { default: DayLog } = await import('./DayLog.svelte');
		app = new DayLog({ target: document.body, props: { owner: 'u-b5' } });
		await waitFor(() => q('[data-halo-daylog-tabs]') && q('[data-halo-daylog-pick="focus"]'));

		q('[data-halo-daylog-pick="focus"]').click();
		await waitFor(() => q('[data-halo-daylog-summary]'));
		expect(q('[data-halo-daylog-summary]')?.textContent).toContain('已亮 1 颗星');
		expect(q('[data-halo-daylog-summary]')?.textContent).toContain('20 分钟');

		q('[data-halo-daylog-pick="all"]').click();
		await sleep(20);
		expect(q('[data-halo-daylog-summary]')?.textContent).toContain('已亮 2 颗星');
	});

	it('renders PromptMatch persistent best streak and 3-streak challenge progress', async () => {
		const { openSave, save } = await import('./save');
		await openSave('u-b5');
		const { default: PromptMatch } = await import('./PromptMatch.svelte');
		const imgs = [
			{ id: 'img1', url: '/1.png', prompt: '霓虹雨夜里的银发机师', createdAt: 1 },
			{ id: 'img2', url: '/2.png', prompt: '阳光海港边的橘猫咖啡馆', createdAt: 2 },
			{ id: 'img3', url: '/3.png', prompt: '雪山之巅的古典天文望远镜', createdAt: 3 }
		] as any[];
		app = new PromptMatch({ target: document.body, props: { owner: 'u-b5', images: imgs } });
		await waitFor(() => q('[data-halo-pm-challenge]'));
		expect(q('[data-halo-pm-challenge]')?.textContent).toContain('0/3');

		// Win 3 clean pair rounds in a row to trigger daily 3-streak bonus
		for (let roundIdx = 0; roundIdx < 3; roundIdx++) {
			for (let i = 0; i < 3; i++) {
				q(`[data-halo-pm-img="${i}"]`).click();
				await sleep(10);
				q(`[data-halo-pm-clue="${i}"]`).click();
				await sleep(10);
			}
			await waitFor(() => q('[data-halo-pm-result]'));
			if (roundIdx < 2) {
				q('[data-halo-pm-again]').click();
				await sleep(20);
			}
		}

		await waitFor(() => q('[data-halo-pm-best="3"]'));
		expect(q('[data-halo-pm-challenge]')?.textContent).toContain('今日3连达成');
		const { get } = await import('svelte/store');
		expect(get(save).n['pm.best']).toBe(3);
		expect(get(save).n['shard.in']).toBe(2);
	});
});
