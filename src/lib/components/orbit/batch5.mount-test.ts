// Mount tests for 玩法融入正事第五批:
// AutoTower, ShipInspectBar, CronFleetBar, QuoteCatchBar, VideoClapper, DigestScout, and Taste.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const clipboard = vi.hoisted(() => ({ copyToClipboard: vi.fn<[string], Promise<boolean>>(async () => true) }));
vi.mock('$lib/utils', async (original) => ({
	...((await original()) as object),
	copyToClipboard: clipboard.copyToClipboard
}));
vi.mock('$lib/utils/clipboard', async (original) => ({
	...((await original()) as object),
	copyToClipboard: clipboard.copyToClipboard
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: { 'coin.in': 300 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 })),
	saveOrbitState: vi.fn(async (_t: string, s: unknown) => s),
	hermesJobAction: vi.fn(async (_t: string, _id: string, _action: string) => ({})),
	getRunnerVoyages: vi.fn(async () => ({ voyages: [], later: {} }))
}));
vi.mock('$lib/apis/hermes', async (original) => ({
	...((await original()) as object),
	getOrbitState: hermesApi.getOrbitState,
	saveOrbitState: hermesApi.saveOrbitState,
	hermesJobAction: hermesApi.hermesJobAction,
	getRunnerVoyages: hermesApi.getRunnerVoyages
}));
vi.mock('$lib/apis/image-studio', async (original) => ({
	...((await original()) as object),
	getImageTaste: vi.fn(async () => ({ themes: [] }))
}));

const autoApi = vi.hoisted(() => ({ correctAutoRoute: vi.fn() }));
vi.mock('$lib/apis/auto', async (original) => ({ ...((await original()) as object), correctAutoRoute: autoApi.correctAutoRoute }));

const sleep = (ms = 35) => new Promise((r) => setTimeout(r, ms));

