/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// Mount tests for deep HaloWebUI ↔ 星港 integrations:
// 1. Quiet mini live ticker inside games + in-place top-layer command approval (no game loss!)
// 2. Real-work fishing tides
// 3. Gallery album filter in 图库寻宝 & artwork extraction / resonance in 灵感炼金
// 4. Live duty & fault alert surfaces in 小队演武 / 星牌秘境 / 星际塔防
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const now = Date.now() / 1000;
const empty = () => ({
	n: {} as Record<string, number>,
	lo: {},
	own: [] as string[],
	day: {} as Record<string, Record<string, number>>,
	pref: { mute: true },
	doc: {} as Record<string, { v: string; at: number }>,
	at: 1
});

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn(),
	listHermesJobs: vi.fn(),
	getHermesJobExecutions: vi.fn(),
	getHermesJobOutputs: vi.fn(),
	getOrbitToday: vi.fn(),
	getOrbitTotals: vi.fn(),
	getOrbitCrew: vi.fn(),
	getOrbitCity: vi.fn(async () => null),
	getTaskInbox: vi.fn(),
	getTaskInboxAsk: vi.fn(),
	answerTaskInboxAsk: vi.fn()
}));
const studio = vi.hoisted(() => ({
	getImageStudioItemPage: vi.fn(),
	setGalleryFavorite: vi.fn(),
	getGalleryAlbums: vi.fn(),
	sortGalleryAlbums: vi.fn(),
	getImageTaste: vi.fn()
}));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/utils', () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const sleep = (ms = 25) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | null | undefined, timeoutMs = 4000): Promise<T> {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end) {
		const hit = fn();
		if (hit) return hit;
		await sleep(15);
	}
	throw new Error('waitFor timed out');
}
let app: any;
let closed = 0;
let real: ((name: string) => HTMLElement) | undefined;

const q = (sel: string) => document.querySelector(sel) as any;

async function openPanel(place: string, more: Record<string, unknown> = {}) {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u-int', role: 'admin' } as any);
	const { default: Panel } = await import('./Panel.svelte');
	app = new Panel({ target: document.body, props: { place, ...more } as any });
	closed = 0;
	app.$on('close', () => closed++);
	await sleep(45);
	return stores;
}

beforeEach(async () => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	g.requestAnimationFrame = (run: (t: number) => void) => setTimeout(() => run(performance.now()), 16);
	g.cancelAnimationFrame = clearTimeout;
	real ??= document.createElement.bind(document);
	(document as any).createElement = (name: string) => {
		const el = real!(name) as any;
		const put = (key: string, value: unknown) => Object.defineProperty(el, key, { configurable: true, writable: true, value });
		put('clientWidth', 720);
		put('clientHeight', 600);
		put('getBoundingClientRect', () => ({ left: 0, top: 0, width: 720, height: 600 }));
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

	const stores = await import('$lib/stores');
	stores.hermesBackgroundRuns.set([]);
	stores.hermesActiveRuns.set([]);
	stores.workActivity.set([]);

	const bridge = await import('./approval-bridge');
	bridge.orbitPanelOpen.set(false);
	bridge.orbitApproval.set(null);

	api.getOrbitState.mockReset().mockResolvedValue({ ...empty(), n: { 'coin.in': 500 } });
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({
		live: true,
		running: [],
		voyages: [{ id: 'v1', agent: 'officlaude', at: now - 120, title: '测试任务', duration_s: 360 }]
	});
	api.listHermesJobs.mockReset().mockResolvedValue([]);
	api.getHermesJobExecutions.mockReset().mockResolvedValue([]);
	api.getHermesJobOutputs.mockReset().mockResolvedValue([]);
	api.getTaskInbox.mockReset().mockResolvedValue({ attention: [], running: [], ended: [], source_status: {} });
	api.getTaskInboxAsk.mockReset().mockResolvedValue({ type: 'open' });
	api.answerTaskInboxAsk.mockReset().mockResolvedValue(undefined);
	api.getOrbitToday.mockReset().mockResolvedValue({ task: 1, draw: 1 });
	api.getOrbitTotals.mockReset().mockResolvedValue({ teams: 49, models: { 'gpt-chat': 20 } });
	api.getOrbitCrew.mockReset().mockResolvedValue({
		calls: {
			today: { 'gpt-chat': { n: 24, bad: 0, gone: 0, ms: 900, tokens: 0, cost: 0 } },
			week: { 'gpt-chat': { n: 120, bad: 1, gone: 0, ms: 900, tokens: 0, cost: 0 } },
			month: { 'gpt-chat': { n: 320, bad: 1, gone: 0, ms: 900, tokens: 0, cost: 0 } },
			days: [],
			hours: {},
			latest: {},
			running: [],
			feed: [],
			faults: [{ kind: 'limit', model: 'gpt-chat', channel: 'c1', n: 2, at: Math.floor(now) - 60 }],
			served: ['gpt-chat']
		},
		halo: { today: {}, week: {}, month: {}, rooms: {} }
	});
	studio.getGalleryAlbums.mockReset().mockResolvedValue({ albums: [], unsorted: 0 });
	studio.sortGalleryAlbums.mockReset().mockResolvedValue({ sorted: 0, left: 0 });
	studio.getImageTaste.mockReset().mockResolvedValue({ themes: [] });
	studio.getImageStudioItemPage.mockReset().mockResolvedValue({
		items: Array.from({ length: 14 }, (_, idx) => ({
			id: `img-${idx}`,
			kind: 'gallery',
			data: {
				url: `/${idx}.png`,
				prompt: idx % 2 === 0 ? `白狐少女 水墨 第${idx}幅` : `橘猫早餐店 第${idx}幅`,
				album: idx % 2 === 0 ? 'sword' : 'pets'
			},
			created_at: Math.floor(now) - idx * 10
		})),
		next: null
	});
	nav.goto.mockReset();
});

