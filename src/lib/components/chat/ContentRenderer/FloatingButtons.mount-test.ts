// Mounts the buttons over a selection: 「核实」 is offered where web search is and asks the server with
// the words around the selection; every answer is read from the server, also after a remount; the
// model of each button is picked in the card.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writable } from 'svelte/store';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const api = vi.hoisted(() => ({ start: vi.fn(), follow: vi.fn(), drop: vi.fn(), save: vi.fn() }));
vi.mock('$lib/apis/selection-answers', async (original) => ({
	...(await original<typeof import('$lib/apis/selection-answers')>()),
	startSelectionAnswer: api.start,
	followSelectionAnswer: api.follow,
	dropSelectionAnswer: api.drop
}));
vi.mock('$lib/utils/user-settings', () => ({ saveUserSettingsPatch: api.save }));
vi.mock('$lib/components/chat/Messages/Markdown.svelte', async () => ({
	default: (await import('$lib/test-support/ContentStub.svelte')).default
}));
vi.mock('svelte-sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), message: vi.fn() } }));

const until = async (check: () => unknown) => {
	const end = Date.now() + 10000;
	while (!check()) {
		if (Date.now() > end) throw new Error(`timed out: ${document.body.textContent}`);
		await new Promise((done) => setTimeout(done, 10));
	}
};
type Thread = import('$lib/utils/selection-threads').SelectionThread;
type Mounted = { $destroy: () => void; $set: (props: Record<string, unknown>) => void };
let app: Mounted | null = null;
let threads: Thread[] = [];
let saves: unknown[] = [];
const answered = (content: string, more = {}) => ({ content, state: 'done', error: '', model: '', usage: null, ...more });
const quote = '珠峰高 8848.86 米';
const mount = async (props: Record<string, unknown> = {}) => {
	const { default: FloatingButtons } = await import('./FloatingButtons.svelte');
	const target = document.createElement('div');
	document.body.appendChild(target);
	threads = (props.threads as Thread[]) ?? [];
	saves = [];
	app = new FloatingButtons({
		target,
		context: new Map([['i18n', writable({ t: (key: string) => key })]]),
		props: {
			id: 'm1',
			model: 'gpt-chat',
			messages: [
				{ role: 'user', content: '珠峰多高' },
				{ role: 'assistant', content: `<details type="reasoning">${quote}？想想</details>${quote}。` }
			],
			pendingSelection: { quote, sourceMessageHash: 'h', anchor: { start: 0, end: 5, exact: quote, prefix: '', suffix: '' } },
			pendingSelectionPosition: { top: 0, left: 0 },
			onThreadsChange: (update: (list: Thread[]) => Thread[], options?: { persist?: boolean }) => {
				if (options?.persist !== false) saves.push(options);
				threads = update(threads);
				app?.$set({ threads, threadLayouts: { [threads[0]?.id]: { markerTop: 0, markerLeft: 0, cardTop: 0, cardLeft: 0, cardMaxWidth: 300 } } });
			},
			onSetActiveThread: (id: string | null) => app?.$set({ activeThreadId: id }),
			...props
		} as never
	}) as unknown as Mounted;
	return target;
};
const button = (label: string) =>
	Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent?.trim() === label) as HTMLButtonElement;
const verify = () => button('核实');
const picker = () => document.body.querySelector('[data-halo-selection-model]') as HTMLSelectElement;
const pick = (value: string) => {
	Object.defineProperty(picker(), 'value', { value, configurable: true, writable: true });
	picker().dispatchEvent(new Event('change'));
};

