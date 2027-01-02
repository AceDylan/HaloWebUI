// TaskInboxModal: aggregates attention / running / ended tasks across web workbenches and
// Telegram/QQ, distinguishes continue vs restart recovery on failed tasks, stops background
// runners with two-press confirm, and imports unimported Telegram sessions on click.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const nav = vi.hoisted(() => ({ goto: vi.fn(async () => {}) }));
vi.mock('$app/navigation', () => nav);

const api = vi.hoisted(() => ({
	getTaskInbox: vi.fn(),
	restoreHidden: vi.fn(), markHermesChatRead:vi.fn(),
	importHermesSession: vi.fn(),
	actOnTaskInboxItem: vi.fn(),
	stopHermesBackgroundRunner: vi.fn(),
	getRunnerVoyages: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);

const toast = vi.hoisted(() => ({
	success: vi.fn(),
	error: vi.fn(),
	info: vi.fn(),
	warning: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 8000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for TaskInboxModal');
		await sleep(20);
	}
};

let TaskInboxModal: any;
let app: any;
let target: any;

beforeAll(async () => {
	TaskInboxModal = (await import('./TaskInboxModal.svelte')).default;
}, 120_000);

beforeEach(() => {
	nav.goto.mockReset();
	api.getTaskInbox.mockReset();
	api.importHermesSession.mockReset();
	api.actOnTaskInboxItem.mockReset();
	api.stopHermesBackgroundRunner.mockReset();
	toast.success.mockReset();
	toast.error.mockReset();
	(globalThis as any).localStorage.token = 'tok';
});

afterEach(() => {
	app?.$destroy();
	target?.remove();
	app = null;
	document.body.innerHTML = '';
});

const mount = async () => {
	target = document.createElement('div');
	document.body.appendChild(target);
	const i18n = writable({ t: (s: string) => s });
	app = new TaskInboxModal({
		target,
		props: { show: true },
		context: new Map<string, any>([['i18n', i18n]])
	});
	await until(() => !!document.body.querySelector('[data-halo-task-inbox-modal]'));
};

describe('TaskInboxModal', () => {
	it('keeps the current history when loading more fails, and retries the same window', async () => {
		const row = (id: string) => ({ id, bucket: 'ended', source: 'web', kind: 'team', title: id, status: 'done' });
		const first = { days: 7, attention: [], running: [], ended: [row('first')], counts: { attention: 0, running: 0, ended: 1 }, has_more_ended: true };
		api.getTaskInbox.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce({ ...first, ended: [row('first'), row('older')], has_more_ended: false });
		await mount();
		const more = () => document.querySelector<HTMLButtonElement>('[data-inbox-more]');
		await until(() => !!more());
		more()!.click();
		await until(() => !!more()?.textContent?.includes('重试'));
		expect(document.body.textContent).toContain('first');
		more()!.click();
		await until(() => !more());
		expect(document.body.textContent).toContain('older');
		expect(api.getTaskInbox.mock.calls.map((call: unknown[]) => call[2])).toEqual([1, 2, 2]);
	});

	it('filters failed rows and can restore a hidden task without stopping it',async()=>{
		const row=(id:string,status:string)=>({id,title:id,status,bucket:'ended',source:'web',kind:'team',status_label:status});
		api.getTaskInbox.mockResolvedValue({days:7,attention:[],running:[],ended:[row('broken','failed'),row('normal','done')],hidden:[row('private-task','done')]});
		await mount();
		await until(()=>document.body.textContent?.includes('normal')===true);
		const click=(label:string)=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent?.includes(label))!.click();
		click('只看失败');
		await tick();
		expect(document.body.textContent).not.toContain('normal');
		expect(document.body.textContent).toContain('broken');
		click('已隐藏');
		await tick(); click('恢复');
		await until(()=>api.restoreHidden.mock.calls.length===1);
		expect(api.restoreHidden.mock.calls[0][1].id).toBe('private-task');
	});

	it('auto-selects attention tab, shows explicit recovery cues, and imports Telegram sessions on click', async () => {
		const now = Math.floor(Date.now() / 1000);
		api.getTaskInbox.mockResolvedValue({
			days: 7,
			attention: [
				{
					id: 'team:t1',
					bucket: 'attention',
					kind: 'team',
					source: 'web',
					title: '重构任务中心',
					status: 'waiting',
					status_label: '等你批准',
					summary: '',
					href: '/teams/t1',
					timestamp: now - 60
				}
			],
			running: [
				{
					id: 'runner:r1',
					bucket: 'running',
					kind: 'runner',
					source: 'web',
					title: '部署脚本排查',
					status: 'running',
					status_label: 'offiagy运行中',
					summary: '第 12 步',
					href: '/c/c-run',
					chat_id: 'c-run',
					run_id: '20261121-190000-abcdef12',
					agent: 'offiagy',
					timestamp: now - 30
				}
			],
			ended: [
				{
					id: 'session:tg-1',
					bucket: 'ended',
					kind: 'session',
					source: 'telegram',
					title: '昨天在 Telegram 聊的方案',
					status: 'done',
					status_label: '点开导入',
					summary: '6 条消息',
					href: null,
					session_id: 'tg-1',
					imported: false,
					timestamp: now - 3600
				},
				{
					id: 'team:t-stopped',
					bucket: 'ended',
					kind: 'team',
					source: 'web',
					title: '被中断的调研',
					status: 'stopped',
					status_label: '已停止',
					summary: '做完的部分还在',
					href: '/teams/t-stopped',
					timestamp: now - 7200,
					recovery: 'restart',
					restart_href: '/teams?again=t-stopped'
				},
				{
					id: 'video:v-stopped',
					bucket: 'ended',
					kind: 'video',
					source: 'web',
					title: '停下的视频',
					status: 'stopped',
					status_label: '已停止',
					summary: '',
					href: '/c/v-stopped',
					timestamp: now - 7300,
					recovery: 'continue'
				},
				{
					id: 'auto:a-failed',
					bucket: 'ended',
					kind: 'auto',
					source: 'web',
					title: '失败的分流',
					status: 'failed',
					status_label: '分流失败',
					summary: '超时',
					href: '/auto?request=a-failed',
					timestamp: now - 9000,
					recovery: 'restart'
				}
			],
			counts: { attention: 1, running: 1, ended: 4 }
		});
		api.importHermesSession.mockResolvedValue({ chat_id: 'tg-1', title: '昨天在 Telegram 聊的方案', created: true, imported_turns: 3 });

		await mount();
		const modal = () => document.body.querySelector('[data-halo-task-inbox-modal]') as any;
		await until(() => !!modal().querySelector('[data-halo-task-inbox-item="team:t1"]'));

		// Auto-picked attention tab
		expect(modal().querySelector('[data-halo-task-inbox-tab="attention"]').getAttribute('aria-pressed')).toBe('true');

		// Switch to ended tab
		modal().querySelector('[data-halo-task-inbox-tab="ended"]').click();
		await until(() => !!modal().querySelector('[data-halo-task-inbox-item="session:tg-1"]'));

		// Explicit recovery labels: continue vs restart (not generic "重试")
		expect(modal().querySelector('[data-halo-task-inbox-recovery="continue"]').textContent).toContain('可继续原任务');
		expect(modal().querySelector('[data-halo-task-inbox-recovery="restart"]').textContent).toContain('需重新发起');
		expect(modal().querySelector('[data-halo-task-inbox-restart="team:t-stopped"]').textContent).toContain('重新发起');

		// Filter to Telegram only
		modal().querySelector('[data-halo-task-inbox-source="telegram"]').click();
		await sleep(20);
		expect(modal().querySelectorAll('[data-halo-task-inbox-item]').length).toBe(1);
		expect(modal().querySelector('[data-halo-task-inbox-source-badge="telegram"]').textContent.trim()).toBe('Telegram');

		// Click Telegram session -> imports then navigates
		modal().querySelector('[data-halo-task-inbox-item="session:tg-1"] button').click();
		await until(() => nav.goto.mock.calls.length > 0);
		expect(api.importHermesSession).toHaveBeenCalledWith('tok', 'tg-1');
		expect(nav.goto).toHaveBeenCalledWith('/c/tg-1');
	});

	it('allows hiding cross-channel runs without offering to stop them', async () => {
		const now = Math.floor(Date.now() / 1000);
		api.getTaskInbox.mockResolvedValue({
			days: 7,
			attention: [],
			running: [
				{
					id: 'runner-stat:20261121-195302-40ec49c5',
					bucket: 'running',
					kind: 'runner',
					source: 'telegram',
					title: '不想继续的 TG 任务',
					status: 'running',
					status_label: 'offiagy运行中',
					summary: 'HaloWebUI',
					href: null,
					chat_id: null,
					run_id: '20261121-195302-40ec49c5',
					agent: 'offiagy',
					timestamp: now - 30
				}
			],
			ended: [],
			counts: { attention: 0, running: 1, ended: 0 }
		});
		api.actOnTaskInboxItem.mockResolvedValue({
			status: true,
			id: 'runner-stat:20261121-195302-40ec49c5',
			stopped: false,
			dismissed: true,
			cross_channel: true
		});

		await mount();
		const modal = () => document.body.querySelector('[data-halo-task-inbox-modal]') as any;
		const btnSel = '[data-halo-task-inbox-hide="runner-stat:20261121-195302-40ec49c5"]';
		await until(() => !!modal().querySelector(btnSel));

		// First click arms confirm without calling API
		const btn = modal().querySelector(btnSel);
		expect(btn.textContent.trim()).toBe('仅隐藏');
		expect(modal().querySelector('[data-halo-task-inbox-stop]')).toBeFalsy();
		btn.click();
		await until(() => modal().querySelector(btnSel)?.textContent.trim() === '确认仅隐藏');
		expect(api.actOnTaskInboxItem).not.toHaveBeenCalled();

		// Second click removes the item
		modal().querySelector(btnSel).click();
		await until(() => api.actOnTaskInboxItem.mock.calls.length === 1);
		expect(api.actOnTaskInboxItem).toHaveBeenCalledWith(
			'tok',
			'runner-stat:20261121-195302-40ec49c5', 'hide'
		);
		await until(() => !modal().querySelector('[data-halo-task-inbox-item="runner-stat:20261121-195302-40ec49c5"]'));
		expect(modal().querySelector('[data-halo-task-inbox-empty]').textContent).toContain('当前没有进行中的任务');
		expect(toast.success).toHaveBeenCalled();
	});

	it('requires confirmed stop, preserves the retryable row and never treats hide as stop', async () => {
		const row = { id: 'team:t1', kind: 'team', source: 'web', bucket: 'running', status: 'running',
			title: '协作', status_label: '进行中', timestamp: 10 };
		api.getTaskInbox.mockResolvedValue({ days: 7, attention: [], running: [row], ended: [],
			counts: { attention: 0, running: 1, ended: 0 } });
		api.actOnTaskInboxItem.mockResolvedValueOnce({ outcome: 'unconfirmed', stopped: false, dismissed: false });
		await mount();
		const el = (s: string) => document.body.querySelector(s) as HTMLButtonElement;
		const stop = () => el('[data-halo-task-inbox-stop="team:t1"]');
		const hide = () => el('[data-halo-task-inbox-hide="team:t1"]');
		await until(() => !!stop());
		stop().click();
		await until(() => stop().textContent.trim() === '确认停止');
		stop().click();
		await until(() => stop().textContent.trim() === '重试停止');
		expect(api.actOnTaskInboxItem).toHaveBeenCalledWith('tok', 'team:t1', 'stop');
		expect(toast.warning).toHaveBeenCalled();
		expect(hide()).toBeTruthy();
		expect(toast.success).not.toHaveBeenCalled();
		// Re-read the real list after a successful retry; never infer "deleted".
		api.actOnTaskInboxItem.mockResolvedValueOnce({ outcome: 'ended', stopped: false, dismissed: false });
		api.getTaskInbox.mockResolvedValue({ days: 7, attention: [], running: [], ended: [{ ...row, bucket: 'ended' }],
			counts: { attention: 0, running: 0, ended: 1 } });
		stop().click();
		await until(() => stop().textContent.trim() === '确认停止');
		stop().click();
		await until(() => toast.success.mock.calls.length > 0);
		expect(toast.success).toHaveBeenCalledWith('任务已结束，无需停止');
		expect(api.actOnTaskInboxItem.mock.calls).toEqual([['tok', row.id, 'stop'], ['tok', row.id, 'stop']]);
	});

	it('does not reuse an armed stop after refresh replaces the turn in the same chat', async () => {
		const list = (stop_ref?: string) => ({ days: 7, attention: [], ended: [],
			running: [{ id: 'chat:c', kind: 'chat', source: 'web', bucket: 'running', status: 'running',
				title: '任务', status_label: '进行中', timestamp: 10, stop_ref }],
			counts: { attention: 0, running: 1, ended: 0 } });
		api.getTaskInbox.mockResolvedValueOnce(list('first')).mockResolvedValueOnce(list('next')).mockResolvedValueOnce(list());
		api.actOnTaskInboxItem.mockResolvedValue({ outcome: 'unconfirmed' });
		await mount();
		const button = (key: string) => document.querySelector<HTMLButtonElement>(`[data-halo-task-inbox-${key}]`);
		await until(() => !!button('stop'));
		button('stop')!.click();
		await until(() => button('stop')!.textContent.trim() === '确认停止');
		button('refresh')!.click();
		await until(() => button('stop')?.textContent.trim() === '停止');
		button('stop')!.click();
		await until(() => button('stop')!.textContent.trim() === '确认停止');
		expect(api.actOnTaskInboxItem).not.toHaveBeenCalled();
		button('stop')!.click();
		await until(() => api.actOnTaskInboxItem.mock.calls.length === 1);
		expect(api.actOnTaskInboxItem).toHaveBeenCalledWith('tok', 'chat:c', 'stop', 'next');
		button('refresh')!.click();
		await until(() => !button('stop') && !!button('hide'));
	});

	it('shows what a Telegram runner is doing and opens its conversation on click', async () => {
		const now = Math.floor(Date.now() / 1000);
		const sid = '20261206_203339_a2435e94';
		toast.info.mockReset();
		api.getTaskInbox.mockResolvedValue({
			days: 7,
			attention: [],
			running: [
				{
					id: 'runner-stat:20261206-204146-39f8a675',
					bucket: 'running',
					kind: 'runner',
					source: 'telegram',
					title: 'TG 下的任务',
					status: 'running',
					status_label: 'officlaude运行中',
					summary: 'HaloWebUI · 已运行 12 分钟 · 第 198 步',
					activity: '正在改收件箱',
					model: 'claude-example',
					reasoning_effort: 'max',
					href: null,
					session_id: sid,
					run_id: '20261206-204146-39f8a675',
					agent: 'officlaude',
					timestamp: now - 720
				}
			],
			ended: [],
			counts: { attention: 0, running: 1, ended: 0 }
		});
		api.importHermesSession.mockResolvedValue({
			chat_id: sid,
			title: 'TG',
			created: false,
			imported_turns: 0,
			continued_here: true
		});

		await mount();
		const modal = () => document.body.querySelector('[data-halo-task-inbox-modal]') as HTMLElement;
		const itemSel = '[data-halo-task-inbox-item="runner-stat:20261206-204146-39f8a675"]';
		await until(() => !!modal().querySelector(`${itemSel} [data-halo-task-inbox-activity]`));
		const item = modal().querySelector(itemSel) as HTMLElement;
		expect(item.querySelector('[data-halo-task-inbox-activity]')?.textContent?.trim()).toBe('在做：正在改收件箱');
		expect(item.textContent).toContain('第 198 步');
		expect(item.textContent).toContain('claude-example · 思考强度 最大');
		expect(item.textContent).toContain('打开 →');

		(item.querySelector('button') as HTMLButtonElement).click();
		await until(() => nav.goto.mock.calls.length === 1);
		expect(api.importHermesSession).toHaveBeenCalledWith('tok', sid);
		expect(nav.goto).toHaveBeenCalledWith(`/c/${sid}`);
		expect(toast.info).toHaveBeenCalled();
	});

	describe('slow cross-channel imports', () => {
		const sid = 'tg-1';
		const row = { id: 'session:' + sid, bucket: 'ended', kind: 'session', source: 'telegram',
			title: 'Telegram 会话', status_label: '点开导入', session_id: sid, timestamp: 1 };
		const button = () => document.body.querySelector<HTMLButtonElement>('[data-halo-task-inbox-item] button');
		const pick = async () => {
			await until(() => !!button());
			button()!.click();
			await tick();
		};
		const pending = () => {
			let resolve!: (result: typeof imported & { continued_here?: boolean }) => void;
			let reject!: (err: Error) => void;
			const promise = new Promise<typeof imported & { continued_here?: boolean }>((ok, fail) => { resolve = ok; reject = fail; });
			return { promise, resolve, reject };
		};
		const imported = { chat_id: 'imported-chat', created: true, imported_turns: 3 };

		beforeEach(() => {
			api.getTaskInbox.mockResolvedValue({ days: 7, attention: [], running: [], ended: [row],
				counts: { attention: 0, running: 0, ended: 1 } });
			toast.info.mockClear();
		});

		it.each(['success', 'failure'])('ignores stale %s after closing and reopening, even for the same row', async (outcome) => {
			const first = pending(), next = pending();
			api.importHermesSession.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise);
			await mount();
			const changed = vi.fn();
			app.$on('change', changed);
			await pick();
			expect(api.importHermesSession).toHaveBeenCalledTimes(1);
			document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
			await tick();
			app.$set({ show: true });
			await until(() => !!button());

			// A closed opening cannot lock the row in a new opening.
			expect(button()!.disabled).toBe(false);
			await pick();
			expect(api.importHermesSession).toHaveBeenCalledTimes(2);
			if (outcome === 'success') first.resolve({ ...imported, continued_here: true });
			else first.reject(new Error('stale import failed'));
			await sleep(0); // let the mocked API promise and Svelte state both settle
			expect(nav.goto).not.toHaveBeenCalled();
			expect(toast.info).not.toHaveBeenCalled();
			expect(toast.error).not.toHaveBeenCalled();
			// An import the server actually completed still refreshes the list for this login.
			expect(changed).toHaveBeenCalledTimes(outcome === 'success' ? 1 : 0);
			expect(button()?.disabled).toBe(true); // the second import still owns the busy state
			next.resolve(imported);
			await until(() => nav.goto.mock.calls.length === 1);
			expect(nav.goto).toHaveBeenCalledWith('/c/imported-chat');
		});

		it.each(['unmount', 'changed login'])('ignores a late completion after %s', async (leave) => {
			const first = pending();
			api.importHermesSession.mockReturnValueOnce(first.promise);
			await mount();
			const changed = vi.fn();
			app.$on('change', changed);
			await pick();
			if (leave === 'unmount') { app.$destroy(); app = null; }
			else localStorage.token = 'another-login';
			first.resolve({ ...imported, continued_here: true });
			await sleep(0);
			expect(nav.goto).not.toHaveBeenCalled();
			expect(changed).not.toHaveBeenCalled();
			expect(toast.info).not.toHaveBeenCalled();
		});
	});

	it('keeps healthy rows, labels an incomplete empty tab, and clears the warning on retry', async () => {
		const empty = { days: 7, attention: [], running: [], ended: [], counts: { attention: 0, running: 0, ended: 0 } };
		const healthy = { telegram: 'ok', qqbot: 'ok', runner: 'not_applicable' };
		const partial = { ...empty, source_status: { ...healthy, telegram: 'unavailable' },
			ended: [{ id: 'session:qq-now', bucket: 'ended', source: 'qqbot', kind: 'session',
				title: 'QQ 会话仍可打开', status: 'done', status_label: '已结束', timestamp: 1 }] };
		api.getTaskInbox.mockResolvedValueOnce(partial)
			.mockResolvedValueOnce({ ...empty, source_status: healthy }).mockResolvedValueOnce(partial);
		await mount();
		const el = (marker: string) => document.body.querySelector('[data-halo-task-inbox-' + marker + ']') as HTMLElement;
		await until(() => !!el('item="session:qq-now"'));
		expect(el('partial').textContent).toContain('Telegram');
		expect(el('partial').textContent).not.toContain('上次成功查询');
		el('tab="attention"').click();
		await until(() => !!el('empty'));
		expect(el('empty').textContent).toContain('已查到的来源中');
		expect(el('empty').textContent).not.toContain('目前没有等你处理的任务');
		el('retry').click();
		await until(() => !el('partial'));
		expect(el('empty').textContent).toContain('目前没有等你处理的任务');
		el('refresh').click();
		await until(() => !!el('partial'));
		expect(el('partial').textContent).toContain('上次成功查询');
	});

	it('does not warn about an unconfigured Hermes or runners not available to this user', async () => {
		api.getTaskInbox.mockResolvedValue({ days: 7, attention: [], running: [], ended: [],
			counts: { attention: 0, running: 0, ended: 0 },
			source_status: { telegram: 'not_configured', qqbot: 'not_configured', runner: 'not_applicable' } });
		await mount();
		await until(() => !!document.body.querySelector('[data-halo-task-inbox-unconfigured]'));
		expect(document.body.querySelector('[data-halo-task-inbox-partial]')).toBeFalsy();
		expect(document.body.querySelector('[data-halo-task-inbox-unconfigured]')?.textContent).not.toContain('后台执行记录');
	});

	it('can leave a selected source filter when that source drops out on refresh', async () => {
		const row = (source: string) => ({ id: 'session:' + source, bucket: 'ended', source, kind: 'session',
			title: source, status: 'done', status_label: '已结束', timestamp: 1 });
		const data = { days: 7, attention: [], running: [], ended: [row('telegram'), row('qqbot')],
			counts: { attention: 0, running: 0, ended: 2 },
			source_status: { telegram: 'ok', qqbot: 'ok', runner: 'not_applicable' } };
		api.getTaskInbox.mockResolvedValueOnce(data).mockResolvedValueOnce({
			...data, ended: [row('qqbot')], counts: { ...data.counts, ended: 1 },
			source_status: { ...data.source_status, telegram: 'unavailable' }
		});
		await mount();
		const el = (marker: string) => document.body.querySelector('[data-halo-task-inbox-' + marker + ']') as HTMLElement;
		await until(() => !!el('source="telegram"'));
		el('source="telegram"').click();
		el('refresh').click();
		await until(() => !!el('partial'));
		expect(el('item="session:qqbot"')).toBeFalsy();
		el('source="all"').click();
		await until(() => !!el('item="session:qqbot"'));
	});
});

it('searches across buckets, filters unread, and keeps hidden tasks separate', async () => {
	const row = (id: string, bucket: string) => ({ id, bucket, title: '报告' + id, source: 'web', kind: 'chat', status: 'done' });
	api.getTaskInbox.mockResolvedValue({
		attention: [row('waiting', 'attention')], running: [row('busy', 'running')],
		ended: [{ ...row('last', 'ended'), unread: true, chat_id: 'unread' }, row('older', 'ended')],
		hidden: [{ ...row('hidden', 'ended'), source: 'telegram' }], has_more_ended: true
	});
	await mount();
	const pick = (label: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent?.includes(label))!.click();
	const items = () => Array.from(document.querySelectorAll('[data-halo-task-inbox-item]')).map(el => el.getAttribute('data-halo-task-inbox-item'));
	await until(() => items().length === 1);
	const search = document.querySelector<HTMLInputElement>('[aria-label="搜索已加载任务"]')!;
	search.value = '报告';
	search.dispatchEvent(new window.Event('input'));
	await tick();
	expect(items()).toEqual(['waiting', 'busy', 'last', 'older']);
	expect(document.querySelector('[data-inbox-more]')).toBeTruthy();
	pick('只看未读');
	await tick();
	expect(items()).toEqual(['last']);
	pick('本页标为已读');
	await until(() => api.markHermesChatRead.mock.calls.length === 1);
	expect(api.markHermesChatRead).toHaveBeenCalledWith('tok', 'unread');
	pick('已隐藏');
	await tick();
	expect(items()).toEqual(['hidden']);
	pick('清除筛选');
	await tick();
	expect(search.value).toBe('');
	expect(items()).toHaveLength(4);
});

it('keeps the last successful rows on refresh failure, disables stopping and recovers', async () => {
	const data = { attention: [], running: [{ id: 'runner:live', title: '进行中任务', bucket: 'running', source: 'web', kind: 'runner', status: 'running' }], ended: [] };
	api.getTaskInbox.mockResolvedValueOnce(data).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(data);
	await mount();
	const stop = () => document.querySelector<HTMLButtonElement>('[data-halo-task-inbox-stop]');
	await until(() => !!stop());
	document.querySelector<HTMLButtonElement>('[data-halo-task-inbox-refresh]')!.click();
	await until(() => !!stop()?.disabled);
	expect(document.body.textContent).toContain('上次读取的记录');
	Array.from(document.querySelectorAll('button')).find(b => b.textContent === '重试刷新')!.click();
	await until(() => stop()?.disabled === false);
	expect(document.body.textContent).not.toContain('上次读取的记录');
});

it('clears previous results when authentication expires during pagination', async () => {
	api.getTaskInbox.mockResolvedValueOnce({
		attention: [], running: [], ended: [{ id: 'chat:id', title: '私有记录', bucket: 'ended', source: 'web', kind: 'chat', status: 'done' }],
		has_more_ended: true
	}).mockRejectedValueOnce({ name: 'HermesSessionExpiredError' });
	await mount();
	await until(() => !!document.querySelector('[data-inbox-more]'));
	document.querySelector<HTMLButtonElement>('[data-inbox-more]')!.click();
	await until(() => !!document.body.textContent?.includes('登录已过期'));
	expect(document.body.textContent).not.toContain('私有记录');
});

it('puts the stamp of a finished task on its row, and none with the games’ touches off', async () => {
	const stores = await import('$lib/stores');
	stores.user.set({ id: 'u1', role: 'admin' } as never);
	const at = Date.now() / 1000 - 600;
	api.getRunnerVoyages.mockResolvedValue({ live: true, voyages: [{ id: 'v1', run: 'r1', later: ['r1', 'r3'], agent: 'codex', at, duration_s: 300 }] });
	const row = (run_id: string, status: string) => ({
		id: `runner-stat:${run_id}`, bucket: 'ended', kind: 'runner', source: 'telegram', title: run_id, status,
		status_label: '', summary: '', href: null, run_id, timestamp: at
	});
	api.getTaskInbox.mockResolvedValue({
		attention: [], running: [], ended: [row('r3', 'done'), row('r2', 'failed')], hidden: [], // a chain stands under its last run
		counts: { attention: 0, running: 0, ended: 2 }, source_status: {}
	});
	await mount();
	await until(() => !!document.body.querySelector('[data-halo-task-inbox-stamp]'));
	expect(document.body.querySelectorAll('[data-halo-task-inbox-stamp]').length).toBe(1);
	expect(document.body.querySelector('[data-halo-open-stamps]')?.textContent).toContain('集邮册 1/45');
	stores.settings.set({ playLayer: false } as never);
	await tick();
	expect(document.body.querySelector('[data-halo-task-inbox-stamp]')).toBeFalsy();
	expect(document.body.querySelector('[data-halo-open-stamps]')).toBeFalsy();
	stores.settings.set({} as never);
	stores.user.set(undefined);
});

// last in this file: what the one before it was told of the voyages is kept for a minute
it('hands out what waits one by one in 星港, only when there is more than one', async () => {
	const { user } = await import('$lib/stores');
	user.set({ id: 'u1', role: 'admin' } as never);
	api.getRunnerVoyages.mockResolvedValue({ live: true, running: [], voyages: [] });
	const ask = (id: string) => ({ id, bucket: 'attention', source: 'web', kind: 'hermes', title: id, status: 'waiting', status_label: '等你回答', timestamp: 1 });
	const box = (attention: unknown[]) => ({ days: 7, attention, running: [], ended: [], counts: { attention: attention.length, running: 0, ended: 0 } });
	api.getTaskInbox.mockResolvedValue(box([ask('问一'), ask('问二')]));
	await mount();
	await until(() => !!document.querySelector('[data-halo-inbox-one-by-one]'));
	app.$destroy();
	target.remove();
	api.getTaskInbox.mockResolvedValue(box([ask('只有一件')]));
	await mount();
	await until(() => document.body.textContent?.includes('只有一件') === true);
	expect(document.querySelector('[data-halo-inbox-one-by-one]')).toBeFalsy();
	user.set(undefined);
});