afterEach(async () => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
	const bridge = await import('./approval-bridge');
	bridge.orbitPanelOpen.set(false);
	bridge.orbitApproval.set(null);
});

describe('in-game mini task ticker and top-layer in-place command approval', () => {
	it('shows compact step ticker inside fishing and handles command approval without closing the game', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{
				run_id: 'r-live-1',
				agent: 'officlaude',
				chat_id: 'chat-7',
				started_at: now - 180,
				updated_at: now - 10,
				step: 19,
				last_activity: '正在跑定向单测'
			} as any
		]);

		await openPanel('fishing');

		// Quiet mini bar is visible inside a game with real step count (no percentage).
		const mini = q('[data-halo-port-mini]');
		expect(Boolean(mini)).toBe(true);
		expect(mini.textContent).toContain('第 19 步');
		expect(mini.textContent).not.toContain('%');

		// Tapping expands the detail drawer with last_activity.
		q('[data-halo-port-mini-toggle]').click();
		await sleep(20);
		expect(q('[data-halo-port-mini-list]')?.textContent).toContain('正在跑定向单测');

		// Real-work meteor tide badge also renders inside Fishing.
		expect(Boolean(q('[data-halo-fishing-tide="meteor"]'))).toBe(true);

		// Now a live Hermes command approval arrives while playing Fishing!
		const bridge = await import('./approval-bridge');
		const cb = vi.fn();
		const claimed = bridge.offerOrbitApproval(
			'chat-7',
			{
				request_id: 'req-top-1',
				run_id: 'h-1',
				chat_id: 'chat-7',
				title: '命令审批',
				command: 'git status',
				choices: ['once', 'deny'],
				timeout: 120,
				requested_at: Math.floor(Date.now() / 1000)
			},
			cb
		);
		expect(claimed).toBe(true);
		await sleep(30);

		const sheet = q('[data-halo-port-approval="req-top-1"]');
		expect(Boolean(sheet)).toBe(true);
		expect(q('[data-halo-port-approval-risk="low"]')?.textContent).toContain('绿牌');

		// Anti-accidental-click arming delay blocks clicks within the first 600ms.
		q('[data-halo-port-approval-choice="once"]').click();
		expect(cb).not.toHaveBeenCalled();

		// Can minimize to top bar and reopen without closing 星港.
		q('[data-halo-port-approval-minimize]').click();
		await sleep(20);
		expect(Boolean(q('[data-halo-port-approval="req-top-1"]'))).toBe(false);
		expect(Boolean(q('[data-halo-port-approve-here]'))).toBe(true);
		q('[data-halo-port-approve-here]').click();
		await sleep(640);

		q('[data-halo-port-approval-choice="once"]').click();
		await sleep(20);
		expect(cb).toHaveBeenCalledWith('once');
		expect(Boolean(q('[data-halo-port-approval="req-top-1"]'))).toBe(false);
		// 星港 stayed open on Fishing!
		expect(closed).toBe(0);
		expect(q('h2')?.textContent).toBe('星海垂钓');
	});
});

describe('gallery albums in Treasure and artwork extraction / resonance in Alchemy', () => {
	it('renders album filters in Treasure and gallery resonance + artwork card extraction in Alchemy', async () => {
		await openPanel('treasure');
		await sleep(30);
		expect(Boolean(q('[data-halo-treasure-albums]'))).toBe(true);
		expect(Boolean(q('[data-halo-treasure-album="sword"]'))).toBe(true);
		expect(Boolean(q('[data-halo-treasure-album="pets"]'))).toBe(true);

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('alchemy');
		await waitFor(() => q('[data-halo-alchemy-resonance]'));
		expect(Boolean(q('[data-halo-alchemy-resonance]'))).toBe(true);
		expect(Boolean(q('[data-halo-alchemy-from-gallery]'))).toBe(true);

		q('[data-halo-alchemy-from-gallery]').click();
		await sleep(20);
		expect(Boolean(q('[data-halo-alchemy-picker-next]'))).toBe(true);
		q('[data-halo-alchemy-picker-next]').click();
		await sleep(15);
		const firstThumb = q('[data-halo-alchemy-picker] .thumbs button');
		expect(Boolean(firstThumb)).toBe(true);
		firstThumb.click();
		await sleep(20);
		expect(Boolean(q('[data-halo-alchemy-extracted]'))).toBe(true);
	});
});

