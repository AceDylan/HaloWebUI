import { readFileSync } from 'node:fs';
import { parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createChatStop } from './chat-stop';

// Real Chat.stopResponse + its data/acknowledgement callbacks. Transport, DOM
// animation, persistence and socket timing are replaced, not the stop policy.
type Reply = {
	id: string;
	parentId?: string;
	childrenIds?: string[];
	role: string;
	content?: string;
	done?: boolean;
	stopped?: boolean;
	stoppedByUser?: boolean;
};
type Decl = { id: { name?: string }; init: { start: number; end: number } };
let make: (
	name: string,
	context: object
) => ReturnType<FunctionConstructor> | ReturnType<typeof createChatStop>;
beforeAll(async () => {
	const filename = 'src/lib/components/chat/Chat.svelte';
	const { code } = await preprocess(readFileSync(filename, 'utf8'), vitePreprocess(), { filename });
	const declarations = parse(code).instance!.content.body.flatMap(
		(n) => (n as { declarations?: Decl[] }).declarations ?? []
	);
	make = (name, context) => {
		const d = declarations.find((n) => n.id.name === name)!;
		return new Function(
			'context',
			`with (context) { return (${code.slice(d.init.start, d.init.end)}); }`
		)(context);
	};
});
function fixture(ids = ['a']) {
	const ctx = {
		createChatStop,
		$chatId: 'chat',
		$user: { id: 'me' },
		activeChatLoadToken: 1,
		localStorage: { token: 'test' },
		$temporaryChatEnabled: false,
		autoScroll: false,
		flushHistoryCommits: vi.fn(),
		clearPendingGeminiImages: vi.fn(),
		releaseResponseAnimationController: vi.fn(),
		ownedResponseMessageIds: new Set(ids),
		submittingReplyIds: new Set<string>(),
		liveChatSync: { request: vi.fn() },
		stopNotice: null,
		history: {
			currentId: ids[0],
			messages: { u: { id: 'u', role: 'user', childrenIds: ids } } as Record<string, Reply>
		},
		saveChatHandler: vi.fn(),
		stopTask: vi
			.fn<[string, string, AbortSignal], Promise<unknown>>()
			.mockResolvedValue({ status: true }),
		taskIds: [] as string[],
		isResponseStopped: (m?: Reply) => m?.stopped === true
	};
	const h = Object.assign(ctx, {
		getHistoryMessage: (id: string) => ctx.history.messages[id],
		commitHistoryMessage: (m: Reply) => {
			ctx.history.messages[m.id] = m;
		},
		currentStopReplies: () => [] as string[],
		acknowledgeResponseStop: async () => {},
		responseStops: {} as ReturnType<typeof createChatStop>,
		stopResponse: async () => false,
		register: (msg: string, task: string) => {
			ctx.taskIds.push(task);
			h.responseStops.register(msg, task);
		}
	});
	for (const id of ids)
		ctx.history.messages[id] = {
			id,
			parentId: 'u',
			role: 'assistant',
			content: 'partial',
			done: false
		};
	for (const name of [
		'currentStopReplies',
		'acknowledgeResponseStop',
		'responseStops',
		'stopResponse'
	]) {
		Object.assign(h, { [name]: make(name, h) });
	}
	return h;
}
describe('chat stop confirmation', () => {
	it('keeps the partial reply live until an explicit successful receipt', async () => {
		const c = fixture();
		c.register('a', 'task');
		let reply!: (data: unknown) => void;
		c.stopTask.mockImplementation(
			() =>
				new Promise((r) => {
					reply = r;
				})
		);
		const done = c.stopResponse();
		await Promise.resolve();
		expect(c.stopNotice).toBe('sending');
		expect(c.history.messages.a.done).toBe(false);
		expect(c.saveChatHandler).not.toHaveBeenCalled();
		reply({ status: true });
		expect(await done).toBe(true);
		expect(c.history.messages.a).toMatchObject({
			content: 'partial',
			done: true,
			stoppedByUser: true
		});
		expect(c.stopNotice).toBeNull();
		expect(c.taskIds).toEqual([]);
	});
	it.each(['false', 'timeout', 'malformed'])(
		'keeps the ID and retries only the unconfirmed sibling on %s',
		async (failure) => {
			const c = fixture(['a', 'b']);
			c.register('a', 'good');
			c.register('b', 'uncertain');
			c.stopTask.mockImplementation(async (_: string, id: string) => {
				if (id === 'good') return { status: true };
				if (failure === 'timeout') throw new Error('timeout');
				return failure === 'false' ? { status: false } : {};
			});
			expect(await c.stopResponse()).toBe(false);
			expect(c.history.messages.a.stopped).toBe(true);
			expect(c.history.messages.b.done).toBe(false);
			expect(c.stopNotice).toBe('unconfirmed');
			expect(c.taskIds).toEqual(['uncertain']);
			c.taskIds = []; // an intervening context poll lost the full task list
			c.stopTask.mockResolvedValue({ status: true });
			expect(await c.stopResponse()).toBe(true);
			expect(c.stopTask.mock.calls.map((a) => a[1])).toEqual(['good', 'uncertain', 'uncertain']);
		}
	);
	it('stops a late registration for the requested message, never a sibling created later', async () => {
		const c = fixture();
		expect(await c.stopResponse()).toBe(false);
		c.history.messages.b = { id: 'b', role: 'assistant', done: false };
		c.register('b', 'unrelated');
		c.register('a', 'late');
		await vi.waitFor(() => expect(c.history.messages.a.stoppedByUser).toBe(true));
		expect(c.stopTask.mock.calls.map((a) => a[1])).toEqual(['late']);
		expect(c.history.messages.b.done).toBe(false);
	});
	it('does not relabel a natural finish racing a stop; duplicate clicks join the in-flight stop', async () => {
		const c = fixture();
		c.register('a', 'id');
		let resolve!: (v: unknown) => void;
		c.stopTask.mockImplementation(
			() =>
				new Promise((r) => {
					resolve = r;
				})
		);
		const p = c.stopResponse();
		const q = c.stopResponse();
		await Promise.resolve();
		Object.assign(c.history.messages.a, { done: true, content: 'natural final' });
		c.responseStops.reconcile();
		resolve({ status: false });
		expect(await p).toBe(true);
		expect(await q).toBe(true);
		expect(c.stopTask).toHaveBeenCalledTimes(1);
		expect(c.history.messages.a.stopped).toBeUndefined();
	});
	it('reopened chat without a task-to-message map waits for authoritative per-message outcomes', async () => {
		const c = fixture(['a', 'b']);
		c.taskIds = ['remote'];
		expect(await c.stopResponse()).toBe(false);
		expect(c.stopNotice).toBe('unconfirmed');
		expect(c.history.messages.a.done).toBe(false);
		expect(c.history.messages.b.done).toBe(false);
		Object.assign(c.history.messages.a, { done: true, stopped: true });
		Object.assign(c.history.messages.b, { done: true });
		c.responseStops.reconcile();
		expect(c.stopNotice).toBeNull();
		expect(c.history.messages.b.stopped).toBeUndefined();
	});
	it('uses the positive receipt when request registration supplies its missing message mapping later', async () => {
		const c = fixture();
		c.taskIds = ['id'];
		expect(await c.stopResponse()).toBe(false);
		c.register('a', 'id');
		await vi.waitFor(() => expect(c.history.messages.a.stoppedByUser).toBe(true));
		expect(c.stopTask).toHaveBeenCalledTimes(1);
		expect(c.stopNotice).toBeNull();
	});
	it('closes what the server no longer runs, once the chat is read again', async () => {
		// A picture stopped from a reopened chat: its task ended, and nobody wrote the reply's end.
		const c = fixture();
		c.taskIds = ['picture'];
		expect(await c.stopResponse()).toBe(false);
		await c.responseStops.settle(['picture']); // still listed: an older read
		expect(c.history.messages.a.done).toBe(false);
		await c.responseStops.settle([]);
		expect(c.history.messages.a).toMatchObject({ done: true, stoppedByUser: true });
		expect(c.stopNotice).toBeNull();
	});
	it('a reply with no task at all is closed only after it had time to be listed', async () => {
		vi.useFakeTimers();
		try {
			const c = fixture();
			c.submittingReplyIds.add('a');
			expect(await c.stopResponse()).toBe(false);
			vi.advanceTimersByTime(3500); // reads the chat again by itself
			expect(c.liveChatSync.request).toHaveBeenCalledTimes(2);
			await c.responseStops.settle([]); // our own request is still on its way to a task
			expect(c.history.messages.a.done).toBe(false);
			c.submittingReplyIds.clear();
			await c.responseStops.settle([]);
			expect(c.history.messages.a.stopped).toBe(true);
			const fresh = fixture();
			await fresh.stopResponse();
			await fresh.responseStops.settle([]);
			expect(fresh.history.messages.a.done).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
	it('never patches the newly opened chat from an old cancellation receipt', async () => {
		const c = fixture();
		c.register('a', 'id');
		let resolve!: (v: unknown) => void;
		c.stopTask.mockImplementation(
			() =>
				new Promise((r) => {
					resolve = r;
				})
		);
		const p = c.stopResponse();
		await Promise.resolve();
		c.activeChatLoadToken++;
		c.$chatId = 'next';
		c.responseStops.reconcile();
		resolve({ status: true });
		expect(await p).toBe(false);
		expect(c.saveChatHandler).not.toHaveBeenCalled();
		expect(c.stopNotice).toBeNull();
	});
});
