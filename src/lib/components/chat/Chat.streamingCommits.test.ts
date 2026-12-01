import { readFileSync } from 'node:fs';
import { parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// A streaming reply arrives one socket event per token. The message object is updated per event,
// but telling Svelte (which re-renders the visible conversation) is collected once per animation
// frame — or 100 ms, since frames stop while the page is hidden. The end of a reply, an error,
// a stop and a chat switch commit at once.
let sourceOf: (name: string) => string;
beforeAll(async () => {
	const filename = 'src/lib/components/chat/Chat.svelte';
	const { code } = await preprocess(readFileSync(filename, 'utf8'), vitePreprocess(), { filename });
	const declarations = parse(code).instance!.content.body.flatMap((node: any) => node.declarations ?? []);
	sourceOf = (name) => {
		const node = declarations.find((node: any) => node.id.name === name);
		if (!node) throw new Error(`Missing Chat declaration: ${name}`);
		return code.slice(node.init.start, node.init.end);
	};
});

const fixture = ({ frames = true } = {}) => {
	const frameCallbacks = new Map<number, () => void>();
	const timeouts = new Map<number, () => void>();
	let next = 0;
	const context: Record<string, any> = {
		history: { messages: { answer: { id: 'answer', content: '' } } },
		notifyHistoryUpdated: vi.fn(),
		shouldAutoScrollOnStreaming: () => true,
		scrollToBottom: vi.fn(),
		pendingHistoryCommits: new Map(),
		historyCommitFrame: 0,
		historyCommitTimer: null,
		requestAnimationFrame: frames
			? (cb: () => void) => (frameCallbacks.set(++next, cb), next)
			: undefined,
		cancelAnimationFrame: (id: number) => frameCallbacks.delete(id),
		setTimeout: (cb: () => void) => (timeouts.set(++next, cb), next),
		clearTimeout: (id: number) => timeouts.delete(id)
	};
	const build = (name: string) =>
		new Function('context', `with (context) { return ${sourceOf(name)}; }`)(context);
	context.flushHistoryCommits = build('flushHistoryCommits');
	context.scheduleHistoryCommit = build('scheduleHistoryCommit');
	context.commitHistoryMessage = build('commitHistoryMessage');
	const runFrame = () => {
		const callbacks = [...frameCallbacks.values()];
		frameCallbacks.clear();
		callbacks.forEach((cb) => cb());
	};
	const runTimeouts = () => {
		const callbacks = [...timeouts.values()];
		timeouts.clear();
		callbacks.forEach((cb) => cb());
	};
	return { context, runFrame, runTimeouts };
};

describe('Chat streaming commits', () => {
	it('collects a frame of tokens into one update, with the text already on the message', () => {
		const { context, runFrame, runTimeouts } = fixture();
		const message = context.history.messages.answer;
		for (const token of ['你', '好', '，', '世界']) {
			message.content += token;
			context.commitHistoryMessage(message, { streaming: true });
		}
		expect(context.notifyHistoryUpdated).not.toHaveBeenCalled();
		expect(context.history.messages.answer.content).toBe('你好，世界');
		runFrame();
		expect(context.notifyHistoryUpdated).toHaveBeenCalledTimes(1);
		expect(context.scrollToBottom).toHaveBeenCalledTimes(1);
		runTimeouts(); // the back-up timer was cleared with the frame
		expect(context.notifyHistoryUpdated).toHaveBeenCalledTimes(1);
	});

	it('still shows the reply while the page is hidden (no frames): the timer commits', () => {
		const { context, runTimeouts } = fixture({ frames: false });
		const message = context.history.messages.answer;
		message.content = '后台也在写';
		context.commitHistoryMessage(message, { streaming: true });
		expect(context.notifyHistoryUpdated).not.toHaveBeenCalled();
		runTimeouts();
		expect(context.notifyHistoryUpdated).toHaveBeenCalledTimes(1);
	});

	it('commits the end of a reply at once, with the tokens still waiting', () => {
		const { context, runFrame } = fixture();
		const message = context.history.messages.answer;
		message.content = '最后一段';
		context.commitHistoryMessage(message, { streaming: true });
		message.done = true;
		context.commitHistoryMessage(message);
		expect(context.notifyHistoryUpdated).toHaveBeenCalled();
		expect(context.pendingHistoryCommits.size).toBe(0);
		const calls = context.notifyHistoryUpdated.mock.calls.length;
		runFrame();
		expect(context.notifyHistoryUpdated.mock.calls.length).toBe(calls);
	});

	it('flushes on demand (stop, chat switch) and ignores a message no longer in this chat', () => {
		const { context } = fixture();
		const message = context.history.messages.answer;
		context.commitHistoryMessage(message, { streaming: true });
		context.flushHistoryCommits();
		expect(context.notifyHistoryUpdated).toHaveBeenCalledTimes(1);

		context.commitHistoryMessage(message, { streaming: true });
		context.history = { messages: {} }; // switched to another chat
		context.flushHistoryCommits();
		expect(context.notifyHistoryUpdated).toHaveBeenCalledTimes(1);
		expect(context.history.messages).toEqual({});
	});

	it('flushes when the chat stops, switches, starts anew or goes away', () => {
		for (const name of ['stopResponse', 'loadChat', 'initNewChat']) {
			expect(sourceOf(name).slice(0, 200), name).toContain('flushHistoryCommits();');
		}
	});
});
