/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// What real use brings: fuel for quotas, pilots who ask, ships in the sidebar, medals, stamps and
// the week's awards; and that none of it shows with the games' touches off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({
	getOrbitState: vi.fn(),
	saveOrbitState: vi.fn(),
	getRunnerVoyages: vi.fn(),
	getOrbitTotals: vi.fn(),
	getOfficialQuotas: vi.fn(),
	stopHermesBackgroundRunner: vi.fn()
}));
const opened = vi.hoisted(() => ({ launch: vi.fn() }));
const toast = vi.hoisted(() => ({ custom: vi.fn(), error: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/stores', async () => {
	const { writable } = await import('svelte/store');
	return { page: writable({ url: new URL('http://localhost/') }) };
});
vi.mock('./launch', () => opened);
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = (selector: string) => document.querySelector(selector) as any;
const all = (selector: string) => Array.from(document.querySelectorAll(selector)) as any[];
const text = () => document.body.textContent?.replace(/\s+/g, ' ') ?? '';
const press = async (words: string) => {
	const b = all('button').find((el) => el.textContent?.includes(words));
	expect(b, words).toBeTruthy();
	b.click();
	await sleep(30);
};
const noon = (daysAgo: number, hour = 12) => {
	const d = new Date();
	return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo, hour).getTime() / 1000;
};
/** sixteen days with a task of each pilot, the newest first */
const log = () =>
	Array.from({ length: 48 }, (_, i) => ({
		id: `v${i}`,
		run: `run-${i}`,
		agent: ['officlaude', 'codex', 'agy'][i % 3],
		at: noon(1 + Math.floor(i / 3), 14 - (i % 3)),
		duration_s: 600,
		tool_calls: 40
	}));

let app: any;
async function show(load: () => Promise<any>, props: Record<string, unknown> = {}, play = true) {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u1', role: 'admin' } as any);
	stores.settings.set({ playLayer: play } as any);
	const { default: Component } = await load();
	const { writable } = await import('svelte/store');
	const i18n = writable({ t: (s: string) => s });
	app = new Component({ target: document.body, props, context: new Map<string, any>([['i18n', i18n]]) });
	await sleep(40);
	return stores;
}
const kept = async () => {
	const { get } = await import('svelte/store');
	const { coinsOf, save } = await import('./save');
	return { ...get(save), coins: coinsOf(get(save)) };
};

beforeEach(() => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	api.getOrbitState.mockReset().mockResolvedValue({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 });
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({ live: true, voyages: log() });
	api.getOrbitTotals.mockReset().mockResolvedValue({ chats: 120, days: 40 });
	api.getOfficialQuotas.mockReset().mockResolvedValue({
		fetched_at: 1,
		quotas: [
			{ runner: 'officlaude', available: true, checked_at: 1, windows: [{ key: 'five_hour', label: '5 小时', utilization: 30, resets_at: null }] },
			{ runner: 'openai-codex', available: true, checked_at: 1, windows: [{ key: 'weekly', label: '每周', utilization: 97, resets_at: null }] }
		]
	});
	opened.launch.mockClear();
	toast.custom.mockClear();
});
afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	vi.useRealTimers();
	const { closeSave } = await import('./save');
	closeSave();
	(await import('./voyages')).voyages.set([]);
	vi.resetModules();
});

