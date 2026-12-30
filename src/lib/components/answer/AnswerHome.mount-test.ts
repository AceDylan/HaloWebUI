// 精答 home: the dispatcher picks among text models (not Hermes, not image models, not the
// assistants themselves), the library strip, starting a run (once per question), the list.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/answer');

const api = vi.hoisted(() => ({
	listAnswers: vi.fn(),
	listAnswerAssistants: vi.fn(),
	createAnswer: vi.fn(),
	deleteAnswer: vi.fn(),
	AnswerApiError: class AnswerApiError extends Error {
		status: number;
		constructor(status: number, message: string) {
			super(message);
			this.status = status;
		}
	}
}));
vi.mock('$lib/apis/answers', () => api);
const files = vi.hoisted(() => ({ uploadFileReliably: vi.fn(), uploadErrorText: (e: any) => e.message }));
vi.mock('$lib/utils/reliable-upload', () => files);
const account = vi.hoisted(() => ({
	getDraft: vi.fn(), saveDraft: vi.fn(), forgetDraft: vi.fn()
}));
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
	Home = (await import('./AnswerHome.svelte')).default;
}, 60000);

beforeEach(() => {
	[api.listAnswers, api.listAnswerAssistants, api.createAnswer, api.deleteAnswer].forEach((fn: any) => fn.mockReset());
	Object.values(toasts).forEach((fn: any) => fn.mockReset());
	nav.goto.mockReset();
	files.uploadFileReliably.mockReset();
	account.getDraft.mockResolvedValue(null);
	localStorage.removeItem('halo.answer.last');
	sessionStorage.removeItem('halo.handoff');
	localStorage.token = 't';
	stores.models.set([
		{ id: 'd.deepseek-chat', name: 'deepseek-chat', selection_id: 'm-ds' },
		{ id: 'c.gpt-image', name: 'gpt-image', selection_id: 'm-img' },
		{ id: 'h.hermes-agent', name: 'hermes-agent', selection_id: 'm-h', original_id: 'hermes-agent' },
		{ id: 'f.claude-chat', name: 'claude-chat', selection_id: 'm-claude' },
		{ id: 'answer-1', name: '合同审查', info: { base_model_id: 'm-ds', meta: {} } }
	]);
	stores.config.set({ hermes_agent_model_ids: ['hermes-agent'], features: { enable_web_search: true } } as any);
	api.listAnswerAssistants.mockResolvedValue({
		assistants: [
			{
				id: 'answer-1',
				name: '合同审查',
				description: '逐条找合同风险',
				emoji: '⚖️',
				base: 'm-ds',
				baseName: 'deepseek-chat',
				editable: true,
				ref: 'model:answer-1',
				source: 'answer',
				hidden: true
			}
		],
		may_create: true
	});
	api.listAnswers.mockResolvedValue({
		items: [
			{
				id: 'r1',
				title: '押金条款风险',
				updated_at: Math.floor(Date.now() / 1000) - 60,
				created_at: 1,
				folder_id: null,
				archived: false,
				running: false,
				status: 'done',
				question: '押金条款有什么风险？',
				preview: '退还期限要写清',
				assistant: { id: 'answer-1', name: '合同审查', emoji: '⚖️', action: 'create' },
				research: true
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
const submit = (target: any) => target.querySelector('[data-answer-composer]').dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));

describe('AnswerHome', () => {
	it('reads the history a page at a time and searches it on the server', async () => {
		const run = (id: string, at: number) => ({
			id,
			title: `问题 ${id}`,
			updated_at: at,
			created_at: 1,
			folder_id: null,
			archived: false,
			running: false,
			status: 'done',
			question: `问题 ${id}`,
			preview: '',
			assistant: null
		});
		api.listAnswers.mockImplementation(async (_token: string, opts: any) =>
			opts?.q
				? { items: [run('found', 50)], next: null, total: 1, live: 0 }
				: opts?.before
					? { items: [run('old', 10)], next: null, total: null, live: 0 }
					: { items: [run('new', 100), run('mid', 90)], next: '90:mid', total: 3, live: 0 }
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-row="mid"]'));
		expect(api.listAnswers.mock.calls[0][1]).toMatchObject({ limit: 30, q: '' });
		(target.querySelector('[data-load-more-button]') as any).click();
		await until(() => !!target.querySelector('[data-answer-row="old"]'));
		expect(api.listAnswers.mock.calls.at(-1)[1]).toMatchObject({ before: '90:mid' });
		expect(target.querySelector('[data-load-more]')).toBeFalsy();

		const search = target.querySelector('input[type="search"]') as any;
		search.value = '押金';
		search.dispatchEvent(new (globalThis as any).Event('input'));
		await until(() => !!target.querySelector('[data-answer-row="found"]'));
		expect(api.listAnswers.mock.calls.at(-1)[1]).toMatchObject({ q: '押金' });
		expect(target.querySelector('[data-answer-row="old"]')).toBeFalsy();
	});

	it('filters by state on the server: 进行中 asks for the live runs, and those rows wear the edge light', async () => {
		const run = (id: string, status: string) => ({
			id,
			title: `问题 ${id}`,
			updated_at: 100,
			created_at: 1,
			folder_id: null,
			archived: false,
			running: status === 'answering',
			status,
			question: `问题 ${id}`,
			preview: '',
			assistant: null
		});
		api.listAnswers.mockImplementation(async (_token: string, opts: any) =>
			opts?.status === 'live'
				? { items: [run('going', 'answering')], next: null, total: 1, live: 1 }
				: { items: [run('going', 'answering'), run('over', 'done')], next: null, total: 2, live: 1 }
		);
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-row="over"]'));
		const tabs = [...target.querySelectorAll('[data-answer-filter]')] as any[];
		expect(tabs.map((t) => t.getAttribute('role'))).toEqual(['tab', 'tab', 'tab', 'tab']);
		expect(tabs[0].getAttribute('aria-selected')).toBe('true');
		const going = target.querySelector('[data-answer-row="going"]')!;
		expect(going.classList.contains('sc-row-live')).toBe(true);
		expect(going.querySelector('.sc-edge')).toBeTruthy();
		expect(target.querySelector('[data-answer-row="over"]')!.classList.contains('sc-row-live')).toBe(false);

		(target.querySelector('[data-answer-filter="live"]') as any).click();
		await until(() => !target.querySelector('[data-answer-row="over"]'));
		expect(api.listAnswers.mock.calls.at(-1)[1]).toMatchObject({ status: 'live', q: '' });
		expect(target.querySelector('[data-answer-filter="live"]')!.getAttribute('aria-selected')).toBe('true');
		expect(target.querySelector('[data-answer-row="going"]')).toBeTruthy();
	});

	it('uploads dropped files with a progress ring and sends their ids', async () => {
		let release: (v: any) => void = () => {};
		files.uploadFileReliably.mockImplementation((_t: string, file: File, opts: any) => {
			opts.onProgress?.({ loaded: 40, total: 100, percent: 40 });
			return new Promise((resolve) => (release = () => resolve({ file: { id: `id-${file.name}` }, reused: false })));
		});
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-input]'));
		const drop = new (globalThis as any).Event('drop', { cancelable: true });
		drop.dataTransfer = { files: [new File(['计划'], 'plan.txt', { type: 'text/plain' })] };
		target.querySelector('[data-answer-composer]')!.dispatchEvent(drop);
		await until(() => !!target.querySelector('[data-attachment-state="uploading"]'));
		expect(target.querySelector('[data-answer-attachments]')!.textContent).toContain('40%');
		expect(files.uploadFileReliably.mock.calls[0][2].process).toBeUndefined(); // documents are read for their text
		const box = target.querySelector('#answer-question') as any;
		box.value = '评审这个计划';
		box.dispatchEvent(new (globalThis as any).Event('input'));
		await sleep(20);
		expect((target.querySelector('[data-answer-start]') as any).disabled).toBe(true); // still uploading
		release(null);
		await until(() => !!target.querySelector('[data-attachment-state="ready"]'));
		expect((target.querySelector('[data-answer-start]') as any).disabled).toBe(false);
		api.createAnswer.mockResolvedValue({ id: 'n2', asks: [] });
		target.querySelector('[data-answer-composer]')!.dispatchEvent(new (globalThis as any).Event('submit', { cancelable: true }));
		await until(() => api.createAnswer.mock.calls.length > 0);
		expect(api.createAnswer.mock.calls[0][1].files).toEqual(['id-plan.txt']);
	});

	it('blocks submission after upload failure until the failed attachment is removed', async () => {
		files.uploadFileReliably.mockRejectedValue(new Error('上传失败'));
		const target = await mount();
		const input = target.querySelector('[data-answer-input]') as any;
		input.value = '查看附件';
		input.dispatchEvent(new (globalThis as any).Event('input'));
		const paste = new (globalThis as any).Event('paste', { cancelable: true });
		paste.clipboardData = { files: [new File(['text'], 'bad.txt', { type: 'text/plain' })] };
		input.dispatchEvent(paste);
		await until(() => !!target.querySelector('[data-attachment-state="failed"]'));
		expect((target.querySelector('[data-answer-start]') as any).disabled).toBe(true);
		submit(target);
		await tick();
		expect(api.createAnswer).not.toHaveBeenCalled();
		(target.querySelector('[aria-label="去掉 bad.txt"]') as any).click();
		await tick();
		expect((target.querySelector('[data-answer-start]') as any).disabled).toBe(false);
	});
	it('offers text models as the dispatcher, shows the library and the runs', async () => {
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-row="r1"]'));
		const options = [...target.querySelectorAll('[data-answer-planner] option')].map((o: any) => o.textContent.trim());
		expect(options).toEqual(['deepseek-chat', 'claude-chat']);
		expect((target.querySelector('[data-answer-start]') as HTMLButtonElement).disabled).toBe(true);
		await until(() => !!target.querySelector('[data-answer-library-item="answer-1"]'));
		expect(target.querySelector('[data-answer-library-item="answer-1"]')!.textContent).toContain('合同审查');
		const row = target.querySelector('[data-answer-row="r1"]')!.textContent!.replace(/\s+/g, ' ');
		expect(row).toContain('押金条款风险');
		expect(row).toContain('新建 · 合同审查');
		expect(row).toContain('已答完');
		expect(target.querySelector('[data-answer-row="r1"] a')!.getAttribute('href')).toBe('/answer/r1');
	});

	it('starts a run with the strong dispatcher, sends it once per question, and opens it', async () => {
		api.createAnswer.mockResolvedValueOnce({ id: 'new1', run: null });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-input]'));
		const input = target.querySelector('[data-answer-input]') as any;
		input.value = '劳动合同的竞业限制合理吗？';
		input.dispatchEvent(new (globalThis as any).Event('input'));
		await tick();
		expect((target.querySelector('[data-answer-start]') as HTMLButtonElement).disabled).toBe(false);
		submit(target);
		await until(() => nav.goto.mock.calls.length === 1);
		expect(nav.goto.mock.calls[0][0]).toBe('/answer/new1');
		const form = api.createAnswer.mock.calls[0][1];
		expect(form).toMatchObject({ question: '劳动合同的竞业限制合理吗？', planner: 'm-claude', research: true, context: null, assistant: null });
		expect(form.client_key).toBeTruthy();
		expect(JSON.parse(localStorage.getItem('halo.answer.last')!)).toEqual({ planner: 'm-claude', research: true });
	});

	it('offers three ways to look things up; 深度研究 is chosen for one subject and then gone again', async () => {
		stores.user.set({ id: 'u1', role: 'admin' });
		api.createAnswer.mockResolvedValue({ id: 'deep1', run: null });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-reach]'));
		const options = [...target.querySelectorAll<HTMLButtonElement>('[data-ad-reach]')];
		expect(options.map((o) => o.textContent)).toEqual(['不联网', '按需联网', '深度研究']);
		expect(options.map((o) => o.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false']);
		expect(target.querySelector('[data-answer-local-inspect-toggle]')).toBeTruthy();
		expect(target.querySelector('[data-answer-deep-hint]')).toBeFalsy();

		options[2].click();
		await tick();
		expect(target.querySelector('[data-answer-start]')!.textContent).toContain('深度研究');
		expect(target.querySelector('[data-answer-deep-hint]')!.textContent).toContain('你确认后才开始搜');
		expect(target.querySelector('[data-answer-input]')!.getAttribute('placeholder')).toContain('给一个主题');
		// nothing on this machine is looked into for a subject
		expect(target.querySelector('[data-answer-local-inspect-toggle]')).toBeFalsy();
		const input = target.querySelector<HTMLTextAreaElement>('[data-answer-input]')!;
		input.value = '家用储能值不值得装';
		input.dispatchEvent(new Event('input'));
		await tick();
		submit(target);
		await until(() => nav.goto.mock.calls.length === 1);
		expect(api.createAnswer.mock.calls[0][1]).toMatchObject({ question: '家用储能值不值得装', deep: true, research: true });
		// not remembered: the next question is an ordinary one
		expect(JSON.parse(localStorage.getItem('halo.answer.last.u1')!)).toEqual({ planner: 'm-claude', research: true });
		app.$destroy();
		document.body.innerHTML = '';
		const again = await mount();
		await until(() => !!again.querySelector('[data-answer-reach]'));
		expect(again.querySelector('[data-answer-reach]')!.getAttribute('data-answer-reach')).toBe('auto');
		stores.user.set(undefined);
		localStorage.removeItem('halo.answer.last.u1');
	});

	it('不联网 is remembered, and sends an ordinary question without the web', async () => {
		api.createAnswer.mockResolvedValue({ id: 'off1', run: null });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-reach]'));
		target.querySelector<HTMLButtonElement>('[data-ad-reach="off"]')!.click();
		const input = target.querySelector<HTMLTextAreaElement>('[data-answer-input]')!;
		input.value = '写一首关于秋天的诗';
		input.dispatchEvent(new Event('input'));
		await tick();
		submit(target);
		await until(() => nav.goto.mock.calls.length === 1);
		const form = api.createAnswer.mock.calls[0][1];
		expect(form.research).toBe(false);
		expect(form).not.toHaveProperty('deep');
		expect(JSON.parse(localStorage.getItem('halo.answer.last')!)).toEqual({ planner: 'm-claude', research: false });
	});

	it('参考我的记忆 is on while memory is on in the settings, can be left out, and is not for 深度研究', async () => {
		let target = await mount();
		await until(() => !!target.querySelector('[data-answer-reach]'));
		expect(target.querySelector('[data-memory-toggle]')).toBeFalsy();
		app.$destroy();
		document.body.innerHTML = '';
		stores.settings.set({ memory: true });
		target = await mount();
		await until(() => !!target.querySelector('[data-memory-toggle]'));
		target.querySelector<HTMLButtonElement>('[data-ad-reach="deep"]')!.click();
		await tick();
		expect(target.querySelector('[data-memory-toggle]')).toBeFalsy();
		target.querySelector<HTMLButtonElement>('[data-ad-reach="auto"]')!.click();
		await tick();
		const chip = target.querySelector<HTMLButtonElement>('[data-memory-toggle]')!;
		expect(chip.getAttribute('aria-pressed')).toBe('true');
		chip.click();
		const input = target.querySelector<HTMLTextAreaElement>('[data-answer-input]')!;
		input.value = '买哪个手机';
		input.dispatchEvent(new Event('input'));
		await tick();
		api.createAnswer.mockResolvedValue({ id: 'mem1', run: null });
		submit(target);
		await until(() => nav.goto.mock.calls.length === 1);
		expect(api.createAnswer.mock.calls[0][1].memory).toBe(false);
		stores.settings.set({});
	});

	it('lists 深度研究 with what it read, marks one that waits, and can show only those', async () => {
		const run = (id: string, over: Record<string, unknown> = {}) => ({
			id, title: `问题 ${id}`, updated_at: 100, created_at: 1, folder_id: null, archived: false, running: false,
			status: 'done', question: `问题 ${id}`, preview: '', assistant: { id: 'm-claude', name: 'claude-chat', action: 'direct' }, research: true, ...over
		});
		const report = run('report', { deep: { questions: 5, sources: 31, searches: 14 } });
		const waits = run('waits', { status: 'confirming', assistant: null, deep: { questions: 4, sources: 0, searches: 0 } });
		api.listAnswers.mockImplementation(async (_token: string, opts?: { deep?: boolean }) => ({
			items: opts?.deep ? [report, waits] : [report, waits, run('plain')], next: null, total: 3, live: 0
		}));
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-row="plain"]'));
		const rowText = (id: string) => target.querySelector(`[data-answer-row="${id}"]`)!.textContent!.replace(/\s+/g, ' ');
		expect(rowText('report')).toContain('深度研究 5 个小问题 · 31 篇资料');
		expect(rowText('report')).toContain('已写完');
		expect(rowText('waits')).toContain('等你确认');
		expect(target.querySelector('[data-answer-row="waits"]')!.classList.contains('sc-row-live')).toBe(false);
		expect(rowText('plain')).toContain('直接回答 · claude-chat · 联网');
		expect(target.querySelectorAll('[data-answer-row-deep]').length).toBe(2);

		target.querySelector<HTMLButtonElement>('[data-answer-filter="deep"]')!.click();
		await until(() => !target.querySelector('[data-answer-row="plain"]'));
		expect(api.listAnswers.mock.calls.at(-1)[1]).toMatchObject({ deep: true });
		expect(api.listAnswers.mock.calls.at(-1)[1].status).toBeUndefined();
	});

	it('a draft handed over from a chat brings its conversation, which can be dropped', async () => {
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({
				to: 'answer',
				text: '押金多久退？',
				models: [],
				files: [{ id: 'contract', name: 'contract.txt', type: 'file' }],
				context: '用户：我在北京租房',
				from: { kind: 'chat', id: 'c-1', title: '租房' },
				at: Date.now()
			})
		);
		api.createAnswer.mockResolvedValue({ id: 'new2', run: null });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-context]'));
		expect((target.querySelector('[data-answer-input]') as any).value).toBe('押金多久退？');
		expect((target.querySelector('[data-answer-start]') as HTMLButtonElement).disabled).toBe(false);
		expect(target.querySelector('[data-answer-context]')!.textContent).toContain('对话「租房」');
		submit(target);
		await until(() => api.createAnswer.mock.calls.length === 1);
		expect(api.createAnswer.mock.calls[0][1].files).toEqual(['contract']);
		expect(api.createAnswer.mock.calls[0][1].context).toEqual({ text: '用户：我在北京租房', title: '租房', chat_id: 'c-1' });
	});

	it('enables a handed-over draft when text models arrive after mounting', async () => {
		stores.models.set([]);
		sessionStorage.setItem(
			'halo.handoff',
			JSON.stringify({ to: 'answer', text: '押金多久退？', models: [], files: [], context: '', from: null, at: Date.now() })
		);
		api.createAnswer.mockResolvedValue({ id: 'new-delayed', run: null });
		const target = await mount();
		await tick();
		const button = target.querySelector('[data-answer-start]') as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect((target.querySelector('[data-answer-input]') as HTMLTextAreaElement).value).toBe('');

		stores.models.set([{ id: 'f.claude-chat', name: 'claude-chat', selection_id: 'm-claude' }]);
		await tick();
		expect((target.querySelector('[data-answer-input]') as HTMLTextAreaElement).value).toBe('押金多久退？');
		expect(button.disabled).toBe(false);
		submit(target);
		await until(() => api.createAnswer.mock.calls.length === 1);
		expect(api.createAnswer.mock.calls[0][1]).toMatchObject({ question: '押金多久退？', planner: 'm-claude' });
	});

	it('with no model at all says who can fix it and why 精答 is off', async () => {
		stores.models.set([]);
		stores.modelsStatus.set('ready');
		stores.user.set({ id: 'kid', role: 'user' });
		try {
			const target = await mount();
			await tick();
			const button = target.querySelector('[data-answer-start]') as HTMLButtonElement;
			expect(button.disabled).toBe(true);
			expect(button.getAttribute('title')).toContain('请联系管理员开通');
			expect(target.querySelector('[data-answer-no-models]')!.textContent).toContain('请联系管理员开通');
			expect(target.querySelector('[data-answer-no-models] a')).toBeFalsy();
		} finally {
			stores.modelsStatus.set('idle');
			stores.user.set(undefined);
		}
	});

	it('a tap on a library assistant makes it the one that answers', async () => {
		api.createAnswer.mockResolvedValueOnce({ id: 'new3', run: null });
		const target = await mount();
		await until(() => !!target.querySelector('[data-answer-library-item="answer-1"]'));
		(target.querySelector('[data-answer-library-item="answer-1"]') as any).click();
		await until(() => !!target.querySelector('[data-answer-chosen]'));
		expect(target.querySelector('[data-answer-chosen]')!.textContent).toContain('合同审查');
		const input = target.querySelector('[data-answer-input]') as any;
		input.value = '帮我看看这份合同';
		input.dispatchEvent(new (globalThis as any).Event('input'));
		submit(target);
		await until(() => api.createAnswer.mock.calls.length === 1);
		expect(api.createAnswer.mock.calls[0][1].assistant).toBe('model:answer-1');
	});
});

