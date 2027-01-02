/* eslint-disable @typescript-eslint/no-explicit-any -- the test DOM is untyped */
// 找茬审片: the folded list on a task's card, the play under the player, and what it leaves behind.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(), getOrbitToday: vi.fn() }));
const studio = vi.hoisted(() => ({ replyVideoTask: vi.fn(), getVideoTask: vi.fn(), getVideoPage: vi.fn() }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('$lib/apis/video-studio', () => studio);
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = Math.floor(Date.now() / 1000);
const empty = () => ({ n: {}, lo: {}, own: [], day: {}, pref: { mute: true }, doc: {}, at: 1 }) as any;
const task = {
	chatId: 'c1', messageId: 'm1', state: 'done', endedAt: now - 600, title: '静夜思',
	videos: [{ id: 'v1', fileId: 'f1', name: 'a.mp4', title: '' }],
	review: {
		checked: '已查', fileIds: ['f1'],
		findings: [
			{ at: 12.5, end: 16, sure: true, text: '画面静止：3.5 秒没有变化', version: '' },
			{ at: 62, end: 62, sure: false, text: '画面与旁白：对不上', version: '' }
		]
	}
} as any;
const video = { ...task.videos[0], chatId: 'c1', url: '/v' };

let apps: any[] = [];
const q = (selector: string) => document.querySelector(selector) as any;
const all = (selector: string) => Array.from(document.querySelectorAll(selector)) as any[];
const text = () => document.body.textContent?.replace(/\s+/g, ' ') ?? '';
const press = async (words: string) => {
	const b = all('button').find((el) => el.textContent?.includes(words));
	expect(b, words).toBeTruthy();
	b.click();
	await sleep(30);
};
const savedNow = async () => {
	const { get } = await import('svelte/store');
	const { coinsOf, save, num } = await import('./save');
	const s = get(save);
	return { coins: coinsOf(s), still: num(s, 'why.still'), s };
};
/** a player that is only its clock */
const fakePlayer = () => {
	const heard: Record<string, () => void> = {};
	return {
		currentTime: 5, duration: 90, paused: false, seeking: false, videoWidth: 1920, videoHeight: 1080,
		play: vi.fn(async () => {}), pause: vi.fn(),
		addEventListener: (name: string, fn: () => void) => (heard[name] = fn),
		removeEventListener: vi.fn(),
		at(seconds: number) { this.currentTime = seconds; heard.timeupdate?.(); },
		end() { heard.ended?.(); }
	};
};

beforeEach(async () => {
	localStorage.clear();
	localStorage.token = 'tok';
	api.getOrbitState.mockReset().mockImplementation(async () => empty());
	api.saveOrbitState.mockReset().mockImplementation(async (_t: string, s: unknown) => s);
	api.getOrbitToday.mockReset().mockResolvedValue({});
	studio.replyVideoTask.mockReset().mockResolvedValue({ ...task, state: 'running', messageId: 'm2', review: null });
	studio.getVideoPage.mockReset().mockResolvedValue({ items: [], next: null });
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u1', role: 'user' } as any);
	stores.settings.set({} as any);
});
afterEach(async () => {
	apps.forEach((app) => app.$destroy());
	apps = [];
	document.body.innerHTML = '';
	vi.resetModules();
	Object.values(toasts).forEach((fn) => fn.mockReset());
});

describe('自动审片 on the card', () => {
	const card = async (props: Record<string, unknown> = {}) => {
		const { default: Reply } = await import('../workspace/VideoTaskReply.svelte');
		const app = new Reply({ target: document.body, props: { task, ...props } as any });
		apps.push(app);
		const heard = vi.fn();
		app.$on('hunt', heard);
		await sleep(60);
		return heard;
	};
	it('keeps every finding to itself until one has looked, or asks for the list', async () => {
		const heard = await card();
		for (let i = 0; i < 80 && !q('[data-halo-hunt-gate]'); i++) await sleep(25); // (loaded when needed)
		expect(text()).toContain('自动审片找出 2 处');
		expect(document.body.innerHTML).not.toMatch(/画面静止|对不上|0:12/);
		expect(q('[data-video-task-findings-send]')).toBeFalsy();
		expect(q('[data-video-task-revise-open]')).toBeTruthy();
		await press('找茬');
		expect(heard).toHaveBeenCalledOnce();
		await press('直接看');
		expect(all('[data-video-task-finding]').map((box) => box.checked)).toEqual([true, false]);
		expect(q('[data-video-task-findings-send]').textContent).toContain('返工选中的 1 处');
		// asked for once: another card of the same round, here or on another device, is open too
		apps.pop().$destroy();
		document.body.innerHTML = '';
		await card();
		expect(text()).toContain('画面静止');
		expect((await savedNow()).coins).toBe(0);
	});
	it('is as before with 游戏点缀 off, for an old video and for a review that found nothing', async () => {
		const stores = await import('$lib/stores');
		stores.settings.set({ playLayer: false } as any);
		await card();
		expect(text()).toContain('画面静止');
		stores.settings.set({} as any);
		document.body.innerHTML = '';
		await card({ task: { ...task, endedAt: now - 20 * 86400 } });
		expect(text()).toContain('画面静止');
		document.body.innerHTML = '';
		await card({ task: { ...task, review: { ...task.review, findings: [] } } });
		expect(text()).toContain('未发现需要返工的问题');
	});
});

describe('找茬审片', () => {
	const open = async () => {
		const { default: Hunt } = await import('./VideoHunt.svelte');
		const player = fakePlayer();
		const app = new Hunt({ target: document.body, props: { owner: 'u1', video, task, player } as any });
		apps.push(app);
		const updated = vi.fn();
		const closed = vi.fn();
		app.$on('updated', updated);
		app.$on('close', closed);
		await sleep(40);
		return { player, updated, closed };
	};
	const mark = async (player: ReturnType<typeof fakePlayer>, at: number) => {
		player.at(at);
		q('[data-halo-hunt-press]').click();
		await sleep(10);
	};
	it('marks without stopping, asks what it was, compares, and sends what is picked', async () => {
		const { player, updated, closed } = await open();
		expect(player.currentTime).toBe(0);
		expect(document.body.innerHTML).not.toMatch(/画面静止|对不上：/);
		await mark(player, 14);
		await mark(player, 14.4); // the same thing pressed twice
		await mark(player, 40);
		await mark(player, 70);
		expect(text()).toContain('已标 3 处');
		await press('撤销');
		expect(text()).toContain('已标 2 处');
		expect(player.pause).not.toHaveBeenCalled();
		player.at(88);
		player.end();
		await sleep(20);
		expect(all('[data-halo-hunt="why"] li')).toHaveLength(2);
		all('.chips')[0].querySelectorAll('button')[0].click();
		await sleep(20);
		await press('对答案');
		expect(text()).toContain('你们都找到 1 处');
		expect(text()).toContain('它找到 2 处，你标了 2 处');
		expect(text()).toContain('+75');
		// what it was sure of and one's own are ticked, what it only suspects is not
		expect(all('.row input').map((box) => box.checked)).toEqual([true, false, true]);
		await press('疑似 · 看过，没事');
		expect(all('.row input')[1].disabled).toBe(true);
		await press('按选中的 2 处再改一版');
		const [, chatId, form] = studio.replyVideoTask.mock.calls[0];
		expect([chatId, form.action, form.expectedRef]).toEqual(['c1', 'again', 'm1']);
		expect(form.text).toContain('- 0:12.5–0:16.0 画面静止：3.5 秒没有变化（我也看到了：画面卡住）');
		expect(form.text).toContain('0:40.0');
		expect(form.text).not.toContain('对不上');
		expect([updated.mock.calls.length, closed.mock.calls.length]).toEqual([1, 1]);
		const { coins, still, s } = await savedNow();
		expect([coins, still]).toEqual([75, 1]);
		expect([s.n['perk.hunt'], s.n['hunt.hit']]).toEqual([1, 1]);
		// watched: one of 今日三件事 on the days that ask for it
		expect(Object.values(s.day as Record<string, Record<string, number>>)[0].vid).toBe(1);
	});
	it('lays what one wanted to look at next to the player, and says what was not marked', async () => {
		const { clapperTaskKey, saveClapperChecks } = await import('./video-clapper');
		saveClapperChecks(clapperTaskKey(task.chatId, 0), [
			{ id: 'sub', tag: '字幕', label: '字幕有无错字、漏字或断行遮挡', verdict: 'pending' },
			{ id: 'bgm', tag: '配乐', label: '背景音乐音量是否盖过解说', verdict: 'pending' }
		]);
		const { player } = await open();
		player.at(14);
		(all('[data-halo-hunt-wanted] button')[0] as any).click();
		await sleep(10);
		expect(text()).toContain('已标 1 处');
		await press('看完了，对答案');
		expect((q('[data-halo-hunt="why"] input') as any).value).toBe('字幕错');
		await press('对答案');
		expect(text()).toContain('你想盯的「配乐」没有标，当作没问题');
	});

	it('pays nothing for pressing 直接看答案 at once, and the marks stay for the next time', async () => {
		const first = await open();
		await mark(first.player, 30);
		await press('直接看答案');
		expect(text()).toContain('这次一处都没撞上');
		expect((await savedNow()).coins).toBe(0);
		expect((await savedNow()).s.n['perk.hunt']).toBeUndefined();
		studio.replyVideoTask.mockRejectedValue({ status: 409, detail: 'busy' });
		await press('再改一版');
		expect(toasts.error).toHaveBeenCalledWith('这一版已经在改了，你的标记还留着');
		apps.pop().$destroy();
		document.body.innerHTML = '';
		await open();
		expect(text()).toContain('已标 1 处');
	});
});

describe('审一部视频', () => {
	it('takes its place only on its days, when a fresh video waits, and stays for that day', async () => {
		const { missionsNow, missionsOf, videoSlot, giveVideoDay, missionDone } = await import('./orbit');
		const { emptySave } = await import('./save');
		const { dayKey } = await import('./rand');
		const days = Array.from({ length: 400 }, (_, i) => dayKey(i));
		const asked = days.filter((day) => videoSlot(day) !== null);
		expect(asked.length).toBeGreaterThan(50);
		expect(asked.length).toBeLessThan(140);
		const s = emptySave();
		expect(missionsNow(s, asked[0])).toEqual(missionsOf(asked[0]));
		vi.useFakeTimers({ now: new Date(`${asked[0]}T10:00:00`) });
		try {
			giveVideoDay(s);
			const list = missionsNow(s, asked[0]);
			expect(list[videoSlot(asked[0])!].key).toBe('vid');
			expect(list.filter((m, i) => m !== missionsOf(asked[0])[i] && m.key !== missionsOf(asked[0])[i].key)).toHaveLength(1);
			expect(missionDone(s, list[videoSlot(asked[0])!], {})).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('常改的地方', () => {
	it('is offered after ten times, put in only when asked, and left alone after 不用', async () => {
		api.getOrbitState.mockImplementation(async () => ({ ...empty(), n: { 'why.sub': 11, 'why.fast': 4 } }));
		const { default: UsualFix } = await import('./UsualFix.svelte');
		const app = new UsualFix({ target: document.body, props: { owner: 'u1', idea: '做个视频' } });
		apps.push(app);
		const add = vi.fn();
		app.$on('add', (e: CustomEvent<string>) => add(e.detail));
		await sleep(40);
		expect(text()).toContain('你常改字幕（11 次），要写进要求吗？');
		expect(add).not.toHaveBeenCalled();
		await press('写进去');
		expect(add).toHaveBeenCalledWith('字幕逐句核对，错字和断句都要检查。');
		await press('不用');
		expect(q('[data-halo-usual-fix]')).toBeFalsy();
	});
});