let stores: typeof import('$lib/stores');
let saveMod: typeof import('./save');
let AutoTower: ComponentType;
let ShipInspectBar: ComponentType;
let CronFleetBar: ComponentType;
let QuoteCatchBar: ComponentType;
let VideoClapper: ComponentType;
let DigestScout: ComponentType;
let Taste: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	saveMod = await import('./save');
	AutoTower = (await import('./AutoTower.svelte')).default;
	ShipInspectBar = (await import('./ShipInspectBar.svelte')).default;
	CronFleetBar = (await import('./CronFleetBar.svelte')).default;
	QuoteCatchBar = (await import('./QuoteCatchBar.svelte')).default;
	VideoClapper = (await import('./VideoClapper.svelte')).default;
	DigestScout = (await import('./DigestScout.svelte')).default;
	Taste = (await import('./Taste.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	localStorage.token = 'tok';
	stores.user.set({ id: 'batch5-u', role: 'admin', name: 'Tester' } as never);
	stores.settings.set({ playLayer: true } as never);
	stores.config.set({ features: { enable_agent_teams: true, enable_image_generation: true } } as never);
	stores.models.set([{ id: 'm-gpt', name: 'GPT-5' }] as never);
	saveMod.save.set({ n: { 'coin.in': 300 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });
	nav.goto.mockReset();
	clipboard.copyToClipboard.mockClear();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('AutoTower mount', () => {
	it('lets user guess while routing, reveals hit on dispatch, and accepts fit rating', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new AutoTower({
			target,
			props: { routeId: 'auto-r1', status: 'routing', mode: null, owner: 'batch5-u' }
		});
		await sleep();

		const guessBtn = target.querySelector('[data-halo-tower-guess="answer"]') as HTMLButtonElement;
		expect(guessBtn).toBeTruthy();
		guessBtn.click();
		await sleep();

		app.$set({ status: 'dispatched', mode: 'answer' });
		await sleep();

		expect(target.querySelector('[data-halo-tower-reveal="hit"]')?.textContent).toContain('塔台默契命中');
		const rateBtn = target.querySelector('[data-halo-tower-rate="fit"]') as HTMLButtonElement;
		expect(rateBtn).toBeTruthy();
		rateBtn.click();
		await sleep();
		expect(target.querySelector('[data-halo-tower-rated="fit"]')).toBeTruthy();
	});
	it('gives a wrong one to the right mode at once, and links to what that makes of it', async () => {
		autoApi.correctAutoRoute.mockReset().mockResolvedValue({ id: 'auto-r3' });
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new AutoTower({ target, props: { routeId: 'auto-r2', status: 'dispatched', mode: 'answer', owner: 'batch5-u' } });
		await sleep();
		(target.querySelector('[data-halo-tower-rate="miss"]') as HTMLButtonElement).click();
		await sleep();
		expect(autoApi.correctAutoRoute).not.toHaveBeenCalled();
		expect(target.querySelector('[data-halo-tower-move="answer"]')).toBeFalsy();
		(target.querySelector('[data-halo-tower-move="discuss"]') as HTMLButtonElement).click();
		await sleep();
		expect(autoApi.correctAutoRoute).toHaveBeenCalledWith('tok', 'auto-r2', 'discuss');
		expect(target.querySelector('[data-halo-tower-moved="discuss"]')).toBeTruthy();
		expect(target.querySelector('a')?.getAttribute('href')).toBe('/auto?request=auto-r3');
	});
});

describe('ShipInspectBar mount', () => {
	it('sorts high-risk files first, stamps pass/flag, copies rework list, and settles reward', async () => {
		const onInspectFile = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new ShipInspectBar({
			target,
			props: {
				teamId: 'team-b5',
				projectName: 'HaloWebUI',
				branch: 'team/b5',
				owner: 'batch5-u',
				onInspectFile,
				files: [
					{ path: 'README.md', added: 5, removed: 0 },
					{ path: 'backend/open_webui/routers/auths.py', added: 22, removed: 4 },
					{ path: 'src/lib/utils/demo.ts', added: 18, removed: 2 }
				]
			}
		});
		await sleep();

		expect(target.querySelector('[data-halo-inspect-high]')?.textContent).toContain('1 重点舱');
		(target.querySelector('[data-halo-inspect-toggle]') as HTMLButtonElement).click();
		await sleep();

		(target.querySelector('[data-halo-inspect-flag="backend/open_webui/routers/auths.py"]') as HTMLButtonElement).click();
		(target.querySelector('[data-halo-inspect-pass="src/lib/utils/demo.ts"]') as HTMLButtonElement).click();
		(target.querySelector('[data-halo-inspect-pass="README.md"]') as HTMLButtonElement).click();
		await sleep();

		const copyBtn = target.querySelector('[data-halo-inspect-copy]') as HTMLButtonElement;
		expect(copyBtn).toBeTruthy();
		copyBtn.click();
		await sleep();
		expect(clipboard.copyToClipboard).toHaveBeenCalled();

		const claimBtn = target.querySelector('[data-halo-inspect-claim]') as HTMLButtonElement;
		expect(claimBtn).toBeTruthy();
		claimBtn.click();
		await sleep();
		expect(target.querySelector('[data-halo-inspect-done]')).toBeTruthy();
	});
});

describe('CronFleetBar mount', () => {
	it('sends a failed one off again only after one more yes, and pays the rescue when it came home', async () => {
		const onHandoff = vi.fn();
		const onChanged = vi.fn();
		hermesApi.hermesJobAction.mockClear();
		const failed = { id: 'c2', name: '天气早报', enabled: true, state: 'active', deliver: 'local', last_status: 'error', last_error: 'HTTP 502', last_run_at: '2027-01-02T01:00:00Z', repeat: { completed: 4 } };
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new CronFleetBar({
			target,
			props: {
				owner: 'batch5-u',
				onHandoff,
				onChanged,
				jobs: [
					{ id: 'c1', name: '每日备份', enabled: true, state: 'active', last_status: 'ok', repeat: { completed: 20 } },
					failed
				]
			}
		});
		await sleep();

		expect(target.querySelector('[data-halo-cron-score]')?.textContent).toContain('50%');
		expect(target.querySelector('[data-halo-cron-alerts]')?.textContent).toContain('天气早报');

		(target.querySelector('[data-halo-cron-handoff]') as HTMLButtonElement).click();
		expect(onHandoff).toHaveBeenCalledTimes(1);
		expect(onHandoff.mock.calls[0][0]).toContain('天气早报');

		const again = () => target.querySelector('[data-halo-cron-do="c2:run"]') as HTMLButtonElement | null;
		again()!.click();
		await sleep();
		expect(hermesApi.hermesJobAction).not.toHaveBeenCalled();
		expect(target.textContent).toContain('只保存在 Hermes');
		again()!.click();
		await sleep();
		expect(hermesApi.hermesJobAction.mock.calls[0].slice(1)).toEqual(['c2', 'run']);
		expect(onChanged).toHaveBeenCalledTimes(1);
		expect(again()).toBeFalsy();
		expect(target.querySelector('[data-halo-cron-said]')?.textContent).toContain('+30 星币');

		app.$set({ jobs: [{ ...failed, last_status: 'ok', last_error: null, last_run_at: '2027-01-02T03:00:00Z' }] });
		await sleep();
		expect(target.querySelector('[data-halo-cron-said]')?.textContent).toContain('「天气早报」救回来了，救援奖 +40 星币');
	});
});

describe('QuoteCatchBar mount', () => {
	it('verifies pinned quotes against conclusion, awards coins, and populates unadopted follow-up', async () => {
		const onFollowup = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new QuoteCatchBar({
			target,
			props: {
				askId: 'ask-b5',
				owner: 'batch5-u',
				concluded: true,
				conclusionText: '推荐先采用 SQLite WAL 快照和只读备份方案，降低维护成本。',
				onFollowup,
				quotes: [
					{ turnId: 't1', seatId: 's1', seatLabel: 'Claude', round: 1, snippet: '用 SQLite WAL 快照和只读备份方案最稳妥', at: 1 },
					{ turnId: 't2', seatId: 's2', seatLabel: 'GPT', round: 1, snippet: '建议引入 Kubernetes 联邦集群与跨区多活架构', at: 2 }
				]
			}
		});
		await sleep();

		expect(target.querySelector('[data-halo-quote-result]')?.textContent).toContain('1 条在结论里');
		(target.querySelector('[data-halo-quote-claim]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-quote-done]')).toBeTruthy();

		(target.querySelector('[data-halo-quote-followup]') as HTMLButtonElement).click();
		expect(onFollowup).toHaveBeenCalledTimes(1);
		expect(onFollowup.mock.calls[0][0]).toContain('Kubernetes');
	});
});

describe('VideoClapper mount', () => {
	it('plants watchpoints while live, then judges checklist when done and copies revision brief', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new VideoClapper({
			target,
			props: {
				owner: 'batch5-u',
				live: true,
				task: { chatId: 'v-b5', title: '测试短片', state: 'running', maker: 'codex', round: 0, now: '正在剪辑合成' }
			}
		});
		await sleep();

		(target.querySelector('[data-halo-clapper-preset="sub"]') as HTMLButtonElement).click();
		(target.querySelector('[data-halo-clapper-preset="sync"]') as HTMLButtonElement).click();
		await sleep();

		app.$set({
			live: false,
			task: { chatId: 'v-b5', title: '测试短片', state: 'done', maker: 'codex', round: 0, now: '已完成' }
		});
		await sleep();

		(target.querySelector('[data-halo-clapper-ok="sub"]') as HTMLButtonElement).click();
		(target.querySelector('[data-halo-clapper-fix="sync"]') as HTMLButtonElement).click();
		await sleep();

		(target.querySelector('[data-halo-clapper-copy]') as HTMLButtonElement).click();
		await sleep();
		const { filmNote, takeNote } = await import('$lib/utils/prefill');
		expect(takeNote(filmNote, 'v-b5')).toBeTruthy();

		(target.querySelector('[data-halo-clapper-claim]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-clapper-done]')).toBeTruthy();
	});
});

describe('DigestScout mount', () => {
	it('renders live 4-stage decoder while running, then picks takeaways and hands off to chat', async () => {
		const onAskSelected = vi.fn();
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new DigestScout({
			target,
			props: {
				owner: 'batch5-u',
				onAskSelected,
				job: { id: 'dg-b5', status: 'running', step: '正在解析正文', url: 'https://example.com/post' }
			}
		});
		await sleep();

		expect(target.querySelector('[data-halo-scout-stage="1"]')).toBeTruthy();

		app.$set({
			job: {
				id: 'dg-b5',
				status: 'done',
				title: '架构复盘',
				url: 'https://example.com/post',
				text: '- 第一条关于增量同步与断点续传的要点总结\n- 第二条关于移动端折叠屏指针媒体查询的避坑经验'
			}
		});
		await sleep();

		(target.querySelector('[data-halo-scout-point="pt-0"]') as HTMLButtonElement).click();
		await sleep();

		(target.querySelector('[data-halo-scout-claim]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-scout-done]')).toBeTruthy();

		(target.querySelector('[data-halo-scout-ask]') as HTMLButtonElement).click();
		expect(onAskSelected).toHaveBeenCalledTimes(1);
		expect(onAskSelected.mock.calls[0][0]).toContain('增量同步');
	});
});

describe('Taste includes batch 5 dashboards & play entries', () => {
	it('renders tower profile, ops records, and all 6 new plays in 我的眼光', async () => {
		saveMod.save.set({
			n: {
				'tower.guess': 4,
				'tower.hit': 3,
				'tower.fit': 4,
				'tower.m.answer': 3,
				'perk.quote': 2,
				'quote.picks': 5,
				'quote.hits': 4,
				'perk.inspect': 1,
				'inspect.files': 6,
				'inspect.flagged': 2
			},
			lo: {},
			own: [],
			day: {},
			pref: {},
			doc: {},
			at: 0
		});
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new Taste({ target, props: { leave: vi.fn() } });
		await sleep();

		expect(target.querySelector('[data-halo-taste-tower]')?.textContent).toContain('75%');
		expect(target.querySelector('[data-halo-taste-played]')?.textContent).toContain('金句捕手');
		expect(target.querySelector('[data-halo-play="auto-tower"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-play="ship-inspect"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-play="cron-fleet"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-play="quote-catch"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-play="video-clapper"]')).toBeTruthy();
		expect(target.querySelector('[data-halo-play="digest-scout"]')).toBeTruthy();
	});
});
