import type { SvelteComponent } from 'svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/c/chat-1');

const api = vi.hoisted(() => ({
	runnerSideChatThread: vi.fn(),
	getHermesRouting: vi.fn(),
	saveHermesAuxTask: vi.fn()
}));
vi.mock('$lib/apis/hermes', () => api);
vi.mock(
	'$lib/components/teams/ReportMarkdown.svelte',
	async () => import('$lib/test-support/ContentStub.svelte')
);

const sleep = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const RUN = { run_id: '20261225-172401-aaaa1111', agent: 'codex', chat_id: 'chat-1' };
const thread = (exchanges: object[] = [], running = true) => ({
	runner: 'codex',
	run_id: RUN.run_id,
	running,
	exchanges
});

const routing = (model: string, fallback: string[]) => ({
	models: ['gemini-chat', 'gpt-chat', 'auto-chat', 'openai-codex:gpt-6.2-sol'].map((id) => ({ id })),
	routing: { auxiliary: { runner_side_chat: { model, fallback } } }
});
const picker = () => container.querySelector('[data-halo-side-model]') as HTMLSelectElement | null;
// domino has no working select.value: mark the option the way a browser would.
const pick = async (id: string) => {
	for (const option of Array.from(picker()!.querySelectorAll('option'))) {
		(option as HTMLOptionElement).selected = option.getAttribute('value') === id;
	}
	picker()!.dispatchEvent(new Event('change'));
	await sleep();
};

let app: SvelteComponent | null = null;
let container: HTMLElement;
const panel = () => container.querySelector('[data-halo-side-chat]') as HTMLElement | null;
const field = () => container.querySelector('textarea') as HTMLTextAreaElement;
const submit = async (text: string) => {
	field().value = text;
	field().dispatchEvent(new Event('input'));
	await sleep();
	container.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
	await sleep();
};

const mount = async (width: number, role = 'admin') => {
	const stores = await import('$lib/stores');
	stores.user.set({ role } as never);
	stores.chatId.set('chat-1');
	stores.runnerSideChat.set(null);
	container = document.createElement('div');
	container.id = 'chat-container';
	container.getBoundingClientRect = () => ({ width }) as DOMRect;
	document.body.appendChild(container);
	const { default: SideChat } = await import('./RunnerSideChat.svelte');
	app = new SideChat({ target: container });
	await sleep();
	expect(panel()).toBeFalsy();
	stores.runnerSideChat.set(RUN);
	await sleep();
	return stores;
};

beforeEach(() => {
	(globalThis as unknown as { localStorage: Record<string, string> }).localStorage.token = 'tok';
	api.runnerSideChatThread.mockReset().mockResolvedValue(thread());
	api.getHermesRouting.mockReset().mockResolvedValue(routing('gemini-chat', ['auto-chat']));
	api.saveHermesAuxTask.mockReset();
});
afterEach(() => {
	app?.$destroy();
	app = null;
	document.body.innerHTML = '';
});

