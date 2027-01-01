// 讨论台 home: only text models can take a seat (not Hermes, not image models), sensible
// defaults, formats with their rounds and roles, starting a discussion, the list of discussions.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/discuss');

const api = vi.hoisted(() => ({
	listDiscussions: vi.fn(),
	createDiscussion: vi.fn(),
	deleteDiscussion: vi.fn(),
	getDiscussionLookBack: vi.fn(),
	noteDiscussionOutcome: vi.fn(),
	DiscussApiError: class DiscussApiError extends Error {
		status: number;
		constructor(status: number, message: string) {
			super(message);
			this.status = status;
		}
	}
}));
vi.mock('$lib/apis/discussions', () => api);
const library = vi.hoisted(() => ({
	listLibrary: vi.fn(),
	searchTemplates: vi.fn()
}));
vi.mock('$lib/apis/assistant-library', () => library);
const files = vi.hoisted(() => ({
	uploadFileReliably: vi.fn(),
	uploadErrorText: (e: any) => (typeof e === 'string' ? e : e?.message || '上传失败')
}));
vi.mock('$lib/utils/reliable-upload', () => files);
const account = vi.hoisted(() => ({ getDraft: vi.fn(), saveDraft: vi.fn(), forgetDraft: vi.fn() }));
vi.mock('$lib/apis/mode-drafts', () => account);
const nav = vi.hoisted(() => ({ goto: vi.fn(), replaceState: vi.fn() }));
vi.mock('$app/navigation', () => nav);
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('svelte-sonner', () => ({ toast: toasts }));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (check: () => boolean, ms = 30000) => {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out waiting for the view');
		await sleep(25);
	}
};

let Home: any;
let app: any;
let stores: any;

beforeAll(async () => {
	stores = await import('$lib/stores');
	Home = (await import('./DiscussHome.svelte')).default;
}, 60000);

beforeEach(() => {
	account.getDraft.mockResolvedValue(null);
	[api.listDiscussions, api.createDiscussion, api.deleteDiscussion].forEach((fn: any) => fn.mockReset());
	library.listLibrary.mockReset().mockResolvedValue({
		assistants: [{ ref: 'model:a1', id: 'a1', name: '软件架构师', domain: '架构', description: '架构取舍', emoji: '🏗', hidden: true }],
		may_write: true,
		favorites: []
	});
	library.searchTemplates.mockReset().mockResolvedValue([]);
	Object.values(toasts).forEach((fn: any) => fn.mockReset());
	files.uploadFileReliably.mockReset();
	nav.goto.mockReset();
	// these tests set the table themselves (自己安排); 主持人安排 has its own test
	localStorage.setItem('halo.discuss.last', JSON.stringify({ smart: false }));
	localStorage.token = 't';
	stores.models.set([
		{ id: 'a.gpt-chat', name: 'gpt-chat', selection_id: 'm-gpt' },
		{ id: 'c.gpt-image', name: 'gpt-image', selection_id: 'm-img' },
		{ id: 'h.hermes-agent', name: 'hermes-agent', selection_id: 'm-h', original_id: 'hermes-agent' },
		{ id: 'd.deepseek-chat', name: 'deepseek-chat', selection_id: 'm-ds' },
		{ id: 'g.gemini-chat', name: 'gemini-chat', selection_id: 'm-gem' },
		{ id: 'f.claude-chat', name: 'claude-chat', selection_id: 'm-claude' }
	]);
	stores.config.set({ hermes_agent_model_ids: ['hermes-agent'] } as any);
	api.noteDiscussionOutcome.mockReset();
	api.getDiscussionLookBack.mockReset();
	api.getDiscussionLookBack.mockResolvedValue({ item: null });
	api.listDiscussions.mockResolvedValue({
		items: [
			{
				id: 'd1',
				title: '数据库选型',
				updated_at: Math.floor(Date.now() / 1000) - 60,
				created_at: 1,
				folder_id: null,
				archived: false,
				running: false,
				mode: 'debate',
				rounds: 3,
				seats: [
					{ model: 'm-gpt', name: 'gpt-chat', label: 'gpt-chat', role: '正方' },
					{ model: 'm-ds', name: 'deepseek-chat', label: 'deepseek-chat', role: '反方' }
				],
				moderator: { model: 'm-claude', name: 'claude-chat' },
				status: 'done',
				asks: 2,
				question: '用哪个？',
				preview: '用 Postgres'
			}
		],
		next: null,
		total: null,
		live: 0
	});
});

afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

const mount = async () => {
	const { writable } = await import('svelte/store');
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = new Home({ target, context: new Map([['i18n', writable({ t: (s: string) => s })]]) });
	return target;
};

describe('DiscussHome', () => {
	it('by default the moderator sets the table: only the question, the moderator and the extras to pick', async () => {
		localStorage.removeItem('halo.discuss.last');
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-planner]'));
		await sleep(20);
		expect(target.querySelector('[data-discuss-smart="on"]')!.getAttribute('aria-checked')).toBe('true');
		expect(target.querySelector('[data-discuss-smart-hint]')).toBeTruthy();
		expect(target.querySelector('[data-discuss-seat]')).toBeFalsy();
		expect(target.querySelector('[data-discuss-mode]')).toBeFalsy();
		expect(target.querySelector('[data-discuss-rounds]')).toBeFalsy();
		expect(target.querySelector('[data-discuss-automatch-toggle]')).toBeFalsy();
		expect(target.querySelector('[data-discuss-moderator]')).toBeTruthy();

		const box = target.querySelector('#discuss-question') as any;
		box.value = '小团队的内部工具用 Postgres 还是 MongoDB？';
		box.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(20);
		api.createDiscussion.mockResolvedValue({ id: 'new1', asks: [] });
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => nav.goto.mock.calls.length > 0);
		const form = api.createDiscussion.mock.calls[0][1];
		expect(form).toMatchObject({ question: '小团队的内部工具用 Postgres 还是 MongoDB？', smart: true, seats: [], auto_match: true, moderator: 'm-gpt' });
		expect(JSON.parse(localStorage.getItem('halo.discuss.last')!)).toMatchObject({ smart: true });

		// 自己安排 brings the seats, formats and rounds back
		(target.querySelector('[data-discuss-smart="off"]') as any).click();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		expect(target.querySelector('[data-discuss-rounds]')).toBeTruthy();
		expect(target.querySelector('[data-discuss-smart-hint]')).toBeFalsy();
	});

	it('seats text models only, starts a debate with sides, and opens its room', async () => {
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		const seatText = () => [...target.querySelectorAll('[data-discuss-seat]')].map((el: any) => el.textContent.replace(/\s+/g, ' ').replace(' · 自动匹配', '').trim());
		expect(seatText()).toEqual(['gpt-chat', 'deepseek-chat', 'gemini-chat']);

		(target.querySelector('[data-discuss-add-seat]') as any).click();
		await until(() => !!target.querySelector('[data-discuss-add-list]'));
		const offered = target.querySelector('[data-discuss-add-list]')!.textContent!;
		expect(offered).toContain('claude-chat');
		expect(offered).not.toContain('hermes-agent');
		expect(offered).not.toContain('gpt-image');

		(target.querySelector('[data-discuss-mode="debate"]') as any).click();
		await sleep(20);
		expect(seatText()).toEqual(['gpt-chat 正方', 'deepseek-chat 反方', 'gemini-chat 评审']);
		expect(target.querySelector('[data-discuss-rounds]')!.textContent).toContain('3');

		expect(target.querySelector('[data-discuss-moderator-seated]')).toBeFalsy();
		const start = target.querySelector('[data-discuss-start]') as any;
		expect(start.disabled).toBe(true);
		const box = target.querySelector('#discuss-question') as any;
		box.value = 'AI 会让初级程序员成长变慢吗？';
		box.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(20);
		expect(start.disabled).toBe(false);
		// 联网查资料 is on by itself
		expect(target.querySelector('[data-discuss-research-toggle]')!.getAttribute('aria-pressed')).toBe('true');
		api.createDiscussion.mockResolvedValue({ id: 'new1', asks: [] });
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => nav.goto.mock.calls.length > 0);
		expect(api.createDiscussion.mock.calls[0][1]).toEqual({
			question: 'AI 会让初级程序员成长变慢吗？',
			mode: 'debate',
			smart: false,
			seats: [
				{ model: 'm-gpt', role: '' },
				{ model: 'm-ds', role: '' },
				{ model: 'm-gem', role: '' }
			],
			rounds: 3,
			moderator: 'm-claude', // a strong writer that does not also take a seat
			research: true,
			files: [],
			context: null,
			auto_match: true,
			client_key: expect.any(String)
		});
		expect(nav.goto).toHaveBeenCalledWith('/discuss/new1');
		expect(JSON.parse(localStorage.getItem('halo.discuss.last')!)).toMatchObject({ mode: 'debate', research: true });
	});

	it('快速开始: everyday questions that fill the box and leave the way of discussing to the moderator', async () => {
		localStorage.removeItem('halo.discuss.last');
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-quick]').length === 4);
		const cards = [...target.querySelectorAll('[data-discuss-quick]')] as HTMLElement[];
		expect(cards.map((c) => c.getAttribute('data-discuss-quick'))).toEqual(['审一下这份方案', '买哪个', '两个 AI 说法不一，听谁的', '这件事要不要做']);
		const words = cards.map((c) => c.textContent).join(' ');
		for (const format of ['圆桌讨论', '正反辩论', '独立评审', '头脑风暴']) expect(words).not.toContain(format);
		cards[1].click();
		await sleep(20);
		expect((target.querySelector('#discuss-question') as HTMLTextAreaElement).value).toContain('预算：');
		expect(target.querySelector('[data-discuss-smart="on"]')!.getAttribute('aria-checked')).toBe('true');
	});

	it('后来怎么样: asks once about a choice settled weeks ago, and a tap keeps the answer', async () => {
		let target = await mount();
		await until(() => !!target.querySelector('[data-discuss-row="d1"]'));
		expect(target.querySelector('[data-discuss-look-back]')).toBeFalsy();
		app.$destroy();

		api.getDiscussionLookBack.mockResolvedValue({
			item: { id: 'd7', ask_id: 'q7', title: '选型', question: '用 Postgres 还是 SQLite？', preview: '用 Postgres', updated_at: Math.floor(Date.now() / 1000) - 22 * 86400 }
		});
		api.noteDiscussionOutcome.mockResolvedValue({ value: 'good', at: 1 });
		target = await mount();
		await until(() => !!target.querySelector('[data-discuss-look-back="d7"]'));
		const card = target.querySelector('[data-discuss-look-back]')!;
		expect(card.textContent!.replace(/\s+/g, ' ')).toContain('3 周前讨论过「用 Postgres 还是 SQLite？」，后来怎么样？');
		expect((Array.from(card.querySelectorAll('[data-look-back]')) as HTMLElement[]).map((b) => b.textContent)).toEqual(['照做了，挺好', '照做了，不理想', '没照它做', '还没定']);
		(card.querySelector('[data-look-back="good"]') as HTMLElement).click();
		await until(() => target.querySelector('[data-discuss-look-back]')!.textContent!.includes('记下了：照做了，挺好'));
		expect(api.noteDiscussionOutcome).toHaveBeenCalledWith(localStorage.token, 'd7', 'q7', 'good');
		app.$destroy();

		target = await mount();
		await until(() => !!target.querySelector('[data-look-back-skip]'));
		(target.querySelector('[data-look-back-skip]') as HTMLElement).click();
		await until(() => !target.querySelector('[data-discuss-look-back]'));
		expect(api.noteDiscussionOutcome).toHaveBeenLastCalledWith(localStorage.token, 'd7', 'q7', 'skip');
	});

	it('联网查资料: on by default, off only when it was turned off since', async () => {
		const pressed = async (saved: Record<string, unknown> | null) => {
			if (saved) localStorage.setItem('halo.discuss.last', JSON.stringify(saved));
			const target = await mount();
			await until(() => !!target.querySelector('[data-discuss-research-toggle]'));
			const on = target.querySelector('[data-discuss-research-toggle]')!.getAttribute('aria-pressed');
			localStorage.removeItem('halo.discuss.last');
			return on;
		};
		expect(await pressed(null)).toBe('true');
		// saved while off was the default: not a choice
		expect(await pressed({ smart: true, research: false })).toBe('true');
		expect(await pressed({ v: 2, smart: true, research: false })).toBe('false');
	});

	it('参考我的记忆 is there only while memory is on in the settings, and can be left out', async () => {
		let target = await mount();
		await until(() => !!target.querySelector('[data-discuss-research-toggle]'));
		expect(target.querySelector('[data-memory-toggle]')).toBeFalsy();
		app.$destroy();
		document.body.innerHTML = '';
		stores.settings.set({ memory: true });
		target = await mount();
		await until(() => !!target.querySelector('[data-memory-toggle]'));
		const chip = target.querySelector('[data-memory-toggle]') as HTMLElement;
		expect(chip.getAttribute('aria-pressed')).toBe('true');
		chip.click();
		const box = target.querySelector('textarea') as HTMLTextAreaElement;
		box.value = '周末带孩子去哪玩';
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		api.createDiscussion.mockResolvedValue({ id: 'new2', asks: [] });
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.createDiscussion.mock.calls.length > 0);
		expect(api.createDiscussion.mock.calls[0][1].memory).toBe(false);
		stores.settings.set({});
	});

	it('uploads dropped files with a progress ring and sends their ids', async () => {
		let release: (v: any) => void = () => {};
		files.uploadFileReliably.mockImplementation((_t: string, file: File, opts: any) => {
			opts.onProgress?.({ loaded: 40, total: 100, percent: 40 });
			return new Promise(
				(resolve) => (release = () => resolve({ file: { id: `id-${file.name}` }, reused: false }))
			);
		});
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		const drop = new (globalThis as any).Event('drop', { cancelable: true });
		drop.dataTransfer = { files: [new File(['计划'], 'plan.txt', { type: 'text/plain' })] };
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(drop);
		await until(() => !!target.querySelector('[data-attachment-state="uploading"]'));
		expect(target.querySelector('[data-discuss-attachments]')!.textContent).toContain('40%');
		expect(files.uploadFileReliably.mock.calls[0][2].process).toBeUndefined(); // documents are read for their text
		const box = target.querySelector('#discuss-question') as any;
		box.value = '评审这个计划';
		box.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(20);
		expect((target.querySelector('[data-discuss-start]') as any).disabled).toBe(true); // still uploading
		release(null);
		await until(() => !!target.querySelector('[data-attachment-state="ready"]'));
		expect((target.querySelector('[data-discuss-start]') as any).disabled).toBe(false);
		api.createDiscussion.mockResolvedValue({ id: 'n2', asks: [] });
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createDiscussion.mock.calls.length > 0);
		expect(api.createDiscussion.mock.calls[0][1].files).toEqual(['id-plan.txt']);
	});

	it('review keeps two rounds; the list shows earlier discussions', async () => {
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-row="d1"]'));
		const row = target.querySelector('[data-discuss-row="d1"]')!.textContent!.replace(/\s+/g, ' ');
		expect(row).toContain('数据库选型');
		expect(row).toContain('用 Postgres');
		expect(row).toContain('正反辩论');
		expect(row).toContain('2 问');
		expect(row).toContain('已有结论');
		(target.querySelector('[data-discuss-mode="review"]') as any).click();
		await sleep(20);
		const plus = [...target.querySelectorAll('[data-discuss-rounds] button')].pop() as any;
		expect(plus.disabled).toBe(true);
		expect(target.querySelector('[data-discuss-rounds]')!.textContent).toContain('2');
	});
	it('蒙眼挑 is offered where answers stand side by side, is off by itself, and the list names no one until the pick', async () => {
		const seats = ['gpt-chat', 'claude-chat'].map((name) => ({ model: name, name, label: name, role: '' }));
		const row = { id: 'd1', title: '数据库', updated_at: 1, created_at: 1, folder_id: null, archived: false, running: false, mode: 'compare', rounds: 1, seats, moderator: seats[0], status: 'done', asks: 1, question: '用哪个好', preview: '听 claude-chat 的', covered: true };
		api.listDiscussions.mockResolvedValue({ items: [row], next: null, total: 1, live: 0 });
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-row="d1"]'));
		const shown = () => (target.querySelector('[data-discuss-row="d1"]') as HTMLElement).innerHTML;
		expect(shown()).toContain('等你蒙眼挑：用哪个好');
		expect(shown()).not.toMatch(/gpt-chat|claude-chat/);
		(target.querySelector('[data-discuss-smart="off"]') as HTMLElement).click();
		await sleep(20);
		expect(target.querySelector('[data-discuss-blind-toggle]')).toBeFalsy();
		(target.querySelector('[data-discuss-mode="compare"]') as HTMLElement).click();
		await sleep(20);
		const chip = target.querySelector('[data-discuss-blind-toggle]') as HTMLElement;
		expect(chip.getAttribute('aria-pressed')).toBe('false');
		chip.click();
		const box = target.querySelector('#discuss-question') as HTMLTextAreaElement;
		box.value = '哪个更快？';
		box.dispatchEvent(new Event('input'));
		await sleep(20);
		api.createDiscussion.mockResolvedValue({ id: 'new3', asks: [] });
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new Event('submit', { cancelable: true }));
		await until(() => api.createDiscussion.mock.calls.length > 0);
		expect(api.createDiscussion.mock.calls[0][1]).toMatchObject({ mode: 'compare', blind: true });
	});

	it('takes what a chat handed over: ticked models, the draft, files, the conversation, a way back', async () => {
		localStorage.removeItem('halo.discuss.last'); // ticked models mean the user set the table
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({
				to: 'discuss',
				text: '预算 3000 去哪？',
				models: ['m-ds', 'm-claude'],
				files: [{ id: 'f-1', name: 'plan.txt', type: 'file' }],
				context: '用户：想周末出去玩\n\n助手：可以去杭州',
				from: { kind: 'chat', id: 'chat-9', title: '周末出游' },
				at: Date.now()
			})
		);
		api.createDiscussion.mockResolvedValue({ id: 'new1' });
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		const seatText = () => [...target.querySelectorAll('[data-discuss-seat]')].map((el: any) => el.textContent.replace(/\s+/g, ' ').replace(' · 自动匹配', '').trim());
		expect(seatText()).toEqual(['deepseek-chat', 'claude-chat']);
		expect((target.querySelector('#discuss-question') as any).value).toBe('预算 3000 去哪？');
		expect(target.querySelector('[data-discuss-attachments]')!.textContent).toContain('plan.txt');
		expect(target.querySelector('[data-discuss-context]')!.textContent).toContain('带上对话「周末出游」作背景');
		const back = target.querySelector('[data-handoff-back]') as any;
		expect(back.getAttribute('href')).toBe('/c/chat-9');
		expect(back.textContent).toContain('返回对话「周末出游」');
		expect(sessionStorage.getItem('halo.handoff')).toBeNull();

		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createDiscussion.mock.calls.length > 0);
		const form = api.createDiscussion.mock.calls[0][1];
		expect(form.smart).toBe(false);
		expect(form.seats.map((s: any) => s.model)).toEqual(['m-ds', 'm-claude']);
		expect(form.files).toEqual(['f-1']);
		expect(form.context).toEqual({ text: '用户：想周末出去玩\n\n助手：可以去杭州', title: '周末出游', chat_id: 'chat-9' });
	});

	it('a question handed over for 主持人安排 can be started without editing it first', async () => {
		localStorage.removeItem('halo.discuss.last');
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({ to: 'discuss', text: '周末去哪？', models: [], files: [], context: '用户：想出去玩', from: null, at: Date.now() })
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-discuss-planner]'));
		await sleep(20);
		expect((target.querySelector('#discuss-question') as any).value).toBe('周末去哪？');
		expect(target.querySelector('[data-discuss-start]')!.hasAttribute('disabled')).toBe(false);
	});

	it('one ticked model gets a second seat; the background can be left out', async () => {
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({ to: 'discuss', text: '', models: ['m-claude'], files: [], context: '用户：你好', from: null, at: Date.now() })
		);
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		const seats = [...target.querySelectorAll('[data-discuss-seat]')].map((el: any) => el.textContent.replace(/\s*· 自动匹配/, '').trim());
		expect(seats).toEqual(['claude-chat', 'gpt-chat']);
		expect(target.querySelector('[data-handoff-back]')).toBeFalsy();
		(target.querySelector('[data-discuss-context-remove]') as any).click();
		await sleep(20);
		expect(target.querySelector('[data-discuss-context]')).toBeFalsy();
	});

	it('a dropped response is sent again with the same key and never makes a second discussion', async () => {
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		const box = target.querySelector('#discuss-question') as any;
		box.value = '武夷山竹筏漂流体验如何';
		box.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(20);
		api.createDiscussion
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValueOnce({ id: 'first', asks: [], deduplicated: true });
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => nav.goto.mock.calls.length > 0, 10000);
		const keys = api.createDiscussion.mock.calls.map((c: any[]) => c[1].client_key);
		expect(keys).toHaveLength(2);
		expect(keys[0]).toBeTruthy();
		expect(keys[1]).toBe(keys[0]);
		expect(nav.goto).toHaveBeenCalledWith('/discuss/first');
		expect(toasts.info).toHaveBeenCalled();
		expect(toasts.error).not.toHaveBeenCalled();
	});

	it('an error from the server is shown, and asking again after changing the question uses a new key', async () => {
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		const box = target.querySelector('#discuss-question') as any;
		const ask = async (text: string) => {
			box.value = text;
			box.dispatchEvent(new (globalThis as any).Event('input'));
			await sleep(20);
			target.querySelector('[data-discuss-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		};
		api.createDiscussion.mockRejectedValueOnce(new api.DiscussApiError(429, '已有 2 个讨论在进行'));
		await ask('问题一');
		await until(() => toasts.error.mock.calls.length > 0);
		expect(toasts.error.mock.calls[0][0]).toContain('已有 2 个讨论');
		expect(api.createDiscussion).toHaveBeenCalledTimes(1); // not retried
		api.createDiscussion.mockResolvedValueOnce({ id: 'x', asks: [] });
		await ask('问题二');
		await until(() => nav.goto.mock.calls.length > 0);
		const [first, second] = api.createDiscussion.mock.calls.map((c: any[]) => c[1].client_key);
		expect(second).not.toBe(first);
	});
	it('a seat can be given a picked assistant and a duty; 自动匹配 can be turned off', async () => {
		const target = await mount();
		await until(() => target.querySelectorAll('[data-discuss-seat]').length > 0);
		expect(target.querySelector('[data-discuss-automatch-toggle]')!.getAttribute('aria-pressed')).toBe('true');
		(target.querySelector('[data-discuss-seat="0"]') as any).click();
		await until(() => !!target.querySelector('[data-discuss-seat-editor]'));
		(target.querySelector('[data-discuss-assist="pick"]') as any).click();
		await until(() => !!target.querySelector('[data-discuss-assist-option="model:a1"]'));
		(target.querySelector('[data-discuss-assist-option="model:a1"]') as any).click();
		await sleep(20);
		const duty = target.querySelector('[data-discuss-seat-duty]') as any;
		duty.value = '分析架构收益';
		duty.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(20);
		expect(target.querySelector('[data-discuss-seat="0"]')!.textContent).toContain('软件架构师');
		(target.querySelector('[data-discuss-automatch-toggle]') as any).click();
		await sleep(20);
		const box = target.querySelector('#discuss-question') as any;
		box.value = '要不要迁移到微服务？';
		box.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(20);
		api.createDiscussion.mockResolvedValue({ id: 'n2', asks: [] });
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => nav.goto.mock.calls.length > 0);
		const form = api.createDiscussion.mock.calls[0][1];
		expect(form.auto_match).toBe(false);
		expect(form.seats[0]).toEqual({ model: 'm-gpt', role: '', assist: 'pick', assistant: 'model:a1', duty: '分析架构收益' });
		expect(form.seats[1]).toEqual({ model: 'm-ds', role: '' });
		expect(JSON.parse(localStorage.getItem('halo.discuss.last')!)).toMatchObject({ autoMatch: false });
	});
});