beforeEach(async () => {
	(globalThis as unknown as { localStorage: Record<string, string> }).localStorage.token = 'tok';
	Object.values(api).forEach((mock) => mock.mockReset());
	api.start.mockResolvedValue({ state: 'streaming' });
	api.follow.mockReturnValue(new Promise(() => {}));
	const { chatId, config, models, settings, user } = await import('$lib/stores');
	chatId.set('c1');
	settings.set({} as never);
	models.set([
		{ id: 'hermes-agent', name: 'Hermes' },
		{ id: 'gpt-chat', name: 'gpt-chat' },
		{ id: 'gemini-chat', name: 'gemini-chat' },
		{ id: 'gpt-image-2', name: 'gpt-image-2' }
	] as never);
	config.set({ features: { enable_halo_web_search: true } } as never);
	user.set({ id: 'u1', role: 'user', permissions: { features: { web_search: true } } } as never);
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

it('checks the selected sentence and shows the verdict in its thread', async () => {
	let finish: (value: unknown) => void = () => {};
	api.follow.mockReturnValue(new Promise((done) => (finish = done)));
	await mount();
	verify().click();
	await until(() => document.body.textContent?.includes('正在联网查证') && api.follow.mock.calls.length);
	const [token, body] = api.start.mock.calls[0];
	expect(token).toBe('tok');
	expect(body).toMatchObject({
		chat_id: 'c1',
		verify: { quote, context: `${quote}。`, question: '珠峰多高', model: '' }
	});
	expect(body.thread.turns.at(-1)).toMatchObject({ id: body.id, state: 'streaming' });
	finish(answered('**✅ 属实**　与官方公布一致', { model: 'gpt-chat' }));
	await until(() => threads[0]?.turns[1]?.role === 'assistant' && threads[0].turns[1].state === 'done');
	expect(threads[0].turns[1]).toMatchObject({ content: '**✅ 属实**　与官方公布一致', model: 'gpt-chat' });
	await until(() => !document.body.textContent?.includes('正在联网查证'));
	expect(document.body.querySelector('[data-halo-answered-by]')?.textContent?.trim()).toBe('gpt-chat');
	// the server stored it: the page only saved the thread it opened
	expect(saves).toEqual([undefined]);
});

it('says why a question did not go out, and asks it again', async () => {
	api.start.mockRejectedValueOnce({ detail: '上一条还在核实，等它完成再试' });
	await mount();
	verify().click();
	await until(() => document.body.textContent?.includes('上一条还在核实'));
	expect(threads[0].turns[1]).toMatchObject({ state: 'error', error: '上一条还在核实，等它完成再试' });
	expect(saves).toEqual([undefined, { immediate: true }]);
	button('重新回答').click();
	await until(() => api.follow.mock.calls.length === 1);
	expect(api.start.mock.calls[1][1].verify.quote).toBe(quote);
	expect(threads[0].turns).toHaveLength(2);
});

it('explains at once, through the model of the answer', async () => {
	await mount({ model: 'hermes-agent' });
	button('Explain').click();
	await until(() => api.follow.mock.calls.length === 1);
	expect(api.start.mock.calls[0][1].completion).toMatchObject({ model: 'hermes-agent', stream: true });
	expect(api.start.mock.calls[0][1].completion.messages.at(-1).content).toContain(quote);
});

const waiting = (): Thread => ({
	id: 't1',
	sourceMessageId: 'm1',
	sourceMessageHash: 'h',
	anchor: { start: 0, end: 5, exact: quote, prefix: '', suffix: '' },
	quote,
	pinned: false,
	draft: '',
	turns: [
		{ id: 'q1', role: 'user', displayContent: '继续', requestContent: '继续' },
		{ id: 'a1', role: 'assistant', content: '半句', state: 'streaming' }
	],
	createdAt: 1,
	updatedAt: 1,
	actionId: 'explain'
});

it('reads on after a reload, and only stops reading when it goes', async () => {
	let update: (content: string) => void = () => {};
	let finish: (value: unknown) => void = () => {};
	api.follow.mockImplementation((_t: string, _id: string, onUpdate: typeof update) => {
		update = onUpdate;
		return new Promise((done) => (finish = done));
	});
	await mount({ threads: [waiting()], pendingSelection: null });
	expect(api.follow.mock.calls.map((call) => call[1])).toEqual(['a1']);
	update('半句又一句');
	expect(threads[0].turns[1]).toMatchObject({ content: '半句又一句', state: 'streaming' });
	const signal = api.follow.mock.calls[0][3] as AbortSignal;
	app?.$destroy();
	app = null;
	expect(signal.aborted).toBe(true);
	expect(api.drop).not.toHaveBeenCalled();
	expect(threads[0].turns[1]).toMatchObject({ state: 'streaming' });

	await mount({ threads: [waiting()], pendingSelection: null });
	finish(answered('完整回答'));
	await until(() => threads[0].turns[1].role === 'assistant' && threads[0].turns[1].state === 'done');
	expect(threads[0].turns[1]).toMatchObject({ content: '完整回答' });
});

it('says so when the server no longer has the answer', async () => {
	api.follow.mockResolvedValue(null);
	await mount({ threads: [waiting()], pendingSelection: null, activeThreadId: 't1' });
	await until(() => document.body.textContent?.includes('回答中断了'));
	expect(threads[0].turns[1]).toMatchObject({ content: '半句', state: 'interrupted' });
	expect(saves).toEqual([{ immediate: true }]);
	button('重新回答').click();
	await until(() => api.start.mock.calls.length === 1);
	expect(api.start.mock.calls[0][1].completion.messages.at(-1).content).toBe('继续');
	expect(threads[0].turns.map((turn) => turn.role)).toEqual(['user', 'assistant']);
});

it('stops the answer of a deleted thread', async () => {
	await mount({ threads: [waiting()], pendingSelection: null, activeThreadId: 't1' });
	(document.body.querySelector('[aria-label="Delete"]') as HTMLButtonElement).click();
	expect(api.drop).toHaveBeenCalledWith('tok', 'a1');
	expect(threads).toEqual([]);
});

it('keeps a model for each button, used from the next question on', async () => {
	const { settings } = await import('$lib/stores');
	api.follow.mockResolvedValue(answered('好'));
	api.save.mockImplementation(async (_token: string, patch: object) => settings.update((now) => ({ ...now, ...patch })));
	await mount({ model: 'hermes-agent' });
	button('Explain').click();
	await until(() => button('重新回答'));
	const offered = () => Array.from(picker().querySelectorAll('option')).map((el) => el.textContent?.trim());
	expect(offered()).toEqual(['跟随这条回答（Hermes）', 'Hermes', 'gpt-chat', 'gemini-chat']);
	pick('gemini-chat');
	await until(() => document.body.textContent?.includes('已换，下次就用它'));
	expect(api.save).toHaveBeenCalledWith('tok', { selectionModels: { explain: 'gemini-chat' } });
	button('重新回答').click();
	await until(() => api.start.mock.calls.length === 2);
	expect(api.start.mock.calls[1][1].completion.model).toBe('gemini-chat');
});

it('checks with the model picked for it, and never offers an agent there', async () => {
	const { settings } = await import('$lib/stores');
	settings.set({ selectionModels: { verify: 'gemini-chat', explain: 'gone-model' } } as never);
	await mount();
	verify().click();
	await until(() => picker());
	expect(api.start.mock.calls[0][1].verify.model).toBe('gemini-chat');
	expect(Array.from(picker().querySelectorAll('option')).map((el) => el.textContent?.trim())).toEqual([
		'默认',
		'gpt-chat',
		'gemini-chat'
	]);
});

it('leaves the model as it was when it could not be saved', async () => {
	const { toast } = await import('svelte-sonner');
	api.follow.mockResolvedValue(answered('好'));
	api.save.mockRejectedValue({ detail: '保存失败' });
	await mount();
	button('Explain').click();
	await until(() => button('重新回答'));
	pick('gemini-chat');
	await until(() => vi.mocked(toast.error).mock.calls.length);
	expect(vi.mocked(toast.error).mock.calls[0][0]).toBe('模型没换成：保存失败');
	button('重新回答').click();
	await until(() => api.start.mock.calls.length === 2);
	expect(api.start.mock.calls[1][1].completion.model).toBe('gpt-chat');
});

it('is not offered without web search or its permission', async () => {
	const { config, user } = await import('$lib/stores');
	user.set({ id: 'u1', role: 'user', permissions: { features: { web_search: false } } } as never);
	await mount();
	expect(verify()).toBeUndefined();
	user.set({ id: 'u1', role: 'admin' } as never);
	await until(verify);
	config.set({ features: { enable_halo_web_search: false } } as never);
	await until(() => !verify());
});

it('opens as a sheet on the page itself on a phone, where the composer does not cover it', async () => {
	const { mobile } = await import('$lib/stores');
	mobile.set(true);
	api.follow.mockResolvedValue(answered('属实'));
	const target = await mount();
	verify().click();
	await until(() => document.body.querySelector('.selection-thread-sheet'));
	const sheet = document.body.querySelector('.selection-thread-sheet');
	expect(sheet?.parentNode === document.body).toBe(true);
	mobile.set(false);
	await until(() => !document.body.querySelector('.selection-thread-sheet'));
	expect(target.querySelector('.selection-thread-card')).toBeTruthy();
	app?.$destroy();
	app = null;
	expect(document.body.querySelector('.selection-thread-card')).toBeFalsy();
});
