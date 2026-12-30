import type { TaskInboxItem, TaskInboxResponse } from '$lib/apis/hermes';

/** One piece of work across its rounds: a run paused for its quota goes on as `<id>-a1`. */
export const taskKey = (item: Pick<TaskInboxItem, 'id' | 'run_id' | 'chat_id'>): string =>
	item.run_id ? `run:${item.run_id.replace(/(?:-a\d+)+$/, '')}` : `id:${item.id}`;

export type TaskWindowRows = {
	attention: TaskInboxItem[];
	running: TaskInboxItem[];
	/** Finished since the window opened, newest first. */
	ended: TaskInboxItem[];
	/** Keys that just finished or just began to wait for the user: these light up. */
	fresh: string[];
};

/**
 * The window's rows from the inbox as read now and what it showed before (null: just opened).
 * A task that was running and is in no list any more has ended too: a chat open on the page is
 * never 「unread」, so the server has nothing to list it as.
 */
export const taskWindowRows = (
	inbox: TaskInboxResponse,
	before: TaskWindowRows | null,
	openedAt: number,
	dismissed: ReadonlySet<string> = new Set()
): TaskWindowRows => {
	const listed = new Set(
		[...inbox.attention, ...inbox.running, ...(inbox.hidden ?? [])].map(taskKey)
	);
	const chats = new Set(
		[...inbox.attention, ...inbox.running].map((item) => item.chat_id).filter(Boolean)
	);
	const since = openedAt / 1000;
	const ended = new Map<string, TaskInboxItem>();
	const known = new Map((before?.ended ?? []).map((item) => [taskKey(item), item]));
	for (const item of inbox.ended) {
		const key = taskKey(item);
		if (item.kind === 'session' || listed.has(key)) continue;
		if (item.timestamp >= since || known.has(key) || before?.running.some((row) => taskKey(row) === key))
			ended.set(key, item);
	}
	const over = new Set(inbox.ended.map(taskKey));
	const endedChats = new Set([...ended.values()].map((item) => item.chat_id).filter(Boolean));
	for (const item of before?.running ?? []) {
		const key = taskKey(item);
		if (listed.has(key) || over.has(key)) continue;
		// the same work under another row now, or a source that could not be read this time
		if (item.chat_id && (chats.has(item.chat_id) || endedChats.has(item.chat_id))) continue;
		if (item.id.startsWith('runner-stat:') && inbox.source_status?.runner === 'unavailable') continue;
		ended.set(key, {
			...item,
			bucket: 'ended',
			status: 'done',
			status_label: '已结束',
			summary: '',
			activity: '',
			timestamp: Date.now() / 1000
		});
	}
	for (const [key, item] of known) if (!ended.has(key) && !listed.has(key)) ended.set(key, item);
	for (const key of dismissed) ended.delete(key);

	const rows = [...ended.entries()].sort(([, a], [, b]) => b.timestamp - a.timestamp).slice(0, 8);
	const waited = new Set((before?.attention ?? []).map(taskKey));
	return {
		attention: inbox.attention,
		running: inbox.running,
		ended: rows.map(([, item]) => item),
		fresh: before
			? [
					...rows.map(([key]) => key).filter((key) => !known.has(key)),
					...inbox.attention.map(taskKey).filter((key) => !waited.has(key))
				]
			: []
	};
};