it('restores only the owner’s unsent discuss form; never auto-starts or resurrects a submitted draft', async () => {
	const key = 'halo.unsent.v1.owner.discuss';
	sessionStorage.removeItem(key); stores.user.set({id:'owner',role:'admin'});
	let target=await mount();
	let input=target.querySelector('#discuss-question') as HTMLTextAreaElement;
	input.value='检查长草稿'; input.dispatchEvent(new Event('input'));
	await until(() => !!sessionStorage.getItem(key));
	app.$destroy(); stores.user.set({id:'other',role:'user'});
	target=await mount(); expect((target.querySelector('#discuss-question') as HTMLTextAreaElement).value).toBe('');
	expect(api.createDiscussion).not.toHaveBeenCalled(); app.$destroy(); stores.user.set({id:'owner',role:'admin'});
	target=await mount(); input=target.querySelector('#discuss-question') as HTMLTextAreaElement;
	expect(input.value).toBe('检查长草稿'); expect(target.textContent).toContain('已恢复');
	api.createDiscussion.mockResolvedValue({id:'saved',asks:[]});
	target.querySelector('[data-discuss-composer]')!.dispatchEvent(new Event('submit',{cancelable:true}));
	await until(() => nav.goto.mock.calls.length > 0);
	expect(sessionStorage.getItem(key)).toBeNull(); app.$destroy(); target=await mount();
	expect((target.querySelector('#discuss-question') as HTMLTextAreaElement).value).toBe('');
	stores.user.set(undefined);
});

