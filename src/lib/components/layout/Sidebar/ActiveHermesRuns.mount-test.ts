// The sidebar's 运行中 list: a background runner can be stopped from its row without
// opening the chat, with the same two-press confirm as the chat banner.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ stopHermesBackgroundRunner: vi.fn() }));
const toast = vi.hoisted(() => ({
	success: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warning: vi.fn()
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$lib/apis/hermes', () => api);
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RUN = {
	run_id: '20261009-195500-a1b2c3d4',
	chat_id: 'chat-9',
	title: '部署 HaloWebUI',
	agent: 'reclaude',
	model: 'claude-example',
	reasoning_effort: 'high',
	status: 'running',
	started_at: Date.now() / 1000 - 300,
	step: 4,
	last_activity: '在做：跑测试',
	updated_at: Date.now() / 1000
};

let app: any;
let target: any;

const mount = async (compact = false) => {
	const stores = await import('$lib/stores');
	stores.chatId.set('another-chat');
	stores.hermesActiveRuns.set([]);
	stores.hermesBackgroundRuns.set([{ ...RUN }]);
	const { default: Runs } = await import('./ActiveHermesRuns.svelte');
	target = document.createElement('div');
	document.body.appendChild(target);
	const i18n = writable({ t: (s: string) => s });
	app = new Runs({ target, props: { compact }, context: new Map<string, any>([['i18n', i18n]]) });
	await sleep(10);
	return stores;
};
const button = () => target.querySelector('[data-halo-hermes-background-stop]') as any;

// Folder pulls in a large module graph; transform it once, outside the tests' time limit.
beforeAll(async () => {
	await import('./ActiveHermesRuns.svelte');
}, 120_000);

beforeEach(async () => {
	const stores = await import('$lib/stores');
	stores.workActivity.set([]);
	stores.hermesUnreadChatIds.set(new Set());
	(globalThis as any).localStorage.token = 'tok';
	api.stopHermesBackgroundRunner.mockReset();
	toast.success.mockReset();
	toast.error.mockReset();
});

describe('ActiveHermesRuns one row per conversation', () => {
	const video = {
		kind: 'video' as const, id: RUN.chat_id, chat_id: RUN.chat_id, title: '视频方案',
		href: `/c/${RUN.chat_id}`, started_at: RUN.started_at, state: 'running' as const, note: '增强需求中'
	};
	const turn = {
		chat_id: RUN.chat_id, run_id: 'hermes-turn', message_id: 'reply', title: '视频方案',
		started_at: RUN.started_at, steers: 0
	};

	it('shows the video preparation title, label and chat link before Hermes registers', async () => {
		const stores = await mount();
		stores.hermesBackgroundRuns.set([]);
		stores.workActivity.set([video]);
		await sleep(10);
		const row = target.querySelector('[data-halo-work-row="video"]');
		expect(row.getAttribute('href')).toBe(video.href);
		expect(row.textContent).toContain('视频方案');
		expect(row.textContent).toContain('视频 · 增强需求中');
	});

	it('switches one sidebar row from runner to approval and back on socket events', async () => {
		const stores = await mount();
		const { applyHermesChatEvent } = await import('$lib/utils/hermes-activity');
		stores.workActivity.set([video]);
		stores.hermesActiveRuns.set([turn]);
		await sleep(10);
		const rows = () => target.querySelectorAll('[data-halo-hermes-run-state]');
		expect(rows().length).toBe(1);
		expect(rows()[0].getAttribute('data-halo-hermes-run-state')).toBe('background');
		expect(button().getAttribute('data-halo-hermes-background-stop')).toBe(RUN.run_id);
		applyHermesChatEvent({
			chat_id: RUN.chat_id,
			data: { type: 'hermes:approval', data: { request_id: 'q1', run_id: turn.run_id } }
		});
		await sleep(10);
		expect(rows().length).toBe(1);
		expect(rows()[0].textContent).toContain('Waiting for your approval');
		applyHermesChatEvent({
			chat_id: RUN.chat_id,
			data: { type: 'hermes:approval:resolved', data: { request_id: 'q1' } }
		});
		await sleep(10);
		expect(rows().length).toBe(1);
		expect(button().getAttribute('data-halo-hermes-background-stop')).toBe(RUN.run_id);
	});

	it('counts and displays the same unique chat in the collapsed popup, including unread', async () => {
		const stores = await mount(true);
		stores.workActivity.set([video]);
		stores.hermesActiveRuns.set([turn]);
		stores.hermesUnreadChatIds.set(new Set([RUN.chat_id]));
		await sleep(10);
		const rail = target.querySelector('[data-halo-hermes-runs-rail]');
		expect(rail.textContent.trim()).toBe('1');
		rail.click();
		await sleep(20);
		const popup = document.querySelector('[data-halo-hermes-runs-popup]');
		expect(popup.querySelectorAll('[data-halo-hermes-run-state]').length).toBe(1);
		expect(popup.querySelector('[data-halo-hermes-background-stop]').getAttribute('data-halo-hermes-background-stop'))
			.toBe(RUN.run_id);
		expect(popup.querySelector('[data-halo-hermes-run-state="unread"]')).toBeFalsy();
	});
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
});

describe('ActiveHermesRuns background row', () => {
	it('stops the runner on the second press without leaving the page', async () => {
		const stores = await mount();
		api.stopHermesBackgroundRunner.mockResolvedValue({ stopped: true, report_shown: true });
		expect(button().getAttribute('data-halo-hermes-background-stop')).toBe(RUN.run_id);
		expect(target.querySelector('[data-runner-model]').textContent.trim()).toBe('claude-example · 思考强度 高');
		// The button sits beside the link, not inside it.
		expect(button().closest('a')).toBeFalsy();

		button().click();
		await sleep(10);
		expect(api.stopHermesBackgroundRunner).not.toHaveBeenCalled();
		expect(button().textContent.trim()).toBe('确认停止');

		button().click();
		await sleep(20);
		expect(api.stopHermesBackgroundRunner).toHaveBeenCalledWith('tok', RUN.run_id);
		const { get } = await import('svelte/store');
		expect(get(stores.hermesBackgroundRuns)).toEqual([]);
		expect(toast.success.mock.calls[0][0]).toContain('已停止 reclaude');
		expect(target.querySelectorAll('[data-halo-hermes-background-row]').length).toBe(0);
	});

	it('marks a task that takes longer than its kind usually does', async () => {
		const stores = await mount();
		expect(target.querySelector('[data-runner-long]')).toBeFalsy();
		stores.hermesBackgroundRuns.set([{ ...RUN, started_at: Date.now() / 1000 - 1200, usual: { low: 60, high: 300, long: 400 } }]);
		await sleep(10);
		expect(target.querySelector('[data-runner-long]').textContent).toBe('比平时久');
		expect(target.querySelector('[data-halo-hermes-run-state="background"]').getAttribute('title')).toContain('比平时久，平时 1 到 5 分钟');
	});

	it('keeps the row and says why when the stop fails', async () => {
		const stores = await mount();
		api.stopHermesBackgroundRunner.mockRejectedValue('这个后台任务已经结束');
		button().click();
		await sleep(10);
		button().click();
		await sleep(20);
		const { get } = await import('svelte/store');
		expect(get(stores.hermesBackgroundRuns).length).toBe(1);
		expect(toast.error.mock.calls[0][0]).toContain('这个后台任务已经结束');
		expect(button().textContent.trim()).toBe('停止');
	});
});

describe('ActiveHermesRuns other modes', () => {
	it('lists every mode at work with its mark, a team waiting for you in amber', async () => {
		const stores = await import('$lib/stores');
		stores.workActivity.set([
			{ kind: 'chat', id: 'c1', chat_id: 'c1', title: '周报', href: '/c/c1', started_at: Date.now() / 1000 - 5, state: 'running' },
			{ kind: 'answer', id: 'a1', chat_id: 'a1', title: '押金多久退？', href: '/answer/a1', started_at: Date.now() / 1000 - 9, state: 'running' },
			{ kind: 'team', id: 't1', chat_id: 'c2', title: '重构登录', href: '/teams/t1', started_at: Date.now() / 1000, state: 'waiting', note: '等你批准' }
		]);
		await mount();
		const rows = [...target.querySelectorAll('[data-halo-work-row]')] as any[];
		expect(rows.map((row) => [row.getAttribute('data-halo-work-row'), row.getAttribute('href')])).toEqual([
			['chat', '/c/c1'],
			['answer', '/answer/a1'],
			['team', '/teams/t1']
		]);
		expect(rows[1].textContent).toContain('精答');
		expect(rows[2].getAttribute('data-halo-hermes-run-state')).toBe('approval');
		expect(rows[2].textContent).toContain('等你批准');
		stores.workActivity.set([]);
	});

	it('keeps counting while it is shown, and says a finished answer is getting its picture', async () => {
		const stores = await import('$lib/stores');
		stores.workActivity.set([
			{ kind: 'answer', id: 'a1', chat_id: 'a1', title: '押金多久退？', href: '/answer/a1', started_at: Date.now() / 1000 - 5, state: 'running', note: '配图中' }
		]);
		await mount();
		const row = () => target.querySelector('[data-halo-work-row="answer"]') as any;
		const clock = () => row().querySelector('.tabular-nums').textContent.trim();
		expect(row().textContent).toContain('精答 · 配图中');
		const first = clock();
		// nothing in the stores changes: only the component's own clock moves the time on
		await sleep(2100);
		expect(clock()).not.toBe(first);
		stores.workActivity.set([]);
	});
});

describe('ActiveHermesRuns collapsed rail', () => {
	it('opens a popup instead of the sidebar, and a row closes it', async () => {
		const stores = await import('$lib/stores');
		const { get } = await import('svelte/store');
		stores.showSidebar.set(false);
		stores.chatId.set('another-chat');
		stores.chats.set([{ id: 'chat-done', title: '整理周报' }] as any);
		stores.hermesActiveRuns.set([]);
		stores.hermesBackgroundRuns.set([{ ...RUN }]);
		stores.hermesUnreadChatIds.set(new Set(['chat-done']));
		const { default: Runs } = await import('./ActiveHermesRuns.svelte');
		target = document.createElement('div');
		document.body.appendChild(target);
		const onOpen = vi.fn();
		const i18n = writable({ t: (s: string) => s });
		app = new Runs({
			target,
			props: { compact: true, onOpen },
			context: new Map<string, any>([['i18n', i18n]])
		});
		await sleep(10);
		const popup = () => document.body.querySelector('[data-halo-hermes-runs-popup]') as any;
		expect(popup()).toBeFalsy();

		(target.querySelector('[data-halo-hermes-runs-rail]') as any).click();
		await sleep(20);
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(get(stores.showSidebar)).toBe(false);
		expect(popup()).toBeTruthy();
		// The modal is portaled to <body>, outside the rail.
		expect(target.contains(popup())).toBe(false);
		const background = popup().querySelector('[data-halo-hermes-run-state="background"]');
		expect(background.getAttribute('href')).toBe('/c/chat-9');
		const unread = popup().querySelector('[data-halo-hermes-run-state="unread"]');
		expect(unread.getAttribute('href')).toBe('/c/chat-done');
		expect(unread.textContent).toContain('整理周报');

		background.addEventListener('click', (e: any) => e.preventDefault());
		background.click();
		await sleep(400);
		expect(popup()).toBeFalsy();
		expect(get(stores.showSidebar)).toBe(false);
	});
});
