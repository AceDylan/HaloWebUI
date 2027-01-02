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
const empty = () => ({ n: {} as Record<string, number>, lo: {}, own: [] as string[], day: {} as Record<string, Record<string, number>>, pref: { mute: true }, doc: {} as Record<string, { v: string; at: number }>, at: 1 });
const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(), getRunnerVoyages: vi.fn(), listHermesJobs: vi.fn(), getOrbitToday: vi.fn(), getOrbitTotals: vi.fn(), getOrbitCrew: vi.fn(), getOrbitCity: vi.fn(), gatewayVersions: vi.fn() }));
const studio = vi.hoisted(() => ({ getImageStudioItemPage: vi.fn(), setGalleryFavorite: vi.fn(), getGalleryAlbums: vi.fn(), getImageTaste: vi.fn() }));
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

/** one of the day's three as done: by what the server finds, or by the save's own count */
const doneToday = (m: { real?: string; key: string; need: number }) => {
	if (m.real) return void api.getOrbitToday.mockResolvedValue({ [m.real]: m.need });
	const answer = api.getOrbitState.getMockImplementation() as () => Promise<ReturnType<typeof empty>>;
	api.getOrbitState.mockImplementation(async () => ({ ...(await answer()), day: { [day()]: { [m.key]: m.need } } }));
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
	g.localStorage.removeItem('port.v1.u1');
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
	api.listHermesJobs.mockReset().mockResolvedValue([]);
	api.getOrbitToday.mockReset().mockResolvedValue({});
	api.getOrbitTotals.mockReset().mockResolvedValue({});
	api.getOrbitCrew.mockReset().mockRejectedValue(new Error('offline'));
	api.getOrbitCity.mockReset().mockResolvedValue(null);
	studio.getImageTaste.mockReset().mockResolvedValue({ themes: [] });
	studio.getGalleryAlbums.mockReset().mockResolvedValue({ albums: [], unsorted: 0 });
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
		doneToday(missionsOf(day())[0]);
		await open('port');
		await press('120');
		expect(q('.g-money').textContent).toContain('620');
		expect(q('.mission .got').textContent).toBe('领了');
	});
	it('lists what waits in all its rooms, hands it out at once and never twice', async () => {
		const { missionsOf } = await import('./orbit');
		studio.getGalleryAlbums.mockResolvedValue({ albums: [{ id: 'pets', name: '萌宠', count: 20, recent: [] }], unsorted: 0 });
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'coin.in': 500, 'base.at': now - 10 * 3600, 'lv.dock': 3, 'al.pets': 1 }, own: ['st.011', 'st.010'] });
		doneToday(missionsOf(day())[0]);
		await open('port');
		await sleep(40);
		const card = () => q('[data-halo-waits]');
		const text = card().textContent.replace(/\s+/g, ' ');
		expect(text).toMatch(/奖章\d 枚/); // 灯塔看守 in bronze, and what the hour and the day give
		for (const one of ['补给箱2 个', '今日三件事1 件', '新邮票', '星港升级1 级', '画册整页1 页', '攒下的收入']) expect(text).toContain(one);
		expect(q('.dress .num').textContent).toMatch(/^\d+$/);
		const { get } = await import('svelte/store');
		const { save } = await import('./save');
		const had = get(save).n['coin.in'];
		q('[data-halo-waits-all]').click();
		await sleep(20);
		const s = get(save);
		expect(s.own).toEqual(expect.arrayContaining(['ft.port.0', 'port.3']));
		expect(s.n['al.pets']).toBe(2); // and with it nothing is left, whatever that won
		expect(s.n['crate.n']).toBe(2);
		expect(s.day[day()]['real.0']).toBe(1);
		const sheet = q('[role=dialog][aria-label="收下的奖励"]').textContent;
		expect(sheet).toContain('样都收下了');
		expect(sheet).toContain(`+${Math.round(s.n['coin.in'] - had)}`);
		// 120 for the mission, 30 the medal, 200 the port, 80 the page, and what the crates and the hours brought
		expect(s.n['coin.in'] - had).toBeGreaterThan(430);
		await press('好');
		expect(!!card()).toBe(false);
		expect(!!q('.dress .num')).toBe(false);
	});
	it('needs no card for what the hall shows anyway', async () => {
		api.getRunnerVoyages.mockResolvedValue({ live: true, running: [], voyages: [{ id: 'r1', agent: 'officlaude', at: now - 90, title: '写周报', duration_s: 60 }] });
		const { stampsOf } = await import('./stamps');
		const { tripsOf } = await import('./deeds');
		const own = [...stampsOf(tripsOf([{ id: 'r1', agent: 'officlaude', at: now - 90, duration_s: 60 }])).values()].map((one) => `st.${one.id}`);
		const { feats } = await import('./feats');
		// what the hour and the day give a medal for was fetched
		const { dayKey } = await import('./rand');
		// and so was the partner's pay for that task
		const paid = { 'gt.c.claude': 240 };
		api.getOrbitState.mockResolvedValue({ ...empty(), own: [...own, ...feats.map((f) => `ft.${f.id}.0`)], day: { [dayKey()]: paid, [dayKey(-1)]: paid } });
		await open('port');
		await sleep(40);
		expect(document.body.textContent).toContain('写周报');
		expect(!!q('[data-halo-waits]')).toBe(false);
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
	it('closes the sheet on top first when one goes back, and only then the window', async () => {
		await open('port');
		const { sheetOpen } = await import('./ui');
		let shut = 0;
		const off = sheetOpen(() => {
			shut++;
			off();
		});
		const back = () => {
			const e = new Event('cancel', { cancelable: true });
			q('dialog').dispatchEvent(e);
			return e.defaultPrevented;
		};
		expect(back()).toBe(true);
		expect(shut).toBe(1);
		expect(back()).toBe(false);
		expect(shut).toBe(1);
	});
	it('says so when one came for a card and nothing waits', async () => {
		const { askErrand } = await import('./ui');
		await open('port');
		askErrand.set(true);
		for (let i = 0; i < 50 && !document.body.textContent?.includes('没有一句话就能办完的事'); i++) await sleep(20);
		expect(document.body.textContent).toContain('没有一句话就能办完的事');
		expect(q('[data-halo-errand]')).toBeFalsy();
	});
	it('says so when the save did not reach the server', async () => {
		api.getOrbitState.mockRejectedValue(new Error('down'));
		await open('port');
		expect(document.body.textContent).toContain('进度先记在这台设备上');
	});
});

