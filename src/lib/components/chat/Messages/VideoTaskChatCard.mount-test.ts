import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/c/chat-v');
const api = vi.hoisted(() => ({
	getVideoTask: vi.fn(),
	stopVideoTask: vi.fn(),
	replyVideoTask: vi.fn(),
	videoPoster: () => '',
	videoTaskLive: (task: { state?: string } | null) => task?.state === 'running' || task?.state === 'background'
}));
vi.mock('$lib/apis/video-studio', () => api);
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const task = {
	id: 'chat-v',
	chatId: 'chat-v',
	messageId: 'round-2',
	cardMessageId: 'reply-2',
	title: '番茄工作法',
	maker: 'officlaude',
	state: 'replied',
	waiting: 'question',
	question: '第二句是什么？',
	now: '在等你回复：第二句是什么？',
	prep: null,
	steps: 0,
	startedAt: 100,
	endedAt: 200,
	videos: [],
	runner: null,
	error: '',
	endedIn: null
};
let app: { $destroy(): void; $set(props: Record<string, unknown>): void } | undefined;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const mount = async (messageId: string, refreshKey = '') => {
	const Card = (await import('./VideoTaskChatCard.svelte')).default;
	app = new Card({ target: document.body, props: { chatId: 'chat-v', messageId, refreshKey } });
	await vi.waitFor(() => expect(document.querySelector('[data-video-task="chat-v"]')).toBeTruthy());
	await tick();
};
afterEach(() => {
	api.getVideoTask.mockReset();
	app?.$destroy();
	app = undefined;
	document.body.innerHTML = '';
});

it('takes answers only on the card of the round the task is at; older cards just show it', async () => {
	api.getVideoTask.mockResolvedValue(task);
	await mount('reply-1');
	expect(document.body.textContent).toContain('等你回复');
	expect(document.querySelector('[data-video-task-reply]')).toBeFalsy();
	app?.$destroy();
	document.body.innerHTML = '';
	await mount('reply-2');
	expect(document.querySelector('[data-video-task-reply="question"]')).toBeTruthy();
	expect(document.querySelector('[data-video-task-question]')?.textContent).toContain('第二句是什么');
});

it('the chat moving on (answered in the chat or on Telegram) reads a waiting card again once, then no polling', async () => {
	api.getVideoTask.mockResolvedValue(task);
	await mount('reply-2', 'reply-2:1');
	await sleep(1200);
	expect(api.getVideoTask).toHaveBeenCalledTimes(1);
	// the user's message, then the reply streaming and done: read once, about a second later
	api.getVideoTask.mockResolvedValue({ ...task, state: 'running', waiting: null, question: '', now: '在做' });
	app!.$set({ refreshKey: 'user-3:0' });
	app!.$set({ refreshKey: 'reply-3:0' });
	await sleep(300);
	expect(api.getVideoTask).toHaveBeenCalledTimes(1);
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(2), { timeout: 3000 });
	await vi.waitFor(() => expect(document.querySelector('[data-video-task-reply]')).toBeFalsy());

	// gone before the second: nothing read
	api.getVideoTask.mockResolvedValue(task);
	app?.$destroy();
	app = undefined;
	document.body.innerHTML = '';
	await mount('reply-2', 'a');
	const calls = api.getVideoTask.mock.calls.length;
	app!.$set({ refreshKey: 'b' });
	app?.$destroy();
	app = undefined;
	await sleep(1300);
	expect(api.getVideoTask).toHaveBeenCalledTimes(calls);
});

it('back in the foreground, a card waiting for an answer is read again', async () => {
	api.getVideoTask.mockResolvedValue(task);
	await mount('reply-2');
	expect(api.getVideoTask).toHaveBeenCalledTimes(1);
	Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
	document.dispatchEvent(new Event('visibilitychange'));
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(2));
	// a finished one is not
	api.getVideoTask.mockResolvedValue({ ...task, state: 'done', waiting: null });
	app!.$set({ refreshKey: 'x' });
	app!.$set({ refreshKey: 'y' });
	await vi.waitFor(() => expect(api.getVideoTask).toHaveBeenCalledTimes(3), { timeout: 3000 });
	document.dispatchEvent(new Event('visibilitychange'));
	await sleep(50);
	expect(api.getVideoTask).toHaveBeenCalledTimes(3);
});
