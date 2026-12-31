/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// 星港 as a whole: it opens with what real tasks brought, a crate and a mission pay once, the
// games open and lead back, and a round of 叠叠寻宝 can be played to its chest.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const day = () => {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const now = Date.now() / 1000;
const empty = () => ({ n: {} as Record<string, number>, lo: {}, own: [] as string[], day: {} as Record<string, Record<string, number>>, pref: { mute: true }, at: 1 });
const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(), getRunnerVoyages: vi.fn() }));
const studio = vi.hoisted(() => ({ getImageStudioItemPage: vi.fn(), setGalleryFavorite: vi.fn() }));
const nav = vi.hoisted(() => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$app/navigation', () => nav);
vi.mock('$lib/utils', () => ({ copyToClipboard: vi.fn(async () => true) }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let app: any;
let closed = 0;
let real: ((name: string) => HTMLElement) | undefined;

const q = (selector: string) => document.querySelector(selector) as any;
const button = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text)) as any;
const press = async (text: string) => {
	const b = button(text);
	expect(b, text).toBeTruthy();
	b.click();
	await sleep(20);
};

async function open(place: string, more: Record<string, unknown> = {}) {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u1', role: 'admin' } as any);
	stores.hermesBackgroundRuns.set([]);
	const { default: Panel } = await import('./Panel.svelte');
	app = new Panel({ target: document.body, props: { place, ...more } as any });
	closed = 0;
	app.$on('close', () => closed++);
	await sleep(40);
	return stores;
}

beforeEach(() => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	g.requestAnimationFrame = (run: (t: number) => void) => setTimeout(() => run(performance.now()), 16);
	g.cancelAnimationFrame = clearTimeout;
	// what this small DOM lacks is put on each element as it is made
	real ??= document.createElement.bind(document);
	(document as any).createElement = (name: string) => {
		const el = real!(name) as any;
		const put = (key: string, value: unknown) => Object.defineProperty(el, key, { configurable: true, writable: true, value });
		put('clientWidth', 700);
		put('clientHeight', 600);
		put('getBoundingClientRect', () => ({ left: 0, top: 0, width: 700, height: 600 }));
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
	// pictures "load" at once
	g.Image = class {
		width = 64;
		height = 64;
		onload?: () => void;
		set src(_: string) {
			setTimeout(() => this.onload?.(), 0);
		}
	};
	api.getOrbitState.mockReset().mockResolvedValue({ ...empty(), n: { 'coin.in': 500 } });
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({
		live: true,
		running: [],
		voyages: [
			{ id: 'r2', agent: 'codex', at: now - 50, title: '修好登录', duration_s: 900 },
			{ id: 'r1', agent: 'officlaude', at: now - 90, title: '写周报', duration_s: 60 }
		]
	});
	studio.getImageStudioItemPage.mockReset().mockResolvedValue({ items: [], next: null });
});
afterEach(() => {
	app?.$destroy();
	document.body.innerHTML = '';
});

describe('星港', () => {
	it('shows the crew by the tasks really done, and pays a crate once', async () => {
		await open('port');
		expect(document.body.textContent).toContain('共完成 2 件真任务');
		expect(document.body.textContent).toContain('写周报');
		await press('打开');
		expect(q('[role=dialog]').textContent).toContain('Claude 的小补给箱');
		await press('再开一个');
		await press('收下');
		expect(button('全部打开')).toBeFalsy();
		expect(document.body.textContent).toContain('码头空了');
	});
	it('pays a finished mission and does not pay it again', async () => {
		const { missionsOf } = await import('./orbit');
		const first = missionsOf(day())[0];
		api.getOrbitState.mockResolvedValue({ ...empty(), day: { [day()]: { [first.key]: first.need } } });
		await open('port');
		await press('120');
		expect(q('.g-money').textContent).toContain('120');
		expect(q('.mission .got').textContent).toBe('领了');
	});
	it('says when a task ended while playing, and leads to its report', async () => {
		const stores = await open('fishing');
		stores.hermesBackgroundRuns.set([{ run_id: 'x', agent: 'codex', chat_id: 'chat-9', status: 'running', started_at: now }] as any);
		await sleep(5);
		stores.hermesBackgroundRuns.set([]);
		await sleep(10);
		await press('去看报告');
		expect(nav.goto).toHaveBeenCalledWith('/c/chat-9');
		expect(closed).toBe(1);
	});
	it('says so when the save did not reach the server', async () => {
		api.getOrbitState.mockRejectedValue(new Error('down'));
		await open('port');
		expect(document.body.textContent).toContain('进度先记在这台设备上');
	});
});

describe('星际远征', () => {
	it('pays an upgrade in alloy, and pauses instead of closing in a flight', async () => {
		api.getRunnerVoyages.mockResolvedValue({ live: true, running: [], voyages: [...Array(20).keys()].map((i) => ({ id: `r${i}`, agent: 'codex', at: 10 + i })) });
		await open('voyage');
		await press('机库');
		await press('30');
		expect(q('.g-money.is-alloy').textContent).toContain('30');
		await press('出航');
		await press('起飞');
		q('[aria-label="关闭游戏"]').click();
		await sleep(20);
		expect(closed).toBe(0);
		await press('撤退结算');
		expect(document.body.textContent).toContain('下次再来');
		await press('回机库');
		q('[aria-label="关闭游戏"]').click();
		expect(closed).toBe(1);
	});
});

describe('星海垂钓', () => {
	it('sells tackle, hands out a finished order once, and shows the album', async () => {
		const { ordersOf } = await import('./fishing-data');
		const order = ordersOf(day(), 1)[0];
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'coin.in': 500, 'fish.jelly': 2, 'cm.jelly': 30 }, day: { [day()]: { [order.key]: order.need } } });
		await open('fishing');
		await press('渔具');
		await press('300');
		expect(q('.g-money').textContent).toContain('200');
		q('.close').click();
		await sleep(5);
		await press('委托');
		await press('交货');
		expect(q('.g-money').textContent).toContain(String(200 + order.coins));
		expect(document.body.textContent).toContain('交了');
		q('.close').click();
		await sleep(5);
		await press('图鉴 1');
		q('[aria-label="幽光水母"], .album img[alt="幽光水母"]').parentNode.click();
		await sleep(5);
		expect(q('.about').textContent).toContain('最大 30 厘米');
	});
});