describe('in-place runner QUESTION: answering inside 星港 and live hall/voyage/cargo signals', () => {
	it('lets the user answer a pending runner QUESTION: inside Fishing without closing the game', async () => {
		api.getTaskInbox.mockResolvedValue({
			attention: [
				{
					id: 'runner-stat:run-q1',
					kind: 'runner',
					bucket: 'attention',
					title: '确认分支方案',
					status: 'waiting',
					status_label: '等你回答',
					summary: '需要确认分支名',
					agent: 'officlaude',
					timestamp: Math.floor(now),
					href: '/c/chat-q1'
				}
			],
			running: [],
			ended: [],
			source_status: {}
		});
		api.getTaskInboxAsk.mockResolvedValue({
			type: 'question',
			run_id: 'run-q1',
			runner: 'officlaude',
			question: 'QUESTION:\n1. 怎么处理？\n   - A. 保留（推荐）：稳妥\n   - B. 删除：省空间'
		});

		await openPanel('fishing');
		await sleep(50);

		const btn = q('[data-halo-port-answer-here="runner-stat:run-q1"]');
		expect(Boolean(btn)).toBe(true);
		btn.click();
		await sleep(30);

		expect(Boolean(q('[data-halo-port-ask="runner-stat:run-q1"]'))).toBe(true);
		expect(Boolean(q('[data-halo-port-ask-question]'))).toBe(true);

		const confirm = Array.from(document.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('确认并继续')
		) as HTMLButtonElement | undefined;
		expect(Boolean(confirm)).toBe(true);
		confirm!.click();
		await sleep(40);

		expect(api.answerTaskInboxAsk).toHaveBeenCalledWith(
			'tok',
			'runner-stat:run-q1',
			expect.objectContaining({ text: expect.stringContaining('保留') })
		);
		expect(Boolean(q('[data-halo-port-ask="runner-stat:run-q1"]'))).toBe(false);
		expect(closed).toBe(0);
		expect(q('h2')?.textContent).toBe('星海垂钓');
	});

	it('shows live signals on Port doors, Voyage live pilot boost, and Cargo troubleshoot link', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{ run_id: 'r-busy', agent: 'codex', chat_id: 'c-1', started_at: now - 30, updated_at: now - 5 } as any
		]);
		await openPanel('port');
		await sleep(50);
		const navText = q('nav.games')?.textContent ?? '';
		expect(navText).toContain('流星潮');
		expect(navText).toContain('故障首领待讨伐');
		expect(navText).toContain('网关警报待守');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('voyage');
		await sleep(40);
		expect(q('[data-halo-voyage-live]')?.textContent).toContain('射速 +');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		api.listHermesJobs.mockResolvedValue([
			{
				id: 'job-err',
				name: '夜间同步',
				schedule_display: '每天 02:00',
				repeat: { completed: 5 },
				enabled: true,
				state: 'scheduled',
				created_at: new Date(Date.now() - 86400_000).toISOString(),
				last_run_at: new Date(Date.now() - 3600_000).toISOString(),
				next_run_at: new Date(Date.now() + 3600_000).toISOString(),
				last_status: 'error'
			}
		]);
		await openPanel('cargo');
		const fixBtn = await waitFor(() => q('[data-halo-cargo-troubleshoot]'));
		expect(Boolean(fixBtn)).toBe(true);
		fixBtn.click();
		await sleep(20);
		expect(nav.goto).toHaveBeenCalledWith('/workspace/schedules');
	});
});

describe('live crew & gateway status inside Squad, Deck, and Tower', () => {
	it('surfaces real crew lead morale in Squad, live mate bonus in Deck, and gateway fault alert in Tower', async () => {
		await openPanel('squad');
		const sqLive = await waitFor(() => q('[data-halo-squad-live]'));
		expect(sqLive.textContent).toContain('Claude 班');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('deck');
		const dkLive = await waitFor(() => q('[data-halo-deck-live-mate]'));
		expect(Boolean(dkLive)).toBe(true);

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('tower');
		const twAlert = await waitFor(() => q('[data-halo-tower-alert="limit"]'));
		expect(twAlert.textContent).toContain('限流门神');
	});
});

