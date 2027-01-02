/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// The games' touches on HaloWebUI's own pages: the ship of a running task, the crate under its
// report, the day's three things, the albums over the gallery, a team's raid, the wardrobe.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const now = Math.floor(Date.now() / 1000);
const empty = () => ({ n: {} as Record<string, number>, lo: {}, own: [] as string[], day: {} as Record<string, Record<string, number>>, pref: { mute: true } as Record<string, unknown>, doc: {}, at: 1 });
const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(), getRunnerVoyages: vi.fn(), getOrbitToday: vi.fn() }));
const teams = vi.hoisted(() => ({ sendTeamMessage: vi.fn() }));
const studio = vi.hoisted(() => ({ getGalleryAlbums: vi.fn(), sortGalleryAlbums: vi.fn() }));
const nav = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
const opened = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/image-studio', () => studio);
vi.mock('$lib/apis/teams', () => teams);
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('$app/navigation', () => nav);
vi.mock('./launch', () => opened);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let app: any;
let coins = 0;
const q = (selector: string) => document.querySelector(selector) as any;
const all = (selector: string) => Array.from(document.querySelectorAll(selector)) as any[];
const text = () => document.body.textContent?.replace(/\s+/g, ' ') ?? '';
const press = async (words: string) => {
	const b = all('button').find((el) => el.textContent?.includes(words));
	expect(b, words).toBeTruthy();
	b.click();
	await sleep(30);
};
async function show(load: () => Promise<any>, props: Record<string, unknown>) {
	const { default: Component } = await load();
	app = new Component({ target: document.body, props: { owner: 'u1', ...props } });
	await sleep(40);
}
const balance = async () => {
	const { get } = await import('svelte/store');
	const { coinsOf, save } = await import('./save');
	return coinsOf(get(save));
};

beforeEach(() => {
	const g = globalThis as any;
	g.localStorage.clear?.();
	g.localStorage.token = 'tok';
	coins = 0;
	teams.sendTeamMessage.mockReset();
	api.getOrbitState.mockReset().mockResolvedValue({ ...empty(), n: { 'coin.in': coins } });
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getRunnerVoyages.mockReset().mockResolvedValue({ live: true, running: [], voyages: [] });
	api.getOrbitToday.mockReset().mockResolvedValue({});
	studio.getGalleryAlbums.mockReset();
	studio.sortGalleryAlbums.mockReset().mockResolvedValue({ sorted: 0, left: 0 });
	nav.goto.mockClear();
	opened.launch.mockClear();
});
afterEach(async () => {
	app?.$destroy();
	document.body.innerHTML = '';
	const { closeSave } = await import('./save');
	closeSave();
	(await import('./voyages')).voyages.set([]);
	(await import('./today')).todayCounts.set({});
	vi.resetModules();
});

describe('任务条的航程', () => {
	const flight = (more: Record<string, unknown>) => show(() => import('./Flight.svelte'), { runId: 'r1', agent: 'codex', step: 20, quiet: 0, ...more });
	it('flies on with every report, and never says how much is left', async () => {
		await flight({});
		expect(text()).toContain('飞过 1 颗');
		expect(text()).not.toMatch(/%/);
		const before = q('.rail').getAttribute('style');
		app.$set({ step: 25 });
		await sleep(10);
		expect(q('.rail').getAttribute('style')).not.toBe(before);
		q('.lane').click();
		expect(opened.launch).toHaveBeenCalledWith('port');
		q('.face').click();
		expect(opened.launch).toHaveBeenCalledWith('wardrobe');
	});
	it('lies at anchor when nothing is heard, and wears what was bought', async () => {
		api.getOrbitState.mockResolvedValue({ ...empty(), own: ['w.ship-4', 'w.pet-dog'], pref: { 'w.ship1': 'ship-4', 'w.pet': 'pet-dog' } });
		await flight({ quiet: 9 });
		expect(text()).toContain('抛锚了，9 分钟没有消息');
		expect(q('.hull').getAttribute('src')).toContain('craft-4');
		expect(q('.pet').getAttribute('src')).toContain('pet-dog');
		expect(q('.anchor')).toBeTruthy();
	});
	it('leaves the strip alone for a runner that is no pilot', async () => {
		await flight({ agent: 'somebody' });
		expect(q('.flight')).toBeFalsy();
	});
});