/** A game fetched when it is entered: until it is there. */
const until = async (text: string) => {
	for (let i = 0; i < 200 && !document.body.textContent?.includes(text); i++) await sleep(20);
	expect(document.body.textContent).toContain(text);
};

describe('新开的七处', () => {
	it('lead from the hall into every game and back', async () => {
		await open('port');
		for (const [door, inside] of [
			['建设星港', '建筑'],
			['星际塔防', '战役'],
			['小队演武', '新组一队'],
			['星牌秘境', '牌册'],
			['星海餐厅', '开门'],
			['星际物流', '平时只看它跑了几次'],
			['灵感炼金', '今天的主题'],
			['舰长手册', '本周悬赏'],
			['装扮间', '任务进行时']
		]) {
			await press(door);
			await until(inside.split('|').at(-1)!);
			q('[aria-label="回星港"]').click();
			await sleep(20);
			expect(document.body.textContent, door).toContain('今日三件事');
		}
	});
	it('pays the port’s own income once, and puts a building down for coins', async () => {
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'coin.in': 500, 'base.at': now - 10 * 3600 } });
		await open('port');
		const till = button('收 ');
		const got = Number(till.textContent.match(/\d+/)[0]);
		expect(got).toBeGreaterThan(30);
		till.click();
		await sleep(20);
		expect(q('.g-money').textContent).toContain(String(500 + got));
		expect(button('攒着呢').disabled).toBe(true);
	});
	it('shows whom one picks and every play this account can meet, and leads to where it is', async () => {
		const { hash } = await import('./rand');
		const id = (model: string) => hash(model).toString(36);
		api.getOrbitState.mockResolvedValue({
			...empty(),
			n: { [`taste.i.${id('m1')}.p`]: 9, [`taste.i.${id('m1')}.w`]: 7, [`taste.i.${id('m2')}.p`]: 9, 'perk.hunt': 2, 'hunt.hit': 5, 'hunt.mine': 1 },
			day: { [day()]: { 'check-n': 2 } },
			doc: { 'taste.names': { v: JSON.stringify({ [id('m1')]: 'Gemini 生图', [id('m2')]: 'GPT 生图' }), at: 1 } }
		});
		studio.getImageTaste.mockResolvedValue({ themes: [{ album: 'pets', name: '萌宠', model: 'm1', shown: 9, won: 7 }] });
		const stores = await open('port');
		stores.config.set({ features: { enable_image_generation: true, enable_agent_teams: true } } as any);
		await press('我的眼光');
		await until('干活时会碰到的');
		await sleep(20);
		const text = document.body.textContent!.replace(/\s+/g, ' ');
		expect(text).toContain('Gemini 生图 9 次里挑中 7 次');
		expect(text.indexOf('Gemini 生图')).toBeLessThan(text.indexOf('GPT 生图'));
		expect(text).toContain('画「萌宠」多半挑 Gemini 生图');
		expect(document.querySelectorAll('[data-halo-play]').length).toBe(39);
		expect(q('[data-halo-play="hunt"]').textContent).toContain('审过 2 部，一起找到 5 处，只有你看出来 1 处');
		expect(q('[data-halo-play="check"]').textContent).toContain('今天的星币领完了，照样能玩');
		expect(q('[data-halo-play="bet"]').textContent).not.toContain('今天还有');
		// what this account cannot open is not promised
		stores.config.set({ features: {} } as any);
		await sleep(10);
		expect(Array.from(document.querySelectorAll('[data-halo-play]')).map((el: any) => el.getAttribute('data-halo-play'))).toEqual([
			'hunt',
			'drill',
			'memory-sort',
			'daylog',
			'errand',
			'blind-chat',
			'quiz',
			'blind-answer',
			'card',
			'side',
			'check',
			'dig',
			'takeout',
			'bingo',
			'xrev',
			'intel',
			'auto-tower',
			'cron-fleet',
			'digest-scout',
			'chat-sort',
			'inbox-sweep',
			'fault-doctor',
			'memory-vault',
			'web-scout',
			'selection-verify',
			'cargo-audit',
			'toolbox-craft',
			'voyage-log',
			'tool-chain',
			'radio-deck',
			'pilot-license',
			'prompt-deck'
		]);
		q('[aria-label="去辩论先选边的地方"]').click();
		expect(nav.goto).toHaveBeenLastCalledWith('/discuss');
		expect(closed).toBe(1);
		// one that lives in a dialog opens it; one that comes up by itself has nowhere to send you
		expect(q('[aria-label="去任务验收宾果的地方"]')).toBeFalsy();
		q('[aria-label="去对话分拣快闪赛的地方"]').click();
		expect(nav.goto).toHaveBeenLastCalledWith('/discuss');
		const [{ get }, { showChatHistory }] = [await import('svelte/store'), await import('$lib/stores')];
		expect(get(showChatHistory)).toBe(true);
	});
	it('turns runs of scheduled tasks into goods, and never writes to a task', async () => {
		api.listHermesJobs.mockResolvedValue([
			{ id: 'AB-12', name: '每日早报', repeat: { times: null, completed: 40 }, enabled: true, state: 'scheduled', created_at: new Date((now - 40 * 86400) * 1000).toISOString(), last_run_at: null, next_run_at: null, last_status: 'ok', schedule_display: '0 7 * * *' }
		]);
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'ship.ab12': 38 } });
		await open('cargo');
		await until('每日早报');
		await press('全部收货');
		expect(document.body.textContent).toContain('2 船货');
		expect(button('货都收完了').disabled).toBe(true);
		expect(Object.keys(api).filter((k) => /Job/.test(k))).toEqual(['listHermesJobs']);
	});
	it('takes a recipe back to the workbench it was opened from, and nothing is drawn before', async () => {
		const use = vi.fn();
		await open('alchemy', { onUse: use });
		await until('今天的主题');
		await press('随便配一锅');
		await press('炼成');
		// emptied while it boils: what went in still counts
		await press('倒掉');
		await sleep(800);
		expect(q('[role=dialog]').textContent).toContain('画面里没有文字和水印');
		expect(use).not.toHaveBeenCalled();
		await press('带去生图工作台');
		expect(use.mock.calls[0][0].prompt).toContain('主体清晰');
		expect(closed).toBe(1);
	});
	it('hires, fights and keeps the round for later', async () => {
		await open('squad');
		await until('新组一队');
		await press('新组一队');
		q('.hire').click();
		await sleep(10);
		await press('补满上场');
		expect(document.body.textContent).toContain('上场 1 / 3');
		await press('先离开');
		expect(button('接着打第 1 轮')).toBeTruthy();
	});
});