describe('Wave 3: direct studio seedImage alchemy, multi-runner takeout tabs, Gate crew jump, and RaidStrip port entry', () => {
	it('opens Alchemy pre-seeded from a gallery image and switches between concurrent runner takeout orders in Diner', async () => {
		const onUse = vi.fn();
		await openPanel('alchemy', {
			onUse,
			seedImage: {
				id: 'seed-99',
				url: '/seed.png',
				prompt: '白狐少女站在雨夜霓虹街，水墨画风',
				model: 'gpt-image',
				size: '1024x1536',
				createdAt: Date.now(),
				album: 'sword'
			}
		});
		const extracted = await waitFor(() => q('[data-halo-alchemy-extracted]'));
		expect(extracted.textContent).toContain('仙侠剑客');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{ run_id: 'r-tk-1', agent: 'officlaude', chat_id: 'c-1', started_at: now - 60, updated_at: now - 5 } as any,
			{ run_id: 'r-tk-2', agent: 'codex', chat_id: 'c-2', started_at: now - 40, updated_at: now - 5 } as any
		]);
		await openPanel('diner');
		const tabs = await waitFor(() => q('[data-halo-takeout-tabs]'));
		const pickBtns = tabs.querySelectorAll('[data-halo-takeout-pick]') as NodeListOf<HTMLButtonElement>;
		expect(pickBtns.length).toBe(2);

		// Pack the first flight, then switch to the second flight and verify it is ready to pack.
		q('[data-halo-takeout-pack="kitchen"]').click();
		await sleep(25);
		expect(pickBtns[0].textContent).toContain('已装船');
		pickBtns[1].click();
		await sleep(25);
		expect(Boolean(q('[data-halo-takeout-pack="kitchen"]'))).toBe(true);
	});

	it('links Gate real fault bosses straight to 调度塔 and exposes 星港 entry on live RaidStrip', async () => {
		await openPanel('gate');
		const faultTab = await waitFor(() => q('[data-halo-gate-tab="fault"]') as HTMLButtonElement | null);
		faultTab.click();
		const crewJump = await waitFor(() => q('[data-halo-gate-crew="limit"]'));
		crewJump.click();
		await waitFor(() => q('h2')?.textContent === '调度塔');
		expect(q('h2')?.textContent).toBe('调度塔');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		const { default: RaidStrip } = await import('./RaidStrip.svelte');
		app = new RaidStrip({
			target: document.body,
			props: {
				teamId: 'team-live-1',
				owner: 'u-int',
				tasks: [{ id: 't1', title: '编写接口', member: 'Claude', runner: 'officlaude', attempts: 0, parents: [] } as any],
				states: new Map([['t1', { status: 'running', sub_status: 'running' }]]),
				phase: 'running',
				big: true,
				live: true
			}
		});
		await sleep(30);
		expect(Boolean(q('[data-halo-raid-port]'))).toBe(true);
	});
});

describe('Wave 4: Diner specialty showcase, Crew live boost summary & Tower link, and mini-bar bento jump', () => {
	it('opens the 12 takeout specialties showcase from TakeoutBar and shows live boosts in Crew', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{ run_id: 'r-w4-1', agent: 'officlaude', chat_id: 'c-1', started_at: now - 60, updated_at: now - 5, step: 8 } as any
		]);
		await openPanel('fishing');
		q('[data-halo-port-mini-toggle]').click();
		await sleep(20);
		const bentoJump = q('[data-halo-port-mini-bento="r-w4-1"]');
		expect(Boolean(bentoJump)).toBe(true);
		bentoJump.click();

		const colBtn = await waitFor(() => q('[data-halo-takeout-collection]') as HTMLButtonElement | null);
		colBtn.click();
		const showcase = await waitFor(() => q('[data-halo-diner-specialties]'));
		expect(showcase.children.length).toBe(12);

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('crew');
		const claudeCard = await waitFor(() => q('[data-halo-crew-hero="claude"]') as HTMLButtonElement | null);
		claudeCard.click();
		const boostLine = await waitFor(() => q('[data-halo-crew-boosts]'));
		expect(boostLine.textContent).toContain('远征射速 +');
		expect(boostLine.textContent).toContain('小队演武 +');

		// Faults section on 航线 tab offers a direct jump to 星际塔防.
		q('[data-halo-crew-sheet="claude"] .g-btn.is-gold')?.click();
		await sleep(15);
		q('[data-halo-crew-tab="line"]').click();
		const towerBtn = await waitFor(() => q('[data-halo-crew-tower]') as HTMLButtonElement | null);
		towerBtn.click();
		await waitFor(() => q('h2')?.textContent === '星际塔防');
		expect(q('h2')?.textContent).toBe('星际塔防');
	});
});

