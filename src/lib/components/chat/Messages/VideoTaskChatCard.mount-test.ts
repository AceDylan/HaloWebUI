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
let app: { $destroy(): void } | undefined;
const mount = async (messageId: string) => {
	const Card = (await import('./VideoTaskChatCard.svelte')).default;
	app = new Card({ target: document.body, props: { chatId: 'chat-v', messageId } });
	await vi.waitFor(() => expect(document.querySelector('[data-video-task="chat-v"]')).toBeTruthy());
	await tick();
};
afterEach(() => {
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