describe('报告下面的验收', () => {
	const below = (more: Record<string, unknown> = {}) => show(() => import('./ReportCheck.svelte'), { runId: 'run-a1', agent: 'officlaude', owner: 'u1', crateAt: now, ...more });
	it('is one strip for all that waits, and opens into its parts', async () => {
		await below({ review: { reviewerWho: 2, authorWho: 1 }, asked: '把页面改成动画风，适配折叠屏，补上测试', reportText: '页面改成动画风了' });
		const strip = q('[data-halo-report-check]');
		expect(strip.textContent).toContain('补给箱没开 · 复核还没评 · 要求核对了 0/');
		expect(q('[data-halo-report-crate]')).toBeFalsy();
		expect(q('[data-halo-task-bingo]')).toBeFalsy();
		strip.click();
		await sleep(60);
		expect(q('[data-halo-report-crate]')).toBeTruthy();
		expect(q('[data-halo-bingo-grid]')).toBeTruthy();
		q('[data-halo-review-pick="plus"]').click();
		await sleep(30);
		expect(strip.textContent).not.toContain('复核还没评');
		strip.click();
		await sleep(30);
		expect(q('[data-halo-report-crate]')).toBeFalsy();
	});
	it('needs no strip for a single thing, nor for a request of one point', async () => {
		await below({ asked: '早上好' });
		expect(q('[data-halo-report-check]')).toBeFalsy();
		expect(q('[data-halo-report-crate]')).toBeTruthy();
	});
});