it('restores only the owner’s unsent answer form; never auto-starts or resurrects a submitted draft', async () => {
	const key = 'halo.unsent.v1.owner.answer';
	sessionStorage.removeItem(key); stores.user.set({id:'owner',role:'admin'});
	let target=await mount();
	let input=target.querySelector('#answer-question') as HTMLTextAreaElement;
	input.value='检查长草稿'; input.dispatchEvent(new Event('input'));
	await until(() => !!sessionStorage.getItem(key));
	app.$destroy(); stores.user.set({id:'other',role:'user'});
	target=await mount(); expect((target.querySelector('#answer-question') as HTMLTextAreaElement).value).toBe('');
	expect(api.createAnswer).not.toHaveBeenCalled(); app.$destroy(); stores.user.set({id:'owner',role:'admin'});
	target=await mount(); input=target.querySelector('#answer-question') as HTMLTextAreaElement;
	expect(input.value).toBe('检查长草稿'); expect(target.textContent).toContain('已恢复');
	api.createAnswer.mockResolvedValue({id:'saved',asks:[]});
	target.querySelector('[data-answer-composer]')!.dispatchEvent(new Event('submit',{cancelable:true}));
	await until(() => nav.goto.mock.calls.length > 0);
	expect(sessionStorage.getItem(key)).toBeNull(); app.$destroy(); target=await mount();
	expect((target.querySelector('#answer-question') as HTMLTextAreaElement).value).toBe('');
	stores.user.set(undefined);
});


it('restores an account snapshot only on demand and blocks submission with a missing upload', async () => {
	stores.user.set({ id: 'second-device', role: 'user' });
	account.getDraft.mockResolvedValue({ revision: 'r1', missing_files: ['gone'], draft: {
		question: '跨设备继续', background: '保留背景', origin: null,
		files: [{ id: 'gone', name: '素材.txt', type: 'file' }], options: { research: true }
	} });
	const target = await mount();
	const resume = () => Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('继续账号草稿'));
	await until(() => !!resume());
	expect((target.querySelector('#answer-question') as HTMLTextAreaElement).value).toBe('');
	resume()!.click();
	await until(() => (target.querySelector('#answer-question') as HTMLTextAreaElement).value === '跨设备继续');
	submit(target);
	expect(api.createAnswer).not.toHaveBeenCalled();
	expect(target.textContent).toContain('附件已失效');
	stores.user.set(undefined);
});
