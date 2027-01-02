/** 原地回答任务提问: what waits for an answer and can be given one right inside 星港, without leaving a
 * round under way. Read and sent as the 置顶小窗 does it (utils/task-asks.ts); the strip on top of the
 * port (TaskStrip.svelte) and its 真事卡 (errands.ts) both take it from here. Pure (no DOM). */
import { answerTaskInboxAsk, getTaskInbox, type TaskInboxItem } from '$lib/apis/hermes';
import { canReadAsk, readTaskAsk, taskAskKey, taskHref, type TaskAsk, type TaskQuestion } from '$lib/utils/task-asks';

export type ResolvedPortAsk =
	| TaskQuestion
	| (Extract<TaskAsk, { type: 'approval' }> & { send: (choice: string) => Promise<unknown> });

export interface PortAskItem {
	id: string;
	/** stable key of this round of the item */
	key: string;
	title: string;
	href: string;
	agent: string;
	timestamp: number;
	ask: ResolvedPortAsk;
}

const MAX_SCAN = 4;

export const portAskKey = taskAskKey;

async function readPortAsk(token: string, item: TaskInboxItem): Promise<ResolvedPortAsk | null> {
	const found = await readTaskAsk(item, token);
	if (found.type === 'question') return found;
	if (found.type !== 'approval') return null;
	return { ...found, send: (choice) => answerTaskInboxAsk(token, item.id, { choice, ref: found.ref }) };
}

/** Those of a list that can be answered here; one that cannot be read right now is left out. */
export async function portAsksOf(
	token: string,
	attention: readonly TaskInboxItem[],
	skipKeys: ReadonlySet<string> = new Set()
): Promise<PortAskItem[]> {
	const wanted = attention.filter((item) => canReadAsk(item) && !skipKeys.has(portAskKey(item))).slice(0, MAX_SCAN);
	const resolved = await Promise.all(
		wanted.map(async (item): Promise<PortAskItem | null> => {
			const ask = await readPortAsk(token, item).catch(() => null);
			return ask && { id: item.id, key: portAskKey(item), title: item.title || '待处理任务', href: taskHref(item), agent: item.agent || '', timestamp: item.timestamp || 0, ask };
		})
	);
	return resolved.filter((row): row is PortAskItem => row !== null);
}

/** What waits now; null when the inbox cannot be read, which does not say that nothing does. */
export async function lookForAsks(token: string, skipKeys: ReadonlySet<string> = new Set()): Promise<PortAskItem[] | null> {
	if (!token) return null;
	try {
		const inbox = await getTaskInbox(token, 7);
		return await portAsksOf(token, inbox?.attention ?? [], skipKeys);
	} catch {
		return null;
	}
}
export const fetchPortAsks = async (token: string, skipKeys: ReadonlySet<string> = new Set()) => (await lookForAsks(token, skipKeys)) ?? [];