describe('Wave 5 gameplay upgrades: remix & near-secret in Alchemy, work night in Diner, tide chase in Fishing, work encounter in FlightExpedition', () => {
	it('shows remix button and near-secret clue in Alchemy, work night in Diner, and tide jump in Fishing', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{ run_id: 'r-w5-1', agent: 'officlaude', chat_id: 'c-1', started_at: now - 60, updated_at: now - 5, step: 12 } as any
		]);

		// 1) Alchemy remix & near-secret clue (who-2 is a starter card → triggers near secret cosmos!)
		await openPanel('alchemy');
		const who2Btn = await waitFor(
			() =>
				Array.from(document.querySelectorAll('.hand button.card')).find((b) =>
					b.textContent?.includes('小宇航员')
				) as HTMLButtonElement | undefined
		);
		who2Btn.click();
		await sleep(20);
		expect(Boolean(q('[data-halo-alchemy-remix]'))).toBe(true);
		expect(Boolean(q('[data-halo-alchemy-near="cosmos"]'))).toBe(true);
		q('[data-halo-alchemy-remix]').click();
		await sleep(20);
		expect(q('.slots button.slot')?.textContent).toContain('小宇航员');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		// 2) Diner work-triggered bonus night inside 开门营业 dialog
		await openPanel('diner');
		const openBtn = await waitFor(
			() =>
				Array.from(document.querySelectorAll('button')).find((b) =>
					b.textContent?.trim() === '开门营业'
				) as HTMLButtonElement | undefined
		);
		openBtn.click();
		const workNightBtn = await waitFor(() => q('[data-halo-diner-work-night="work-ship"]'));
		expect(workNightBtn.textContent).toContain('交单庆功夜');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		// 3) Fishing meteor tide chase jump to unlocked zone 2 (16 species caught)
		const { species } = await import('./fishing-data');
		const caught16 = Object.fromEntries(species.slice(0, 16).map((sp) => [`fish.${sp.id}`, 1]));
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'coin.in': 500, ...caught16 } });
		await openPanel('fishing');
		const jumpBtn = await waitFor(() => q('[data-halo-fishing-tide-jump="2"]') as HTMLButtonElement | null);
		expect(jumpBtn.textContent).toContain('长翅膀的罗盘');
		jumpBtn.click();
		await sleep(30);
		expect(q('[data-halo-fishing-tide="meteor"]')?.textContent).toContain('长翅膀的罗盘');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		// 4) FlightExpedition real work encounter shaped by lastActivity
		const { default: FlightExpedition } = await import('./FlightExpedition.svelte');
		app = new FlightExpedition({
			target: document.body,
			props: {
				runId: 'run-w5-exp',
				agent: 'officlaude',
				step: 14,
				lastActivity: '正在跑 vitest 挂载测试',
				open: true
			}
		});
		await sleep(25);
		expect(q('[data-halo-exp-work]')?.textContent).toContain('测试验证中');
		expect(document.body.textContent).toContain('靶场校炮');
	});
});

describe('Wave 6 gameplay upgrades: Observatory work look & touch preview, PromptMatch streak & Alchemy jump, PromptForgeBar composer/studio handoff, Squad live shop chips', () => {
	it('grants +1 observatory look on work days, shows sign, and previews collected constellation on tap', async () => {
		const { todayCounts } = await import('./today');
		const saveMod = await import('./save');
		todayCounts.set({ task: 1, draw: 1 });
		saveMod.save.set({ ...empty(), n: { 'sky.needle': 3 } });

		const { default: Scope } = await import('./Scope.svelte');
		app = new Scope({ target: document.body, props: { onClose: vi.fn() } });
		await sleep(25);

		expect(q('[data-halo-scope-bonus]')?.textContent).toContain('今日干活 +1 眼');
		expect(q('[data-halo-scope-look]')?.textContent).toContain('还有 2 次');

		// Tapping a collected constellation reveals its poetic line and sign without hover
		q('[data-halo-scope-star="needle"]').click();
		await sleep(20);
		expect(document.body.textContent).toContain('夜里缝东西的人留下的。');
		expect(q('[data-halo-scope-sign]')?.textContent).toContain('星象签：');

		// Clicking 看一眼 consumes 1 look and displays a sign
		q('[data-halo-scope-look]').click();
		await sleep(20);
		expect(q('[data-halo-scope-look]')?.textContent).toContain('还有 1 次');
		expect(Boolean(q('[data-halo-scope-sign]'))).toBe(true);
	});

	it('tracks PromptMatch clean-win streak and jumps from round end straight into Alchemy', async () => {
		await openPanel('treasure');
		await waitFor(() => q('[data-halo-prompt-match="pair"]'));
		for (let i = 0; i < 3; i++) {
			q(`[data-halo-pm-img="${i}"]`).click();
			await sleep(10);
			q(`[data-halo-pm-clue="${i}"]`).click();
			await sleep(10);
		}
		await waitFor(() => q('[data-halo-pm-streak="1"]'));
		expect(q('[data-halo-pm-streak="1"]')?.textContent).toContain('连胜 ×1');

		const alchemyBtn = await waitFor(() => q('[data-halo-pm-alchemy]') as HTMLButtonElement | null);
		alchemyBtn.click();
		await waitFor(() => q('[data-halo-alchemy-from-gallery]'));
		expect(Boolean(q('[data-halo-alchemy-from-gallery]'))).toBe(true);
	});

	it('fills chat composer without auto-sending and hands off to Image Studio from PromptForgeBar', async () => {
		localStorage.setItem('halo.play.open.prompt-forge-bar', '1');
		const dispatched: unknown[] = [];
		const onInput = (e: Event) => dispatched.push((e as CustomEvent).detail);
		window.addEventListener('chat:set-input', onInput);

		const { default: PromptForgeBar } = await import('./PromptForgeBar.svelte');
		app = new PromptForgeBar({
			target: document.body,
			props: { owner: 'u-int', messageId: 'img-w6', prompt: '星港夜景里的白猫', live: true }
		});
		await sleep(30);

		q('[data-halo-forge-card]').click();
		await sleep(20);
		q('[data-halo-forge-fill]').click();
		await sleep(20);

		expect(dispatched.length).toBe(1);
		expect((dispatched[0] as { prompt: string; before: boolean }).prompt).toContain('星港夜景里的白猫');
		expect((dispatched[0] as { before: boolean }).before).toBe(false);
		expect(Boolean(q('[data-halo-forge-done]'))).toBe(true);

		q('[data-halo-forge-studio]').click();
		await sleep(20);
		expect(nav.goto).toHaveBeenCalledWith('/workspace/images?tab=workbench');
		const { takeHandoff } = await import('$lib/utils/handoff');
		const handoff = takeHandoff(sessionStorage, 'studio', { ownerId: 'u-int' });
		expect(handoff?.text).toContain('星港夜景里的白猫');
		window.removeEventListener('chat:set-input', onInput);
	});

	it('surfaces live duty +pct chips on Squad roster and shop hire cards', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{ run_id: 'r-w6-c', agent: 'officlaude', chat_id: 'c1', started_at: now - 30 } as any,
			{ run_id: 'r-w6-x', agent: 'codex', chat_id: 'c2', started_at: now - 30 } as any,
			{ run_id: 'r-w6-a', agent: 'offiagy', chat_id: 'c3', started_at: now - 30 } as any
		]);
		await openPanel('squad');
		await waitFor(() => q('[data-halo-squad-roster-live]'));
		expect(q('[data-halo-squad-roster-live]')?.textContent).toContain('在岗 +8%');

		const startBtn = await waitFor(
			() =>
				Array.from(document.querySelectorAll('button')).find((b) =>
					b.textContent?.trim() === '新组一队'
				) as HTMLButtonElement | undefined
		);
		startBtn.click();
		const chip = await waitFor(() => q('[data-halo-squad-shop-live]'));
		expect(chip.textContent).toContain('+8%');
	});
});