describe('官方额度的燃料', () => {
	const button = (play = true) => show(() => import('$lib/components/layout/Sidebar/OfficialQuotasButton.svelte'), {}, play);
	it('stands in the button at a glance, from what this device saw last', async () => {
		const { rememberFuel } = await import('./fuel');
		rememberFuel('u1', (await api.getOfficialQuotas()).quotas);
		api.getOfficialQuotas.mockClear();
		await button();
		expect(all('.tank').map((t) => t.querySelector('i').getAttribute('style'))).toEqual(['height: 70%;', 'height: 8%;'].map((s) => expect.stringContaining(s.slice(0, -1))));
		expect(q('.tank.is-low')).toBeTruthy();
		expect(q('[data-halo-official-quotas-trigger]').getAttribute('aria-label')).toBe('官方额度：Claude 剩 70%，Codex 剩 3%');
		expect(api.getOfficialQuotas).not.toHaveBeenCalled();
	});
	it('is three dots that ask nothing with the touches off', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
		await button(false);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(all('.tank')).toEqual([]);
		expect(all('[data-halo-fuel-gauge] .rounded-full').length).toBe(3);
		expect(api.getOfficialQuotas).not.toHaveBeenCalled();
	});
	it('asks once the page is up, and again when a task is over', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
		const stores = await button();
		expect(api.getOfficialQuotas).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(4100);
		expect(api.getOfficialQuotas).toHaveBeenCalledTimes(1);
		const { user: me, ...rest } = JSON.parse(localStorage.getItem('halo.fuel')!);
		localStorage.setItem('halo.fuel', JSON.stringify({ user: me, ...rest, at: Date.now() - 11 * 60_000 }));
		stores.hermesBackgroundRuns.set([{ run_id: 'b' } as any]);
		await vi.advanceTimersByTimeAsync(10);
		expect(api.getOfficialQuotas).toHaveBeenCalledTimes(1);
		stores.hermesBackgroundRuns.set([]);
		await vi.advanceTimersByTimeAsync(10);
		expect(api.getOfficialQuotas).toHaveBeenCalledTimes(2);
	});
});

describe('队友当面说话', () => {
	const replies = (props: Record<string, unknown>, play = true) => show(() => import('$lib/components/chat/MessageInput/HermesQuickReplies.svelte'), { runner: 'codex', runId: 'r1', ...props }, play);
	const questions = [
		{ n: 1, text: '旧配置怎么处理？', multi: false, options: [{ key: 'A', title: '保留', detail: '随时能退回', on: true }, { key: 'B', title: '清理', detail: '', on: false }] },
		{ n: 2, text: '现在上线吗？', multi: false, options: [{ key: 'A', title: '按发布流程做', detail: '', on: true }, { key: 'B', title: '先放着', detail: '', on: false }] }
	];
	it('asks one thing at a time in the words of the report, and goes on when answered', async () => {
		const onSend = vi.fn();
		await replies({ questions, onSend });
		expect(q('[data-halo-speaker="1"]').textContent).toContain('旧配置怎么处理？');
		const pages = () => all('fieldset').map((f) => f.hasAttribute('hidden'));
		expect(pages()).toEqual([false, true]);
		// a question not seen yet may be the one that releases
		expect(text()).toContain('还有 1 题没看');
		expect(all('button').some((b) => b.textContent.includes('确认并'))).toBe(false);
		all('input')[1].dispatchEvent(new Event('change'));
		await sleep(400);
		expect(pages()).toEqual([true, false]);
		expect(q('[data-halo-speaker]').textContent).toContain('现在上线吗？');
		expect(text()).not.toContain('题没看');
		expect(all('[data-release]').map((b) => b.textContent.trim())).toEqual(['确认并发布']);
		await press('确认并继续');
		expect(onSend.mock.calls[0][0]).toContain('清理');
	});
	it('offers the list in person, with level and faces, and keeps the release marked', async () => {
		const suggestions = [{ n: 1, title: '加缓存', detail: '快一倍', on: true }, { n: 2, title: '换图标', detail: '', on: false }];
		await replies({ suggestions, replies: [{ label: '继续', text: '继续' }] });
		expect(q('[data-halo-speaker="1"]').textContent).toMatch(/Codex.*Lv\.5/s);
		expect(q('#halo-run-suggestions').textContent).toMatch(/加缓存.*推荐.*快一倍.*换图标/s);
		expect(all('[data-release]').length).toBe(2);
		expect(all('[aria-label="谁来做"] img').length).toBeGreaterThan(1);
	});
	it('is the plain card with the touches off', async () => {
		await replies({ questions }, false);
		expect(q('[data-halo-speaker]')).toBeFalsy();
		expect(text()).toContain('codex 等你确认 2 个问题');
		expect(all('fieldset').some((f) => f.hasAttribute('hidden'))).toBe(false);
	});
});