it('does not spend discussion rounds with a missing attachment, and retries from its own chip', async () => {
	files.uploadFileReliably.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({file:{id:'retry-id'}});
	const target=await mount(), input=target.querySelector('#discuss-question') as HTMLTextAreaElement;
	input.value='评审这个文件'; input.dispatchEvent(new Event('input'));
	const drop = Object.assign(new Event('drop', { cancelable: true }), {
		dataTransfer: { files: [new File(['only synthetic'], 'spec.txt', { type: 'text/plain' })] }
	});
	const form=target.querySelector('[data-discuss-composer]')!;
	form.dispatchEvent(drop); await until(() => !!target.querySelector('[data-attachment-state="failed"]'));
	expect((target.querySelector('[data-discuss-start]') as HTMLButtonElement).disabled).toBe(true);
	form.dispatchEvent(new Event('submit',{cancelable:true})); expect(api.createDiscussion).not.toHaveBeenCalled();
	(target.querySelector('[title="offline"]') as HTMLButtonElement).click();
	await until(() => !!target.querySelector('[data-attachment-state="ready"]'));
	api.createDiscussion.mockResolvedValue({id:'restored',asks:[]});
	form.dispatchEvent(new Event('submit',{cancelable:true}));
	await until(() => !!api.createDiscussion.mock.calls.length);
	expect(api.createDiscussion.mock.calls[0][1].files).toEqual(['retry-id']);
});