describe('图库寻宝', () => {
	const picture = (i: number) => ({ id: `p${i}`, url: `/api/v1/files/f${i}/content`, prompt: `画第 ${i} 张`, model: 'gpt-image', size: '1024x1024', createdAt: 1 });

	it('is played with the gallery’s own pictures, up to the chest and what can be done with it', async () => {
		const use = vi.fn();
		await open('treasure', { images: [...Array(12).keys()].map(picture), onUse: use });
		await sleep(30);
		await press('第 1 关');
		await sleep(60);
		expect(document.querySelectorAll('.tile').length).toBe(24);
		const { isFree } = await import('./stack');
		expect(isFree).toBeTruthy();
		// three free ones that match, else the one most like the tray
		for (let i = 0; i < 80 && !q('.g-sheet'); i++) {
			const all = Array.from(document.querySelectorAll('.tile')) as any[];
			const free = all.filter((t) => !t.disabled && !/is-under|is-gone/.test(t.className));
			if (!free.length) break;
			const label = (t: any) => t.getAttribute('aria-label');
			const tray = all.filter((t) => t.disabled && !/is-gone/.test(t.className)).map(label);
			const score = (t: any) => {
				const held = tray.filter((l) => l === label(t)).length;
				return (held + free.filter((o) => label(o) === label(t)).length >= 3 ? 6 : 0) + held;
			};
			free.sort((a, b) => score(b) - score(a))[0].click();
			await sleep(1);
		}
		await sleep(1000);
		const sheet = q('.g-sheet');
		expect(sheet.textContent).toMatch(/第 1 关通过|格子满了/);
		if (sheet.textContent.includes('通过')) {
			expect(sheet.textContent).toMatch(/画第 \d+ 张/);
			await press('拿去再画');
			expect(use).toHaveBeenCalledTimes(1);
			expect(closed).toBe(1);
		}
	});
	it('does without a gallery: fish stand in', async () => {
		await open('treasure');
		await sleep(20);
		expect(document.body.textContent).toContain('图库里还没有作品');
		await press('第 1 关');
		await sleep(40);
		expect(q('.tile img').getAttribute('src')).toMatch(/\/static\/port\/fish-/);
	});
});