describe('Wave 7 gameplay upgrades: AutoTower profile & switch handoff, AlbumShelf play jumps, Gate fault banner & live seat chips, FishTank shiny filter & feeding', () => {
	it('shows AutoTower accuracy while routing and hands off original question when user clicks 该换方式', async () => {
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'tower.guess': 4, 'tower.hit': 3 } });
		const { default: AutoTower } = await import('./AutoTower.svelte');
		app = new AutoTower({
			target: document.body,
			props: {
				routeId: 'auto-w7',
				status: 'routing',
				mode: null,
				question: '帮我对比两个部署方案的利弊',
				owner: 'u-int'
			}
		});
		await sleep(30);
		expect(q('[data-halo-tower-profile]')?.textContent).toContain('75%');

		app.$set({ status: 'dispatched', mode: 'answer' });
		await sleep(25);
		q('[data-halo-tower-rate="miss"]').click();
		await sleep(25);

		expect(q('[data-halo-tower-switch="answer"]')).toBeFalsy();
		const toDiscuss = q('[data-halo-tower-switch="discuss"]') as HTMLButtonElement;
		expect(toDiscuss).toBeTruthy();
		toDiscuss.click();
		await sleep(20);

		expect(nav.goto).toHaveBeenCalledWith('/discuss');
		const { takeHandoff } = await import('$lib/utils/handoff');
		const handoff = takeHandoff(sessionStorage, 'discuss', { ownerId: 'u-int' });
		expect(handoff?.text).toBe('帮我对比两个部署方案的利弊');
	});

	it('wires AlbumShelf opened album page directly to Alchemy and Treasure', async () => {
		studio.getGalleryAlbums.mockResolvedValue({
			albums: [{ id: 'sword', name: '仙侠剑客', count: 5, recent: [{ id: 'img-0', url: '/0.png' }] }],
			unsorted: 0
		});
		const onAlchemy = vi.fn();
		const onTreasure = vi.fn();
		const { default: AlbumShelf } = await import('./AlbumShelf.svelte');
		app = new AlbumShelf({
			target: document.body,
			props: {
				owner: 'u-int',
				picked: 'sword',
				onPreview: vi.fn(),
				onDraw: vi.fn(),
				onAlchemy,
				onTreasure
			}
		});
		const alcBtn = await waitFor(() => q('[data-halo-album-alchemy="sword"]') as HTMLButtonElement | null);
		const treBtn = await waitFor(() => q('[data-halo-album-treasure="sword"]') as HTMLButtonElement | null);
		alcBtn.click();
		treBtn.click();
		expect(onAlchemy).toHaveBeenCalledTimes(1);
		expect(onAlchemy.mock.calls[0][0]).toBe('img-0');
		expect(onTreasure).toHaveBeenCalledTimes(1);
	});

	it('surfaces real gateway fault banner on Gate road tab and live duty chips on brief seats', async () => {
		await openPanel('gate');
		const banner = await waitFor(() => q('[data-halo-gate-fault-banner="limit"]'));
		expect(banner.textContent).toContain('网关急报');

		q('[data-halo-gate-fault-jump]').click();
		await waitFor(() => q('[data-halo-gate-brief]'));
		expect(Boolean(q('[data-halo-gate-seat-live]'))).toBe(true);
	});

	it('supports FishTank shiny-only filter and once-daily coin feeding', async () => {
		const saveMod = await import('./save');
		const { species } = await import('./fishing-data');
		const first = species[0].id;
		const second = species[1].id;
		saveMod.save.set({
			...empty(),
			n: { 'coin.in': 500, [`fish.${first}`]: 2, [`shiny.${first}`]: 1, [`fish.${second}`]: 1 }
		});
		const { default: FishTank } = await import('./FishTank.svelte');
		app = new FishTank({ target: document.body, props: { zone: 0, onClose: vi.fn() } });
		await sleep(25);

		const shinyBtn = q('[data-halo-tank-shiny-only]') as HTMLButtonElement;
		expect(shinyBtn?.textContent).toContain('只看闪光 (1)');
		shinyBtn.click();
		await sleep(15);
		expect(shinyBtn.getAttribute('aria-pressed')).toBe('true');

		const feedBtn = q('[data-halo-tank-feed]') as HTMLButtonElement;
		expect(feedBtn?.textContent).toContain('+30');
		feedBtn.click();
		await sleep(20);
		expect(q('[data-halo-tank-note]')?.textContent).toContain('+30 星币');
		expect(q('[data-halo-tank-feed]')?.textContent?.trim()).toBe('撒星粮');
		const afterFirst = saveMod.coinsOf(saveMod.save ? (await import('svelte/store')).get(saveMod.save) : empty());
		expect(afterFirst).toBe(530);

		// Second feed does not pay coins again
		q('[data-halo-tank-feed]').click();
		await sleep(15);
		const afterSecond = saveMod.coinsOf((await import('svelte/store')).get(saveMod.save));
		expect(afterSecond).toBe(530);
	});
});