it('reopens a saved lineup with exact roles, duties and explicitly chosen assistants in the create form', async () => {
	const {storeRepeatSeats} = await import('$lib/utils/mode-form-draft');
	const origWindow=window;
	stores.user.set({id:'lineup-owner',role:'admin'});
	storeRepeatSeats('lineup-owner','round-1',{
		mode:'debate',rounds:3,moderator:'m-claude', autoMatch:false,
		seats:[{model:'m-gpt',role:'投资人',duty:'核算成本',assist:'pick',assistant:'model:a1'},{model:'m-ds',role:'反方',duty:'找风险',assist:'generic'}]
	});
	vi.stubGlobal('window', new Proxy(origWindow,{get:(o,k) => k==='location'? new URL('http://localhost/discuss?repeat=round-1') : Reflect.get(o,k)}));
	try {
		const target=await mount(); const question=target.querySelector('#discuss-question') as HTMLTextAreaElement;
		question.value='新问题'; question.dispatchEvent(new Event('input')); await sleep(20);
		api.createDiscussion.mockResolvedValue({id:'new-room',asks:[]});
		target.querySelector('[data-discuss-composer]')!.dispatchEvent(new Event('submit',{cancelable:true}));
		await until(() => !!api.createDiscussion.mock.calls.length);
		expect(api.createDiscussion.mock.calls[0][1]).toMatchObject({smart:false, mode:'debate', moderator:'m-claude',auto_match:false,
			seats:[{model:'m-gpt',role:'投资人',duty:'核算成本',assistant:'model:a1',assist:'pick'},{model:'m-ds',role:'反方',duty:'找风险',assist:'generic'}]});
	} finally { vi.unstubAllGlobals(); stores.user.set(undefined); }
});