describe('星际远征', () => {
	it('pays an upgrade in alloy, and pauses instead of closing in a flight', async () => {
		api.getRunnerVoyages.mockResolvedValue({ live: true, running: [], voyages: [...Array(20).keys()].map((i) => ({ id: `r${i}`, agent: 'codex', at: 10 + i })) });
		await open('voyage');
		// until the new list is in, what the last test flew is what there is to spend
		await vi.waitFor(() => expect(q('.g-money.is-alloy').textContent).toContain('60'), { timeout: 10_000 });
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
	it('keeps a flight when one leaves to approve a command, and brings it back', async () => {
		const stores = await open('voyage');
		await press('起飞');
		stores.hermesActiveRuns.set([
			{ chat_id: 'c-ask', message_id: 'm1', run_id: 'hr-1', started_at: Math.floor(now) - 30, steers: 0, title: '清理磁盘', awaiting_approval: true, approval: { request_id: 'rq', command: 'rm x' } }
		] as any);
		await sleep(30);
		await press('去审批');
		expect(nav.goto).toHaveBeenCalled();
		// not closed: it waits, paused, under a button over the page one went to
		expect(closed).toBe(0);
		expect(q('[data-halo-port-aside]').textContent).toContain('回到星际远征');
		const ui = await import('./ui');
		const { get } = await import('svelte/store');
		expect(get(ui.resting)).toBe(true);
		// meanwhile the page one went to asks by itself, not the window that is put aside
		const { orbitPanelOpen } = await import('./approval-bridge');
		expect(get(orbitPanelOpen)).toBe(false);
		get(ui.backToRound)?.();
		await sleep(20);
		expect(get(orbitPanelOpen)).toBe(true);
		expect(q('[data-halo-port-aside]')).toBeFalsy();
		expect(get(ui.resting)).toBe(false);
		await press('继续飞');
		stores.hermesActiveRuns.set([]);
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
			// two drawn from nearly the same words: which one stays is asked first (暗房留底)
			if (sheet.textContent.includes('这两张很像')) await press('都留着');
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

describe('战斗图鉴', () => {
	it('gives each part of HaloWebUI its world, pays what work brought, and shows who and what was met', async () => {
		api.getOrbitTotals.mockResolvedValue({ models: { 'claude-chat': 12, 'hermes-agent': 3 }, asks: 2 });
		api.getRunnerVoyages.mockResolvedValue({ live: true, running: [], voyages: [{ id: 'r9', agent: 'codex', at: now - 50, title: '长任务', duration_s: 900, tool_calls: 45 }] });
		// both are kept for half a minute: what the tests before this one were told would stand
		await (await import('./records')).loadTotals();
		await (await import('./voyages')).loadVoyages();
		await open('dex');
		// the page is loaded when it is opened: on a busy machine its first compile takes a while
		await vi.waitFor(() => expect(q('[data-halo-dex-haul]')).toBeTruthy(), 45_000);
		const scene = () => q('[data-battle-style]').dataset.battleStyle;
		expect(scene()).toBe('academy');
		q('[data-halo-dex-style=toon]').click();
		await sleep(20);
		expect(scene()).toBe('toon');
		// only the one that was picked
		q('[data-halo-dex-module=answer]').click();
		await sleep(20);
		expect(scene()).toBe('deep');
		q('[data-halo-dex-haul=answer]').click();
		await sleep(20);
		expect(q('[data-halo-dex-haul=answer]')).toBeFalsy();
		q('[data-halo-battle-swap]').click();
		await sleep(20);
		expect(scene()).toBe('academy');
		q('[data-halo-dex-trial]').click();
		await sleep(20);
		// who stands there is who works there
		expect(q('.hands').textContent).toContain('GPT');
		q('[data-halo-dex-tab=foes]').click();
		await sleep(20);
		// three levels of the one task; the trial counted for nothing
		expect(q('.intro').textContent).toContain('打倒过 3 /');
	});
});

describe('调度塔 and 星门讨伐', () => {
	const cell = (n: number, over = {}) => ({ n, bad: 0, gone: 0, ms: 4000, tokens: 10, cost: 0.5, ...over });
	const book = () => ({
		calls: {
			at: now, midnight: now - 3600, today: { 'gpt-chat': cell(40), 'baai/bge-m3': cell(60) }, week: { 'gpt-chat': cell(90, { bad: 9 }), 'baai/bge-m3': cell(300) }, month: { 'gpt-chat': cell(400), 'glm-chat': cell(3) },
			days: [{ 'gpt-chat': 40 }], running: [{ id: 'r', model: 'gpt-chat', upstream: 'gpt-6.2-sol', channel: 'main', at: now - 9, ms: 0, source: 'halo' }], latest: { 'gpt-chat': { upstream: 'gpt-6.2-sol', channel: 'main', at: now - 90, ms: 4100 } },
			hours: { 'gpt-chat': Array(24).fill(2) }, sources: { halo: 100 }, feed: [{ id: 'f', model: 'baai/bge-m3', upstream: 'BAAI/bge-m3', channel: 'flow', at: now - 20, ms: 200, source: 'halo', ok: true, gone: false }, { id: 'g', model: 'gpt-image', upstream: 'gpt-image-2.6-sunburst', reported: 'gpt-image-2-codex', channel: 'main', at: now - 30, ms: 200, source: 'halo', ok: true, gone: false }],
			faults: [{ model: 'gpt-chat', channel: 'main', kind: 'limit', n: 9, at: Math.floor(now) - 600, status: 429 }], served: ['gpt-chat', 'glm-chat', 'claude*']
		},
		offline: null,
		halo: { today: { 'hermes-agent': 4 }, week: { 'hermes-agent': 20 }, month: { 'hermes-agent': 50 }, rooms: { chat: { 'hermes-agent': 50 }, answer: { 'gpt-chat': 7 } } }
	});
	const settled = async (selector: string) => vi.waitFor(() => expect(q(selector)).toBeTruthy(), 45_000);
	beforeEach(async () => {
		api.getOrbitCrew.mockResolvedValue(book());
		api.getOrbitTotals.mockResolvedValue({ models: { 'gpt-chat': 292 } });
		// kept for a while, like the rest of the records
		await (await import('./crew-live')).loadCrew();
		await (await import('./records')).loadTotals();
	});

	it('shows who really works, who waits and who sleeps, and where each is used', async () => {
		await open('crew');
		await settled('[data-halo-crew-hero=gpt]');
		const gpt = q('[data-halo-crew-hero=gpt]').textContent;
		for (const one of ['正在忙', 'gpt-6.2-sol · main', '40 次调用', '90%']) expect(gpt).toContain(one);
		expect(q('[data-halo-crew-hero=index]').textContent).toContain('在岗');
		expect(q('.is-asleep [data-halo-crew-hero=qwen]')).toBeTruthy();
		expect(q('.is-asleep [data-halo-crew-hero=glm]')).toBeFalsy();
		q('[data-halo-crew-hero=gpt]').click();
		await sleep(20);
		expect(q('[data-halo-crew-sheet=gpt]').textContent).toContain('精答 7 次');
		expect(q('[data-halo-crew-sheet=gpt]').textContent).toContain('292 次，Lv.');
		expect(q('[data-halo-crew-sheet=gpt]').textContent).not.toMatch(/[{}]|undefined|NaN/);
		await press('好');
		for (const one of document.querySelectorAll<HTMLElement>('[data-halo-crew-hero]')) {
			one.click();
			await sleep(5);
			expect(q('[data-halo-crew-sheet]').textContent).not.toMatch(/[{}]|undefined|NaN/);
			await press('好');
		}
		q('[data-halo-crew-tab=line]').click();
		await sleep(20);
		expect(document.body.textContent).toContain('gpt-chat → gpt-6.2-sol');
		expect(document.body.textContent).toContain('gpt-image-2.6-sunburst（上游自报 gpt-image-2-codex） · main');
		expect(document.body.textContent).toContain('BAAI/bge-m3 · flow');
		expect(document.body.textContent).toContain('限流门神');
		q('[data-halo-crew-tab=use]').click();
		await sleep(20);
		expect(q('[data-halo-crew-room=answer]').textContent).toContain('7 次');
		q('[data-halo-crew-room=answer] .g-btn').click();
		expect(nav.goto).toHaveBeenCalledWith('/answer');
	});
	it('says why when the gateway cannot be read, and puts nobody to sleep for it', async () => {
		api.getOrbitCrew.mockResolvedValue({ ...book(), calls: null, offline: '插件没有回应' });
		await (await import('./crew-live')).loadCrew();
		await open('crew');
		await settled('[data-halo-crew-hero=hermes]');
		expect(document.body.textContent).toContain('插件没有回应');
		expect(q('.is-asleep')).toBeFalsy();
	});
	it('makes a boss of a real failure, fights it with a plan, and puts the line right after one more yes', async () => {
		const main = { route: 'r-main', provider: 'main', key_name: 'k1', target: 'gpt-6.2-sol', override: null, version: 1, priority: 0, manual: true, shared: ['gpt-pro'], reason: '' };
		const spare = { ...main, route: 'r-spare', provider: 'flow', key_name: 'k2', priority: 3, shared: [] };
		api.gatewayVersions.mockReset().mockImplementation(async (_t: string, action: string) =>
			action === 'list' ? { version: 7, rows: [{ alias: 'gpt-chat', target: 'gpt-6.2-sol', seen: [], mismatch: false }], history: [] }
				: action === 'route_list' ? { routes: [main, spare] }
				: action === 'route_test' ? { ms: 321 }
				: { ...main, priority: 4 }
		);
		const asked = (action: string) => api.gatewayVersions.mock.calls.filter((call) => call[1] === action).map((call) => call[2]);
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'coin.in': 500, 'gt.x.claude': 9000, 'gt.x.codex': 9000, 'gt.x.agy': 9000, 'gt.x.gpt': 9000 }, pref: { mute: true, 'gt.auto': true, 'gt.speed': 3 } });
		(globalThis as any).matchMedia = () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} });
		try {
			await open('gate');
			await settled('[data-halo-gate-tab=fault]');
			expect(q('[data-halo-gate-step="1"]').disabled).toBe(true);
			q('[data-halo-gate-tab=fault]').click();
			await sleep(20);
			expect(q('.fault').textContent).toContain('GPT（gpt-chat）被限流，9 次');
			q('[data-halo-gate-fault=limit]').click();
			await sleep(40);
			expect(q('[data-halo-repair=limit]').textContent).toContain('main · k1');
			expect(asked('route_test')).toHaveLength(0);
			q('[data-halo-repair-scout]').click();
			await sleep(30);
			expect(q('[data-halo-repair]').textContent).toContain('321 毫秒');
			q('[data-halo-repair-back]').click();
			await sleep(20);
			q('[data-halo-repair-fight]').click();
			await sleep(20);
			expect(asked('route_priority')).toHaveLength(0);
			q('[data-halo-gate-go]').click();
			await vi.waitFor(() => expect(q('[data-halo-gate-result]')).toBeTruthy(), 45_000);
			expect(q('[data-halo-gate-result]').dataset.haloGateResult).toBe('won');
			const { get } = await import('svelte/store');
			const { save } = await import('./save');
			const s = get(save);
			expect([s.n['gt.faults'], s.n['gt.won'], s.n['gt.fx.limit.gpt-chat']]).toEqual([1, 1, Math.floor(now) - 600]);
			expect(s.doc['gate.bag'].v.split(';')).toHaveLength(2);
			q('[data-halo-gate-carry]').click();
			await sleep(20);
			expect(q('[data-halo-repair]').textContent).toContain('从 0 改成 4');
			expect(q('[data-halo-repair]').textContent).toContain('gpt-pro 也会跟着变');
			expect(asked('route_priority')).toHaveLength(0);
			q('[data-halo-repair-sure]').click();
			await sleep(40);
			expect(asked('route_priority')).toEqual([expect.objectContaining({ route: 'r-main', version: 7, expected_priority: 0, priority: 4 })]);
			expect(q('[data-halo-repair]').textContent).toContain('+60');
			await press('好');
			expect(q('[data-halo-gate-fault=limit]')).toBeFalsy();
			expect(q('.fault').textContent).toContain('修好了');
		} finally {
			delete (globalThis as any).matchMedia;
		}
	}, 90_000);
	it("fills a window of the Hub, and says when it opens, changes size and goes", async () => {
		app = undefined; // launch.ts makes and ends its own
		const said: any[] = [];
		const parent = Object.getOwnPropertyDescriptor(window, 'parent');
		Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage: (m: any, to: string) => said.push([m, to]) } });
		try {
			const { config } = await import('$lib/stores');
			config.set({ hub_origin: 'https://hub.example' } as any);
			const { hubWindow } = await import('./ui');
			const { launchPath, leavePort } = await import('./launch');
			const last = () => said.at(-1);
			const port = (state: object) => [{ source: 'halowebui', type: 'port', ...state }, 'https://hub.example'];
			// an ordinary window tells nobody
			expect(launchPath('/port')).toBe(true);
			await vi.waitFor(() => expect(q('dialog.port')).toBeTruthy());
			await sleep(30);
			expect([said.length, q('dialog').classList.contains('is-bare')]).toEqual([0, false]);
			// it is open already: the Hub asks, and it goes there
			expect(launchPath('/port/city', true)).toBe(true);
			await sleep(30);
			expect(last()).toEqual(port({ open: true, wide: true }));
			expect(q('dialog').classList.contains('is-bare')).toBe(true);
			q('[aria-label="回星港"]').click();
			await sleep(20);
			expect(last()).toEqual(port({ open: true, wide: false }));
			// asked again while it is on screen: answered again
			const told = said.length;
			launchPath('/port', true);
			await sleep(20);
			expect(said.length).toBe(told + 1);
			leavePort();
			await sleep(20);
			expect(last()).toEqual(port({ open: false, away: false }));
			expect(q('dialog.port')).toBeFalsy();
			leavePort();
			// gone to a page: the Hub shows it in its chat tab
			launchPath('/port', true);
			await vi.waitFor(() => expect(last()).toEqual(port({ open: true, wide: false })));
			const { portGo } = await import('./ui');
			const { get } = await import('svelte/store');
			get(portGo)?.('/workspace/notes');
			await sleep(20);
			expect(last()).toEqual(port({ open: false, away: true }));
			expect(nav.goto).toHaveBeenCalledWith('/workspace/notes');
			expect(get(hubWindow)).toBe(0);
			config.set(undefined as any);
		} finally {
			if (parent) Object.defineProperty(window, 'parent', parent);
		}
	});
	it('asks before a fight is left, and lets one dress a partner', async () => {
		await open('gate');
		await settled('[data-halo-gate-step="0"]');
		q('[data-halo-gate-step="0"]').click();
		await sleep(20);
		q('[data-halo-gate-go]').click();
		await sleep(30);
		q('header [aria-label="关闭游戏"]').click();
		await sleep(20);
		expect(closed).toBe(0);
		q('.g-sheet .g-acts .g-btn:last-child').click();
		await sleep(30);
		expect(q('[data-halo-gate-fight]')).toBeFalsy();
		const { rollGear, putBag } = await import('./gate-data');
		const { change } = await import('./save');
		change((s) => putBag(s, [rollGear('a', () => 0.3, 1, 0, 0)]));
		q('[data-halo-gate-tab=crew]').click();
		await sleep(20);
		q('[data-halo-gate-dress]').click();
		await sleep(20);
		expect(q('[data-halo-gate-slot="0"]').getAttribute('aria-label')).toContain('勇者远征');
		q('[data-halo-gate-tab=bag]').click();
		await sleep(20);
		expect(q('[data-halo-gate-gear=a] .by')).toBeTruthy();
	});
});