describe('Wave 8 gameplay upgrades: ReportCrate play shortcut, ShipInspectBar chat handoff, ReviewVerdictBar & Taste delivery archive, Deck/Voyage live chips', () => {
	it('shows a context-aware gameplay shortcut on opened ReportCrate', async () => {
		const { default: ReportCrate } = await import('./ReportCrate.svelte');
		app = new ReportCrate({
			target: document.body,
			props: { runId: 'run-w8-rc', agent: 'officlaude', at: Math.floor(now), owner: 'u-int' }
		});
		const openBtn = await waitFor(() => q('[aria-label="打开补给箱"]') as HTMLButtonElement | null);
		openBtn.click();
		const playBtn = await waitFor(() => q('[data-halo-report-crate-play]') as HTMLButtonElement | null);
		expect(playBtn.textContent).toContain('›');
	});

	it('hands off ShipInspectBar flagged rework checklist directly to chat composer without auto-sending', async () => {
		const { default: ShipInspectBar } = await import('./ShipInspectBar.svelte');
		app = new ShipInspectBar({
			target: document.body,
			props: {
				teamId: 'team-w8',
				projectName: 'HaloWebUI',
				branch: 'feat/w8',
				owner: 'u-int',
				files: [{ path: 'backend/open_webui/routers/auths.py', added: 20, removed: 4 }]
			}
		});
		await sleep(30);
		q('[data-halo-inspect-toggle]').click();
		await sleep(20);
		q('[data-halo-inspect-flag="backend/open_webui/routers/auths.py"]').click();
		await sleep(20);

		const handoffBtn = q('[data-halo-inspect-handoff]') as HTMLButtonElement;
		expect(handoffBtn).toBeTruthy();
		handoffBtn.click();
		await sleep(20);

		expect(nav.goto).toHaveBeenCalledWith('/');
		const { takeHandoff } = await import('$lib/utils/handoff');
		const handoff = takeHandoff(sessionStorage, 'chat', { ownerId: 'u-int' });
		expect(handoff?.text).toContain('auths.py');
		expect(handoff?.send).toBe(false);
	});

	it('links ReviewVerdictBar to Taste scoreboard and renders Taste delivery archive card', async () => {
		const { default: ReviewVerdictBar } = await import('./ReviewVerdictBar.svelte');
		app = new ReviewVerdictBar({
			target: document.body,
			props: { runId: 'rv-w8', info: { reviewerWho: 1, authorWho: 0 }, owner: 'u-int' }
		});
		await sleep(25);
		q('[data-halo-review-pick="hit"]').click();
		await sleep(20);
		expect(Boolean(q('[data-halo-review-taste]'))).toBe(true);

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		api.getOrbitState.mockResolvedValue({
			...empty(),
			own: ['tk.sp.0', 'tk.sp.1'],
			n: { 'tk.done': 3, 'inspect.files': 9, 'inspect.flagged': 2, 'bingo.cards': 8, 'bingo.caught': 1, 'pmatch.rounds': 5, 'pmatch.wins': 4, 'forge.mixes': 6 }
		});
		await openPanel('taste');
		const card = await waitFor(() => q('[data-halo-taste-delivery]'));
		expect(card.textContent).toContain('星海便当');
		expect(card.textContent).toContain('特产 2/12');
		expect(card.textContent).toContain('验船安检');
		expect(card.textContent).toContain('验收宾果');
		expect(card.textContent).toContain('画室互动');
	});

	it('shows live starting gold chips on Deck mates tab and live boost chips on Voyage pilot portraits', async () => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([
			{ run_id: 'r-w8-v', agent: 'officlaude', chat_id: 'c1', started_at: now - 30 } as any
		]);
		await openPanel('deck');
		const matesTab = await waitFor(
			() =>
				Array.from(document.querySelectorAll('.g-tabs button')).find((b) =>
					b.textContent?.trim() === '伙伴'
				) as HTMLButtonElement | undefined
		);
		matesTab.click();
		const mateChip = await waitFor(() => q('[data-halo-deck-mate-live="gpt"]'));
		expect(mateChip.textContent).toContain('+25 开局金币');

		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('voyage');
		const pilotChip = await waitFor(() => q('[data-halo-voyage-pilot-live="0"]'));
		expect(pilotChip.textContent).toContain('+8%');
	});
});

