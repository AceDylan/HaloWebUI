// Mount tests for 玩法融入正事第四批 (#379-#383, #385):
// TakeoutBar, Flight + FlightExpedition, TaskBingo, PromptMatch, BeaconRadar + IntelOfficer,
// ReviewVerdictBar, and Taste leaderboard panels.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import type { ComponentType, SvelteComponent } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('dompurify', () => ({ default: { sanitize: (html: unknown) => String(html ?? '') } }));
vi.mock('svelte-sonner', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}));

const hermesApi = vi.hoisted(() => ({
	getOrbitState: vi.fn(async () => ({ n: { 'fish.bluefin': 3, 'coin.in': 500 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 })),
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

const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms));

let stores: typeof import('$lib/stores');
let saveMod: typeof import('./save');
let TakeoutBar: ComponentType;
let Flight: ComponentType;
let TaskBingo: ComponentType;
let PromptMatch: ComponentType;
let BeaconRadar: ComponentType;
let IntelOfficer: ComponentType;
let ReviewVerdictBar: ComponentType;
let Taste: ComponentType;
let app: SvelteComponent | null = null;

beforeAll(async () => {
	stores = await import('$lib/stores');
	saveMod = await import('./save');
	TakeoutBar = (await import('./TakeoutBar.svelte')).default;
	Flight = (await import('./Flight.svelte')).default;
	TaskBingo = (await import('./TaskBingo.svelte')).default;
	PromptMatch = (await import('./PromptMatch.svelte')).default;
	BeaconRadar = (await import('./BeaconRadar.svelte')).default;
	IntelOfficer = (await import('./IntelOfficer.svelte')).default;
	ReviewVerdictBar = (await import('./ReviewVerdictBar.svelte')).default;
	Taste = (await import('./Taste.svelte')).default;
}, 120000);

beforeEach(() => {
	localStorage.clear();
	sessionStorage.clear();
	localStorage.token = 'tok';
	stores.user.set({ id: 'batch4-u', role: 'admin', name: 'Tester' } as never);
	stores.settings.set({ playLayer: true } as never);
	stores.hermesBackgroundRuns.set([]);
	stores.config.set({ features: { enable_agent_teams: true, enable_image_generation: true } } as never);
	stores.models.set([{ id: 'm-gpt', name: 'GPT-5' }] as never);
	saveMod.save.set({ n: { 'fish.bluefin': 3, 'coin.in': 500 }, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });
	nav.goto.mockReset();
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('#379 TakeoutBar mount', () => {
	it('shows running pilot bento order, packs with larder fish, and settles specialty', async () => {
		stores.hermesBackgroundRuns.set([
			{ run_id: 'run-tk-m1', agent: 'codex', chat_id: 'c1', started_at: Date.now() / 1000 } as never
		]);
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new TakeoutBar({ target, props: { go: vi.fn() } });
		await sleep();

		expect(target.querySelector('[data-halo-takeout]')?.textContent).toContain('Codex 正在前往');
		const packBtn = target.querySelector('[data-halo-takeout-pack="larder"]') as HTMLButtonElement;
		expect(packBtn).toBeTruthy();
		packBtn.click();
		await sleep();

		expect(target.querySelector('[data-halo-takeout-packed]')).toBeTruthy();
		const deliverBtn = target.querySelector('[data-halo-takeout-deliver]') as HTMLButtonElement;
		deliverBtn.click();
		await sleep();
		expect(target.querySelector('[data-halo-takeout-settled]')?.textContent).toContain('便当送达');
	});

	it('does not lose the lunch of a task that ended without a crate', async () => {
		stores.hermesBackgroundRuns.set([
			{ run_id: 'run-tk-m2', agent: 'codex', chat_id: 'c1', started_at: Date.now() / 1000 } as never
		]);
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new TakeoutBar({ target, props: { go: vi.fn() } });
		await sleep();
		(target.querySelector('[data-halo-takeout-pack="larder"]') as HTMLButtonElement).click();
		await sleep();
		stores.hermesBackgroundRuns.set([]);
		await sleep();

		const card = target.querySelector('[data-halo-takeout]');
		expect(card?.textContent).toContain('回来了');
		expect(card?.textContent).toContain('便当直接送出就行');
		(target.querySelector('[data-halo-takeout-deliver]') as HTMLButtonElement).click();
		await sleep();
		// its thanks stand under its own name, and only then the day's own order takes its place
		expect(card?.textContent).toContain('Codex 从');
		expect(target.querySelector('[data-halo-takeout-settled]')?.textContent).toContain('便当送达');
		(target.querySelector('[data-halo-takeout-settled] button') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-takeout]')?.textContent).toContain('今日便当单');
	});
});

describe('#380 Flight + FlightExpedition mount', () => {
	it('unfolds expedition panel on toggle and resolves a choice with what the hangar gives', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new Flight({
			target,
			props: { runId: 'run-exp-m1', agent: 'officlaude', step: 20, quiet: 0, owner: 'batch4-u' }
		});
		await sleep();

		const toggle = target.querySelector('[data-halo-flight-exp-toggle="run-exp-m1"]') as HTMLButtonElement;
		expect(toggle).toBeTruthy();
		toggle.click();
		await sleep();

		expect(target.querySelector('[data-halo-flight-expedition="run-exp-m1"]')).toBeTruthy();
		const safeBtn = target.querySelector('[data-halo-exp-choose="safe"]') as HTMLButtonElement;
		expect(safeBtn).toBeTruthy();
		safeBtn.click();
		await sleep();
		expect(target.querySelector('[data-halo-exp-result]')?.textContent).toBeTruthy();
	});
});

describe('the strip on a phone', () => {
	it('marks the row that holds three buttons, so that they go below the sky', async () => {
		const mountFlight = async (runId: string, step: number) => {
			const target = document.createElement('div');
			document.body.appendChild(target);
			app = new Flight({ target, props: { runId, agent: 'officlaude', step, quiet: 0, owner: 'batch4-u', lastActivity: '改文件' } });
			await sleep();
			const row = target.querySelector('.flight') as HTMLElement;
			const found = { full: row.classList.contains('is-full'), buttons: row.querySelectorAll('.stops-btn').length };
			app?.$destroy();
			app = null;
			return found;
		};
		const far = await mountFlight('run-row-1', 20);
		expect(far).toEqual({ full: true, buttons: 3 });
		const { setOff } = await import('./off');
		await saveMod.openSave('batch4-u');
		setOff('takeout', true);
		expect(await mountFlight('run-row-1', 20)).toEqual({ full: false, buttons: 2 });
		saveMod.closeSave('batch4-u');
	});
});

describe('#381 TaskBingo mount', () => {
	it('renders cards, marks verdicts to reveal memorial card, and dispatches followup into input', async () => {
		const dispatched: unknown[] = [];
		const onInput = (e: Event) => dispatched.push((e as CustomEvent).detail);
		window.addEventListener('chat:set-input', onInput);

		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new TaskBingo({
			target,
			props: {
				runId: 'run-bingo-m1',
				agent: 'codex',
				owner: 'batch4-u',
				prompt: '把页面改成动画风，适配折叠屏，按发布流程做',
				reportText: '已将页面改为动画风，并适配折叠屏断点。'
			}
		});
		await sleep();

		const toggle = target.querySelector('[data-halo-bingo-toggle="run-bingo-m1"]') as HTMLButtonElement;
		expect(toggle).toBeTruthy();
		toggle.click();
		await sleep();

		const cards = Array.from(target.querySelectorAll('[data-halo-bingo-card]'));
		expect(cards.length).toBeGreaterThanOrEqual(3);
		for (let i = 0; i < cards.length; i++) {
			const id = (cards[i] as HTMLElement).dataset.haloBingoCard!;
			const btn = target.querySelector(
				`[data-halo-bingo-mark="${id}:${i === cards.length - 1 ? 'fail' : 'pass'}"]`
			) as HTMLButtonElement;
			btn.click();
		}
		await sleep();

		expect(target.querySelector('[data-halo-bingo-memorial]')?.textContent).toContain('任务验收纪念卡');
		const followBtn = target.querySelector('[data-halo-bingo-followup]') as HTMLButtonElement;
		expect(followBtn).toBeTruthy();
		followBtn.click();
		expect(dispatched.length).toBe(1);
		window.removeEventListener('chat:set-input', onInput);
	});
});

describe('#382 PromptMatch mount', () => {
	it('plays a pair round, supports mode switches, notifies on new image arrival, and reuses prompt', async () => {
		const onUse = vi.fn();
		const images = [
			{ id: 'i1', url: '/img/1.png', prompt: '水墨山水画卷，远山薄雾', model: 'm', size: '1:1', createdAt: 1 },
			{ id: 'i2', url: '/img/2.png', prompt: '赛博霓虹未来城市雨夜', model: 'm', size: '1:1', createdAt: 2 },
			{ id: 'i3', url: '/img/3.png', prompt: '东方仙侠女剑客云海御剑', model: 'm', size: '1:1', createdAt: 3 }
		];
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new PromptMatch({
			target,
			props: { images, owner: 'batch4-u', onUse, compact: true, waiting: true }
		});
		await sleep();

		expect(target.querySelector('[data-halo-prompt-match="pair"]')).toBeTruthy();
		// Match all 3 pairs correctly (img index matches clue cardIdx attribute)
		for (let i = 0; i < 3; i++) {
			(target.querySelector(`[data-halo-pm-img="${i}"]`) as HTMLButtonElement).click();
			await sleep(5);
			(target.querySelector(`[data-halo-pm-clue="${i}"]`) as HTMLButtonElement).click();
			await sleep(5);
		}
		await sleep();
		expect(target.querySelector('[data-halo-pm-result]')?.textContent).toContain('全中');

		(target.querySelector('[data-halo-pm-reuse="0"]') as HTMLButtonElement).click();
		expect(onUse).toHaveBeenCalledTimes(1);

		// Simulate fresh image arriving
		app.$set({ waiting: false });
		await sleep();
		expect(target.querySelector('[data-halo-prompt-match-arrived]')?.textContent).toContain('新图画好了');
	});
});

describe('#383 BeaconRadar intel tagging + IntelOfficer reveal mount', () => {
	it('tags a beacon during search and reveals citation match afterwards', async () => {
		let picks: Array<{ url: string; title: string; tag: 'official' | 'focus' | 'suspect' }> = [];
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new BeaconRadar({
			target,
			props: {
				beacons: [
					{
						id: 'src:https://docs.a.dev',
						kind: 'source',
						label: 'docs.a.dev',
						domain: 'docs.a.dev',
						url: 'https://docs.a.dev',
						planetIdx: 1,
						state: 'lit',
						detail: '官方文档'
					}
				],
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

		(target.querySelector('[data-halo-beacon="src:https://docs.a.dev"]') as HTMLButtonElement).click();
		await sleep();
		(target.querySelector('[data-halo-intel-tag="official"]') as HTMLButtonElement).click();
		await sleep();
		expect(picks.length).toBe(1);
		expect(target.querySelector('[data-halo-intel-count]')?.textContent).toContain('1/3');

		app.$destroy();
		target.innerHTML = '';
		app = new IntelOfficer({
			target,
			props: {
				runKey: 'ans:m1',
				chatId: 'c-ans',
				owner: 'batch4-u',
				picks,
				sources: [{ n: 1, url: 'https://docs.a.dev', title: '官方文档' }],
				answerContent: '根据官方文档 [1]，方案已稳定。'
			}
		});
		await sleep();
		expect(target.querySelector('[data-halo-intel-reveal="ans:m1"]')?.textContent).toContain('有 1 份被回答引用');
	});
});

describe('#385 ReviewVerdictBar & Taste leaderboard mount', () => {
	it('rates a cross-review report once and surfaces stats in Taste', async () => {
		const target = document.createElement('div');
		document.body.appendChild(target);
		app = new ReviewVerdictBar({
			target,
			props: { runId: 'run-xr-m1', info: { reviewerWho: 2, authorWho: 1 }, owner: 'batch4-u' }
		});
		await sleep();

		(target.querySelector('[data-halo-review-pick="hit"]') as HTMLButtonElement).click();
		await sleep();
		expect(target.querySelector('[data-halo-review-done]')?.textContent).toContain('AGY 复核战绩已记档');
		expect(get(saveMod.save).n['xrev.r.2.hit']).toBe(1);

		app.$destroy();
		target.innerHTML = '';
		app = new Taste({ target, props: { leave: vi.fn() } });
		await sleep();
		expect(target.querySelector('[data-halo-taste-reviews]')?.textContent).toContain('AGY');
		expect(target.querySelector('[data-halo-taste-intel]')).toBeTruthy();
	});
});