it('saves a discussion explicitly and resumes the full form in a fresh session without starting', async () => {
	const owner = 'two-devices';
	stores.user.set({ id: owner, role: 'user' });
	account.saveDraft.mockImplementation(async (_token, _mode, draft) => ({ revision: 'r1', draft, missing_files: [] }));
	let target = await mount();
	const input = () => target.querySelector('#discuss-question') as HTMLTextAreaElement;
	const action = (label: string) => Array.from(target.querySelectorAll<HTMLButtonElement>('[data-account-draft] button'))
		.find(b => b.textContent?.includes(label));
	input().value = '下班后继续';
	input().dispatchEvent(new Event('input'));
	await until(() => !!action('保存到账号'));
	action('保存到账号')!.click();
	await until(() => !!target.textContent?.includes('已保存，可在其他设备继续'));
	const saved = await account.saveDraft.mock.results[0].value;
	expect(saved.draft.options.seats.length).toBeGreaterThan(0);
	app.$destroy();
	sessionStorage.removeItem('halo.unsent.v1.' + owner + '.discuss');
	account.getDraft.mockResolvedValue(saved);
	target = await mount();
	await until(() => !!action('继续账号草稿'));
	expect(input().value).toBe('');
	action('继续账号草稿')!.click();
	await until(() => input().value === '下班后继续');
	expect(api.createDiscussion).not.toHaveBeenCalled();
	stores.user.set(undefined);
});