describe('报告下面的补给箱', () => {
	const report = (more: Record<string, unknown> = {}) => show(() => import('./ReportCrate.svelte'), { runId: 'run-a1', agent: 'officlaude', at: now, ...more });
	it('stands in the message without being sized as one of its pictures', async () => {
		const { readFileSync } = await import('node:fs');
		await report();
		expect(q('[data-halo-report-crate]').className).toMatch(/not-prose.*halo-own-size/);
		const rules = readFileSync('src/app.css', 'utf8').match(/^\s*\.markdown-prose img[^.{]*(?:\{|\(.*\{)$/gm) ?? [];
		expect(rules.length).toBe(2);
		for (const rule of rules) expect(rule).toContain(':not(:where(.halo-own-size *))');
	});
	it('is the task’s own crate, opened once, and shows the same when looked at again', async () => {
		api.getRunnerVoyages.mockResolvedValue({ live: true, running: [], voyages: [{ id: 'run', run: 'run-a1', agent: 'officlaude', at: now - 900, duration_s: 900, tool_calls: 62 }] });
		await report();
		expect(q('.post')).toBeFalsy();
		expect(text()).toContain('Claude 带回一个补给箱');
		expect(text()).toContain('飞过 4 颗星球');
		q('[aria-label="打开补给箱"]').click();
		await sleep(600);
		const got = await balance();
		expect(got).toBeGreaterThan(60);
		expect(text()).toContain('沿途捡到 20');
		// and the stamp it brought leads to the book
		expect(text()).toContain('贴进集邮册了');
		q('.post').click();
		expect(opened.launch).toHaveBeenCalledWith('stamps');
		expect(q('[aria-label="打开补给箱"]')).toBeFalsy();
		app.$destroy();
		document.body.innerHTML = '';
		const sent = api.saveOrbitState.mock.calls.at(-1)?.[1];
		api.getOrbitState.mockResolvedValue(sent);
		await report();
		expect(text()).toContain(`+${got}`);
		expect(q('[aria-label="打开补给箱"]')).toBeFalsy();
	});
	it('is a small parcel when the task has brought its crate already', async () => {
		await report();
		expect(text()).toContain('续航包裹');
		q('[aria-label="打开补给箱"]').click();
		await sleep(600);
		expect(await balance()).toBeLessThanOrEqual(40);
	});
	it('opens all the same when the server cannot be asked', async () => {
		api.getOrbitState.mockRejectedValue(new Error('down'));
		api.getRunnerVoyages.mockRejectedValue(new Error('down'));
		await report();
		q('[aria-label="打开补给箱"]').click();
		await sleep(600);
		expect(await balance()).toBeGreaterThan(0);
	});
});

describe('新对话页的今日三件事', () => {
	it('stays one line until opened, leads to where a thing is done, and pays what was done', async () => {
		const { missionsOf } = await import('./orbit');
		const { dayKey } = await import('./rand');
		const [first, second] = missionsOf(dayKey(), true);
		await show(() => import('./TodayRow.svelte'), { tasks: true });
		expect(text()).toContain('今日三件事 0/3');
		expect(all('li')).toHaveLength(0);
		q('.head').click();
		await sleep(20);
		expect(all('li')).toHaveLength(4);
		await press('去做');
		expect(nav.goto).toHaveBeenCalledWith(first.href);
		const { todayCounts } = await import('./today');
		todayCounts.set(Object.fromEntries([first, second].flatMap((m) => (m.real ? [[m.real, 3]] : []))));
		const { addToday, change } = await import('./save');
		change((s) => [first, second].forEach((m) => !m.real && addToday(s, m.key)));
		await sleep(10);
		expect(text()).toContain('今日三件事 2/3');
		await press('领 240');
		expect(await balance()).toBe(240);
		expect(all('.claim')).toHaveLength(0);
	});
});

describe('图库的画册', () => {
	const albums = (count: number) => ({
		unsorted: 0,
		albums: [
			{ id: 'sword', name: '仙侠剑客', count, recent: [...Array(Math.min(9, count)).keys()].map((i) => ({ id: `p${count - i}`, url: `/api/v1/files/f${count - i}/content` })) },
			{ id: 'food', name: '美食小馆', count: 0, recent: [] }
		]
	});
	it('shows the page being filled, oldest first, and takes a missing subject to the workbench', async () => {
		studio.getGalleryAlbums.mockResolvedValue(albums(11));
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'al.sword': 1 } });
		const onPreview = vi.fn(), onDraw = vi.fn();
		await show(() => import('./AlbumShelf.svelte'), { onPreview, onDraw });
		q('[data-halo-album="sword"]').click();
		await sleep(20);
		expect(text()).toContain('第 2 页');
		expect(all('ol img').map((i) => i.getAttribute('src')).join()).toMatch(/f10\b.*f11\b/);
		expect(all('.blank')).toHaveLength(7);
		all('ol button')[0].click();
		expect(onPreview).toHaveBeenCalledWith('p10');
		all('.blank')[0].click();
		expect(onDraw.mock.calls[0][0].prompt.length).toBeGreaterThan(15);
	});
	it('keeps a full page open until it is rewarded, then turns it', async () => {
		studio.getGalleryAlbums.mockResolvedValue(albums(9));
		await show(() => import('./AlbumShelf.svelte'), { picked: 'sword', onPreview: vi.fn(), onDraw: vi.fn() });
		expect(all('ol img')).toHaveLength(9);
		await press('领 80 和头像框');
		expect(await balance()).toBe(80);
		expect(text()).toContain('第 2 页');
		expect(all('.blank')).toHaveLength(9);
	});
	it('has the task model read the new ones, and stops when it cannot', async () => {
		studio.getGalleryAlbums.mockResolvedValue({ ...albums(3), unsorted: 50 });
		studio.sortGalleryAlbums.mockResolvedValueOnce({ sorted: 40, left: 10 }).mockResolvedValueOnce({ sorted: 0, left: 10 });
		const onSorted = vi.fn();
		await show(() => import('./AlbumShelf.svelte'), { picked: 'sword', onPreview: vi.fn(), onDraw: vi.fn(), onSorted });
		expect(studio.sortGalleryAlbums).toHaveBeenCalledTimes(2);
		expect(onSorted).toHaveBeenCalledTimes(1);
	});
	it('shows nothing when the server has no albums: the gallery stands without it', async () => {
		studio.getGalleryAlbums.mockRejectedValue(new Error('404'));
		await show(() => import('./AlbumShelf.svelte'), { onPreview: vi.fn(), onDraw: vi.fn() });
		expect(q('[data-halo-albums]')).toBeFalsy();
	});
});

describe('协作台的闯关条', () => {
	const task = (id: string, seq: number, more = {}) => ({ id, key: id, seq, title: `做 ${id}`, executor: 'codex', attempts: 1, parents: [], ...more });
	it('follows the work, opens a task, and settles once it is accepted', async () => {
		const onPick = vi.fn();
		const tasks = [task('t2', 2, { parents: ['t1'], title: '审阅修复', attempts: 4, failed_runs: 1 }), task('t1', 1)];
		await show(() => import('./RaidStrip.svelte'), {
			teamId: 'team-9',
			tasks,
			states: new Map([['t1', { status: 'done', sub_status: 'done' }], ['t2', { status: 'running', sub_status: 'running' }]]),
			onPick
		});
		expect(text()).toContain('第 2 / 3 关');
		expect(text()).toContain('正在打「审阅修复」');
		expect(text()).toContain('回血');
		all('li button')[1].click();
		expect(onPick).toHaveBeenCalledWith('t2');
		app.$set({
			states: new Map([['t1', { status: 'done', sub_status: 'done' }], ['t2', { status: 'done', sub_status: 'done' }]]),
			acceptance: { status: 'ready', verdict: 'met' },
			finishedAt: now + 9e6
		});
		await sleep(10);
		expect(text()).toContain('通关 · 回血 1 次');
		await press('结算 255');
		expect(await balance()).toBe(255);
		expect(text()).toContain('战利品已收');
	});

	it('is a fight of the party while the team works: whoever waits for you, the road on demand, the release last', async () => {
		const onNeed = vi.fn();
		const tasks = [task('t1', 1, { member: '阿规', step: 'plan', step_label: '规划' }), task('t2', 2, { member: '阿端', step: 'backend', step_label: '后端开发', parents: ['t1'] })];
		const at = (two: string) => new Map([['t1', { status: 'done', sub_status: 'done' }], ['t2', { status: two === 'done' ? 'done' : 'running', sub_status: two }]]);
		await show(() => import('./RaidStrip.svelte'), {
			teamId: 'team-5', big: true, live: true, tasks, states: at('running'), phase: 'running', onNeed, startedAt: Date.now() / 1000 - 65,
			activity: new Map([['阿端', { text: '改接口', ts: 5 }]]), needs: new Map()
		});
		expect(q('[data-halo-raid-fight]').textContent).toContain('第 2 / 3 关 · 后端开发');
		expect(q('.say').textContent).toBe('改接口');
		expect(all('.party li').map((li) => li.className.match(/is-\w+/)?.[0])).toEqual(['is-ok', 'is-on', 'is-wait']);
		expect(q('[data-halo-raid]')).toBeFalsy();
		q('[data-halo-raid-road]').click();
		await sleep(10);
		expect(all('[data-halo-raid] li')).toHaveLength(3);
		app.$set({ states: at('waiting_user'), needs: new Map([['t2', { kind: 'reply', text: '用哪个库？' }]]) });
		await sleep(10);
		expect(q('.say').textContent).toBe('用哪个库？');
		expect(q('[data-halo-battle]').dataset.mood).toBe('pause');
		q('[data-halo-raid-need]').click();
		expect(onNeed).toHaveBeenCalledWith('t2', 'reply');
		app.$set({
			states: at('done'), needs: new Map(), phase: 'completed', acceptance: { status: 'ready', verdict: 'met' }, finishedAt: now + 9e6,
			deploy: { status: 'running', steps: [{ key: 'ci', label: '等 CI', status: 'running', detail: '7/11' }] }
		});
		await sleep(10);
		expect(q('[data-halo-raid-fight]').textContent).toContain('第 4 / 4 关 · 发布');
		expect(q('.say').textContent).toBe('等 CI：7/11');
		// shown only: the spoils are those of the raid
		await press('结算 315');
		expect(await balance()).toBe(315);
	});

	describe('押一关', () => {
		const loop = (fix: object = {}) => [
			task('t1', 1, { step: 'dev', step_label: '后端开发' }),
			task('t2', 2, { step: 'frontend', step_label: '前端开发', parents: ['t1'] }),
			task('t3', 3, { step: 'review', step_label: '审阅', parents: ['t2'] }),
			task('t4', 4, { step: 'fix', step_label: '修复', parents: ['t3'], ...fix })
		];
		const at = (...subs: string[]) => new Map(subs.map((sub, i) => [`t${i + 1}`, { status: sub === 'done' ? 'done' : 'running', sub_status: sub }]));
		it('lights the stages that can be bet on, reminds one that has not started, and pays either way', async () => {
			const onPick = vi.fn();
			teams.sendTeamMessage.mockResolvedValue({ comment_id: 1, delivery: 'next' });
			await show(() => import('./RaidStrip.svelte'), { teamId: 'team-7', tasks: loop(), states: at('running', 'waiting_deps'), phase: 'running', onPick });
			await press('押一关');
			const stages = () => all('ol li button');
			expect(stages().map((b) => b.disabled)).toEqual([false, false, true, true, true]);
			stages()[0].click();
			await sleep(20);
			expect(q('[data-halo-bet-sheet]').textContent).toContain('它已经开工了，这次只押，不提醒');
			await press('换一关');
			stages()[1].click();
			await sleep(20);
			expect(onPick).not.toHaveBeenCalled();
			expect(q('[data-halo-bet-sheet] textarea').value).toContain('把怎么验证的写进结果');
			await press('押下');
			expect(teams.sendTeamMessage.mock.calls.map((call: unknown[]) => call.slice(1))).toEqual([['team-7', 't2', expect.stringContaining('这一步用户最不放心')]]);
			expect(text()).toContain('押了「前端开发」，等它过审');
			expect(q('.hand')).toBeTruthy();
			// changed, without a reminder
			await press('改押');
			stages()[0].click();
			await sleep(20);
			await press('押下');
			expect(teams.sendTeamMessage).toHaveBeenCalledTimes(1);
			expect(text()).toContain('押了「后端开发」');
			stages()[0].click();
			expect(onPick).toHaveBeenCalledWith('t1');
			app.$set({ states: at('done', 'done', 'done', 'running') });
			await sleep(20);
			expect(text()).toContain('等它过审');
			expect(q('[data-halo-bet]')).toBeFalsy();
			app.$set({ states: at('done', 'done', 'done', 'done') });
			await sleep(20);
			expect(text()).toContain('押中了，「后端开发」被打回 1 次');
			await press('收下 60');
			expect(await balance()).toBe(60);
			const { num, save } = await import('./save');
			const { get } = await import('svelte/store');
			expect([num(get(save), 'perk.bet'), num(get(save), 'bet.hit')]).toEqual([1, 1]);
			expect(q('[data-halo-bet-line]')).toBeFalsy();
		});
		it('keeps the bet when the reminder does not get through, and pays less when it passed at once', async () => {
			teams.sendTeamMessage.mockRejectedValue(new Error('offline'));
			await show(() => import('./RaidStrip.svelte'), { teamId: 'team-8', tasks: loop({ result: '无需修复：T3 审阅结论为通过，自动跳过。' }), states: at('queued', 'waiting_deps'), phase: 'running' });
			await press('押一关');
			all('ol li button')[0].click();
			await sleep(20);
			await press('押下');
			expect(text()).toContain('押了「后端开发」');
			app.$set({ states: at('done', 'done', 'done', 'done') });
			await sleep(20);
			expect(text()).toContain('「后端开发」一次就过了');
			await press('收下 20');
			expect(await balance()).toBe(20);
		});
		it('is not there for a team that ended', async () => {
			await show(() => import('./RaidStrip.svelte'), { teamId: 'team-6', tasks: loop(), states: at('stopped', 'waiting_deps'), phase: 'stopped' });
			expect(q('[data-halo-raid]')).toBeTruthy();
			expect(q('[data-halo-bet]')).toBeFalsy();
		});
	});
});

describe('装扮间', () => {
	it('sells for stars, puts it on for the pilot picked, and takes it off', async () => {
		api.getOrbitState.mockResolvedValue({ ...empty(), n: { 'coin.in': 1000 } });
		const { openSave, save } = await import('./save');
		const { get } = await import('svelte/store');
		await openSave('u1');
		await show(() => import('./Wardrobe.svelte'), {});
		await press('Codex');
		const item = (name: string) => all('.item').find((el) => el.textContent.includes(name));
		item('纸飞机').querySelector('.g-btn').click();
		await sleep(10);
		expect(await balance()).toBe(700);
		expect(get(save).pref['w.ship1']).toBe('ship-5');
		expect(get(save).pref['w.ship0']).toBeUndefined();
		item('银河列车').querySelector('.g-btn').click();
		await sleep(10);
		expect(text()).toContain('还差 500 星币');
		await press('头像框');
		item('剑与云').querySelector('.g-btn').click();
		await sleep(10);
		expect(text()).toContain('集满一页');
		item('橘猫耳').querySelector('.g-btn').click();
		await sleep(10);
		expect(get(save).pref['w.frame1']).toBe('frame-1');
		item('橘猫耳').querySelector('.g-btn').click();
		await sleep(10);
		expect(get(save).pref['w.frame1']).toBe('');
		expect(await balance()).toBe(300);
	});
});

describe('深度研究的星图', () => {
	const planets = (status: string, missing: string[] = []) => [
		{ id: 'q1', title: '价格走势', text: '', status: 'done', sources: [1], findings: 2, missing: [] },
		{ id: 'q2', title: '电芯区别', text: '', status, sources: [2], findings: 1, missing }
	];
	it('keeps what is open in fog, and pays once for the one that was cleared', async () => {
		await show(() => import('./StarMap.svelte'), { questions: planets('thin', ['循环寿命']), runId: 'run-1' });
		expect(all('[data-halo-star-map] li').map((li) => li.getAttribute('data-clear'))).toEqual(['true', 'false']);
		expect(q('[data-halo-star-coins]')).toBeFalsy();
		app.$set({ questions: planets('done'), digs: [{ q: 'q2', at: Date.now(), cleared: true }] });
		await sleep(20);
		expect(all('[data-halo-star-map] li').map((li) => li.getAttribute('data-clear'))).toEqual(['true', 'true']);
		const before = await balance();
		await press('收下 40 星币');
		expect((await balance()) - before).toBe(40);
		expect(text()).toContain('收到 40 星币');
		expect(q('[data-halo-star-coins]')).toBeFalsy();
	});
	it('a dig that did not clear it, or one from weeks ago, pays nothing', async () => {
		const at = Date.now();
		await show(() => import('./StarMap.svelte'), {
			questions: planets('thin', ['循环寿命']), runId: 'run-2',
			digs: [{ q: 'q2', at, cleared: false }, { q: 'q1', at: at - 20 * 86400_000, cleared: true }]
		});
		expect(q('[data-halo-star-coins]')).toBeFalsy();
	});
});