describe('RunnerSideChat', () => {
	it('uses a dock on desktop, an overlay drawer on foldables, and a bottom sheet on phones', async () => {
		await mount(1200);
		expect(panel()!.getAttribute('data-halo-side-chat')).toBe('dock');
		expect(panel()!.getAttribute('style')).toContain('408px');
		expect(container.querySelector('[data-halo-side-chat-backdrop]')).toBeFalsy();
		app!.$destroy();
		document.body.innerHTML = '';

		const foldStores = await mount(771);
		expect(panel()!.getAttribute('data-halo-side-chat')).toBe('drawer');
		expect(container.querySelector('[data-halo-side-chat-backdrop]')).toBeTruthy();
		(container.querySelector('[data-halo-side-chat-backdrop]') as HTMLElement).click();
		await sleep();
		expect(get(foldStores.runnerSideChat)).toBeNull();
		expect(panel()).toBeFalsy();
		app!.$destroy();
		document.body.innerHTML = '';

		await mount(390);
		expect(panel()!.getAttribute('data-halo-side-chat')).toBe('sheet');
		expect(container.querySelector('[data-halo-side-chat-backdrop]')).toBeTruthy();
	});

	it('asks, goes on asking, and keeps the conversation when closed', async () => {
		const stores = await mount(1200);
		expect(api.runnerSideChatThread).toHaveBeenCalledWith('tok', RUN);
		let answer: (value: unknown) => void = () => {};
		api.runnerSideChatThread.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		await submit('迁移是什么意思？');
		expect(api.runnerSideChatThread).toHaveBeenLastCalledWith('tok', RUN, '迁移是什么意思？');
		expect(panel()!.textContent).toContain('正在看任务的进度');
		expect((container.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(
			true
		);
		const first = { id: 'a', at: 1, question: '迁移是什么意思？', answer: '换个地方存。' };
		answer(thread([first]));
		await sleep();
		expect(panel()!.textContent).toContain('换个地方存。');
		expect(panel()!.textContent).not.toContain('正在看任务的进度');

		api.runnerSideChatThread.mockResolvedValue(
			thread([first, { id: 'b', at: 2, question: '会丢数据吗？', answer: '不会。' }], false)
		);
		await submit('会丢数据吗？');
		expect(container.querySelectorAll('article')).toHaveLength(2);
		expect(panel()!.textContent).toContain('这一轮已结束');

		(container.querySelector('[aria-label="关闭旁聊"]') as HTMLElement).click();
		await sleep();
		expect(get(stores.runnerSideChat)).toBeNull();
		expect(panel()).toBeFalsy();
		stores.runnerSideChat.set(RUN);
		await sleep();
		expect(container.querySelectorAll('article')).toHaveLength(2);
	});

	it('puts a refused question back, and does not follow to another chat', async () => {
		const stores = await mount(1200);
		api.runnerSideChatThread.mockRejectedValueOnce('上一个问题还在回答，等它答完再问。');
		await submit('在吗？');
		expect(container.querySelector('[role="alert"]')?.textContent).toContain('还在回答');
		expect(field().value).toBe('在吗？');
		stores.chatId.set('chat-2');
		await sleep();
		expect(panel()).toBeFalsy();
	});

	it('waits for the answer to a question whose request broke off', async () => {
		vi.useFakeTimers();
		try {
			const pending = { id: 'a', at: 1, question: '还在吗？' };
			api.runnerSideChatThread.mockResolvedValue(thread([pending]));
			const opened = mount(1200);
			await vi.advanceTimersByTimeAsync(50);
			await opened;
			expect(panel()!.textContent).toContain('正在看任务的进度');
			api.runnerSideChatThread.mockResolvedValue(thread([{ ...pending, answer: '在。' }]));
			await vi.advanceTimersByTimeAsync(3100);
			expect(panel()!.textContent).toContain('在。');
			const calls = api.runnerSideChatThread.mock.calls.length;
			await vi.advanceTimersByTimeAsync(10000);
			expect(api.runnerSideChatThread.mock.calls.length).toBe(calls);
		} finally {
			vi.useRealTimers();
		}
	});

	it('does not duplicate the pending question when reopened while still answering', async () => {
		const stores = await mount(1200);
		let finishAsk: (value: unknown) => void = () => {};
		api.runnerSideChatThread.mockReturnValueOnce(
			new Promise((resolve) => (finishAsk = resolve))
		);
		await submit('还要多久？');
		expect(container.querySelectorAll('article')).toHaveLength(1);

		// Close and reopen while the POST is still in flight; GET returns the server's pending row.
		stores.runnerSideChat.set(null);
		await sleep();
		api.runnerSideChatThread.mockResolvedValueOnce(
			thread([{ id: 'p1', at: 1, question: '还要多久？' }])
		);
		stores.runnerSideChat.set(RUN);
		await sleep();
		expect(container.querySelectorAll('article')).toHaveLength(1);

		finishAsk(thread([{ id: 'p1', at: 1, question: '还要多久？', answer: '快好了。' }]));
		await sleep();
		expect(container.querySelectorAll('article')).toHaveLength(1);
		expect(panel()!.textContent).toContain('快好了。');
	});

	it('changes the model that answers, before the next question goes out', async () => {
		await mount(390);
		expect(picker()).toBeTruthy();
		expect(picker()!.textContent).toContain('Codex · gpt-6.2-sol');
		let saved: (value: unknown) => void = () => {};
		api.saveHermesAuxTask.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
		await pick('auto-chat');
		// Only this task; the old first choice becomes the fallback.
		expect(api.saveHermesAuxTask).toHaveBeenCalledWith('tok', 'runner_side_chat', {
			model: 'auto-chat',
			fallback: ['gemini-chat']
		});
		const asked = api.runnerSideChatThread.mock.calls.length;
		await submit('现在呢？');
		expect(api.runnerSideChatThread.mock.calls.length).toBe(asked);
		expect(field().value).toBe('现在呢？');
		saved(routing('auto-chat', ['gemini-chat']));
		await sleep();
		expect(panel()!.textContent).toContain('已换，下个问题就用它');
		await submit('现在呢？');
		expect(api.runnerSideChatThread).toHaveBeenLastCalledWith('tok', RUN, '现在呢？');
	});

	it('says when the model could not be changed and keeps the old one', async () => {
		await mount(1200);
		api.saveHermesAuxTask.mockRejectedValueOnce(new Error('连不上 Hermes'));
		await pick('gpt-chat');
		expect(container.querySelector('[role="alert"]')?.textContent).toContain('模型没换成：连不上 Hermes');
		api.saveHermesAuxTask.mockResolvedValueOnce(routing('gpt-chat', ['auto-chat']));
		await pick('gpt-chat');
		expect(api.saveHermesAuxTask).toHaveBeenCalledTimes(2);
	});

	it('has no picker for others, or when Hermes does not list its models', async () => {
		await mount(1200, 'user');
		expect(api.getHermesRouting).not.toHaveBeenCalled();
		expect(picker()).toBeFalsy();
		app!.$destroy();
		document.body.innerHTML = '';
		api.getHermesRouting.mockRejectedValueOnce(new Error('501'));
		await mount(1200);
		expect(picker()).toBeFalsy();
		await submit('在吗？');
		expect(api.runnerSideChatThread).toHaveBeenLastCalledWith('tok', RUN, '在吗？');
	});
});