describe('侧栏的小船', () => {
	const run = { run_id: 'b1', chat_id: 'c1', agent: 'agy', status: 'running', started_at: Date.now() / 1000 - 60, step: 3, last_activity: '', title: '任务' };
	const list = async (updated: number, play = true) => {
		const stores = await import('$lib/stores');
		stores.hermesBackgroundRuns.set([{ ...run, updated_at: Date.now() / 1000 - updated } as any]);
		stores.workActivity.set([{ kind: 'team', id: 't', chat_id: null, title: '协作', href: '/teams/t', started_at: 1, state: 'waiting', note: '等你' }] as any);
		await show(() => import('$lib/components/layout/Sidebar/ActiveHermesRunsList.svelte'), {}, play);
	};
	it('is the pilot’s own, at anchor when nothing is heard; a waiting one has its mark', async () => {
		api.getOrbitState.mockResolvedValue({ n: {}, lo: {}, own: ['w.ship-4'], day: {}, pref: { 'w.ship2': 'ship-4' }, doc: {}, at: 1 });
		await list(10 * 60);
		expect(all('[data-halo-run-ship]').map((s) => s.getAttribute('data-halo-run-ship'))).toEqual(['craft-4', 'craft-11']);
		expect(all('.anchor').length).toBe(1);
		expect(q('.is-waiting .bg-amber-500')).toBeTruthy();
	});
	it('is a dot again with the touches off', async () => {
		await list(0, false);
		expect(q('[data-halo-run-ship]')).toBeFalsy();
		expect(all('.animate-ping').length).toBe(2);
	});
});

describe('成就墙、集邮册、每周颁奖', () => {
	const honor = (place: string) => show(() => import('./Honor.svelte'), { place, go: (to: string) => app.$set({ place: to }) });
	it('pays medals won before, each once, and keeps the hidden ones hidden', async () => {
		await honor('feats');
		expect(text()).toContain('话匣子');
		expect(text()).toContain('？？？');
		expect(text()).not.toContain('守夜人');
		await press('全领');
		const { coins, own } = await kept();
		expect(coins).toBeGreaterThan(0);
		expect(own).toContain('ft.chat.0');
		expect(all('button').find((b) => b.textContent.includes('都领了'))?.hasAttribute('disabled')).toBe(true);
		expect((await kept()).coins).toBe(coins);
	});
	it('settles the week once, and takes one flower', async () => {
		await honor('awards');
		expect(text()).toMatch(/件任务，一共飞了/);
		await press('领奖');
		const { coins } = await kept();
		expect(coins).toBeGreaterThan(150);
		expect(text()).toContain('奖领过了');
		const flowers = all('.flower button');
		flowers[0].click();
		await sleep(30);
		expect(text()).toContain('好感 +2');
		expect(Object.keys((await kept()).n).filter((k) => k.startsWith('heart.')).length).toBe(1);
	});
	it('goes from tab to tab without reading the log again', async () => {
		await honor('stamps');
		expect(text()).toContain('/ 45 款');
		const asked = api.getRunnerVoyages.mock.calls.length;
		await press('每周颁奖');
		await press('成就墙');
		expect(api.getRunnerVoyages.mock.calls.length).toBe(asked);
	});
});

describe('奖章的消息', () => {
	const watch = () => show(() => import('./FeatWatch.svelte'));
	const told = () => toast.custom.mock.calls.map(([, o]) => o.componentProps);
	it('tells all that was won before in one message, writes it down, then the week', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true });
		await watch();
		await vi.advanceTimersByTimeAsync(50);
		expect(told()).toHaveLength(1);
		expect(told()[0]).toMatchObject({ title: expect.stringMatching(/^补发 \d+ 枚奖章$/), place: 'feats' });
		expect(Object.keys((await kept()).lo)).toContain('ft.chat.0');
		await vi.advanceTimersByTimeAsync(13_000);
		expect(told()[1]).toMatchObject({ title: expect.stringContaining('每周颁奖'), place: 'awards' });
	});
	it('says nothing twice, and nothing at all while the save cannot be read', async () => {
		api.getOrbitState.mockRejectedValue(new Error('down'));
		await watch();
		await sleep(50);
		expect(told()).toEqual([]);
		expect(Object.keys((await kept()).lo)).toEqual([]);
	});
});
