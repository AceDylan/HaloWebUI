// What 停止 does to the replies of the open chat: which ones it covers, and how a reply is
// closed once the server confirmed. When a stop counts as confirmed is chat-stop.ts.
import { createChatStop, type StopNotice } from './chat-stop';

export type StoppableReply = {
	id: string;
	parentId?: string | null;
	childrenIds?: string[];
	role?: string;
	done?: boolean;
	stopped?: boolean;
	stoppedByUser?: boolean;
	discussion?: { enabled?: boolean; [key: string]: unknown };
	[key: string]: unknown;
};
type History = { currentId?: string | null; messages?: Record<string, StoppableReply> };

export const isResponseStopped = (
	message: { stopped?: unknown; stoppedByUser?: unknown } | null | undefined
) => message?.stopped === true || message?.stoppedByUser === true;

/** The replies on screen that are still being written: the current one and its siblings. */
export const runningReplies = (history: History): string[] => {
	const get = (id: string | null | undefined) => (id ? history.messages?.[id] : null);
	const current = get(history.currentId);
	const parent = current?.role === 'assistant' ? get(current.parentId) : current;
	const ids = new Set<string>(parent?.childrenIds ?? []);
	if (current?.role === 'assistant') ids.add(current.id);
	return [...ids].filter((id) => {
		const reply = get(id);
		return reply?.role === 'assistant' && reply.done !== true && !isResponseStopped(reply);
	});
};

/** The page as a stop needs it. Everything is read when it is used, never kept. */
export type ReplyStopPage = {
	/** Changes with navigation and account, not when a new chat gets its ID. */
	scope: () => string;
	history: () => History;
	taskIds: () => string[] | null;
	setTaskIds: (ids: string[]) => void;
	cancel: (taskId: string) => Promise<unknown>;
	/** A request of this page has not come back with its task yet. */
	submitting: () => boolean;
	refresh: () => void;
	notice: (value: StopNotice) => void;
	/** Shows what is still waiting to be typed out. */
	settleText: (messageId: string) => Promise<unknown> | void;
	dropPendingImages: (messageId: string) => void;
	commit: (message: StoppableReply) => void;
	/** The reply is closed: this page no longer writes it, and the chat is saved. */
	closed: (messageId: string) => Promise<unknown> | void;
};

export const createReplyStop = (page: ReplyStopPage) => {
	const get = (id: string) => page.history().messages?.[id];
	return createChatStop({
		scope: page.scope,
		activeReplies: () => runningReplies(page.history()),
		isFinished: (id) => get(id)?.done === true,
		activeTasks: () => page.taskIds() ?? [],
		cancel: page.cancel,
		acknowledge: async (id, stillCurrent) => {
			await page.settleText(id);
			const message = get(id);
			if (!stillCurrent() || !message || message.done === true) return;
			page.dropPendingImages(id);
			const completedAt = Date.now() / 1000;
			if (message.discussion?.enabled) {
				message.discussion = {
					...message.discussion,
					status: 'stopped',
					updatedAt: Math.floor(completedAt)
				};
			}
			page.commit({ ...message, done: true, stopped: true, stoppedByUser: true, completedAt });
			await page.closed(id);
		},
		forgetTask: (id) => {
			const ids = page.taskIds();
			if (ids?.includes(id)) page.setTaskIds(ids.filter((task) => task !== id));
		},
		submitting: page.submitting,
		refresh: page.refresh,
		notice: page.notice
	});
};