describe('one thing that waits is asked about in one place, and counts once', () => {
	const ask = {
		id: 'runner-stat:run-m1',
		kind: 'runner',
		bucket: 'attention',
		source: 'web',
		title: '确认旧配置',
		status: 'waiting',
		status_label: '等你回答',
		summary: '',
		agent: 'officlaude',
		timestamp: Math.floor(now),
		href: '/c/chat-m1'
	};
	const inbox = (attention: unknown[]) => ({ attention, running: [], ended: [], source_status: {} });

	it('leaves a question to the card in the hall, and counts the answer given over a game like one on a card', async () => {
		api.getTaskInbox.mockResolvedValue(inbox([ask]));
		api.getTaskInboxAsk.mockResolvedValue({
			type: 'question',
			run_id: 'run-m1',
			runner: 'officlaude',
			question: 'QUESTION:\n1. 怎么处理？\n   - A. 保留（推荐）：稳妥\n   - B. 删除：省空间'
		});
		await openPanel('port');
		await waitFor(() => (q('[data-halo-port-errands]')?.textContent?.includes('确认旧配置') ? true : null));
		expect(Boolean(q('[data-halo-port-answer-here]'))).toBe(false);
		app.$destroy();
		app = null;
		document.body.innerHTML = '';

		await openPanel('fishing');
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		const { stock } = await import('./errands');
		const before = get(save).n['errand.ask'] ?? 0;
		(await waitFor(() => q('[data-halo-port-answer-here="runner-stat:run-m1"]'))).click();
		await sleep(30);
		Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes('确认并继续'))!.click();
		await sleep(40);
		expect(get(save).n['errand.ask']).toBe(before + 1);
		expect(get(stock).some((one) => one.kind === 'ask')).toBe(false);
		expect(Boolean(q('[data-halo-port-answer-here]'))).toBe(false);
	});

	it('offers only 拒绝 for a command that is not shown in full, and tells of it once', async () => {
		const stores = await import('$lib/stores');
		stores.hermesActiveRuns.set([
			{ chat_id: 'c-cut', run_id: 'h-cut', started_at: now - 30, title: '长命令', awaiting_approval: true, approval: { request_id: 'rq-cut', command: 'echo' } } as any
		]);
		api.getTaskInbox.mockResolvedValue(inbox([{ ...ask, id: 'hermes:c-cut', kind: 'hermes', title: '长命令', href: '/c/c-cut' }]));
		api.getTaskInboxAsk.mockResolvedValue({
			type: 'approval',
			ref: 'r1',
			command: 'echo long',
			cut: true,
			description: '',
			choices: [
				{ key: 'once', label: '仅本次允许' },
				{ key: 'always', label: '总是允许' },
				{ key: 'deny', label: '拒绝' }
			]
		});
		await openPanel('fishing');
		const here = await waitFor(() => q('[data-halo-port-answer-here="hermes:c-cut"]'));
		expect(Boolean(q('[data-halo-port-notice="approval"]'))).toBe(false);
		here.click();
		await sleep(30);
		const choices = Array.from(document.querySelectorAll('[data-halo-port-ask-choice]')) as HTMLElement[];
		expect(choices.map((b) => b.getAttribute('data-halo-port-ask-choice'))).toEqual(['deny']);
		expect(Boolean(q('[data-halo-port-ask-cut]'))).toBe(true);
	});

	it('takes the lunch box away where it is told to stay away', async () => {
		api.getOrbitState.mockResolvedValue({ ...empty(), doc: { 'plays.off': { v: 'takeout', at: Date.now() + 1000 } } });
		await openPanel('diner');
		await waitFor(() => q('[data-halo-diner-tab="album"]'));
		expect(Boolean(q('[data-halo-takeout]'))).toBe(false);
	});
});
