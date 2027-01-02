/** 原地回答任务提问: fetches answerable pending questions (background runner QUESTION: reports and
 * waiting Agent Team member prompts, plus queued inbox approvals as fallback) using the exact same
 * TaskInbox / Teams APIs as TaskWindow.svelte so the user can answer right inside 星港 without
 * closing an in-progress game. Pure (no DOM). */
import * as hermesApi from '$lib/apis/hermes';
import type { TaskInboxItem } from '$lib/apis/hermes';
import { parseMemberQuestions, parseRunQuestions, type RunQuestion } from '$lib/utils/run-questions';

function readExport<T>(getter: () => T): T | undefined {
	try {
		return getter();
	} catch {
		return undefined;
	}
}

export type ResolvedPortAsk =
	| {
			type: 'question';
			draft: string;
			runner: string;
			questions: RunQuestion[];
			member: boolean;
			send: (text: string) => Promise<unknown>;
	  }
	| {
			type: 'approval';
			command: string;
			description: string;
			cut: boolean;
			choices: Array<{ key: string; label: string }>;
			ref: string;
			send: (choice: string) => Promise<unknown>;
	  };

export interface PortAskItem {
	id: string;
	/** stable key across rounds of the same item */
	key: string;
	title: string;
	href: string;
	agent: string;
	timestamp: number;
	ask: ResolvedPortAsk;
}

const MAX_SCAN = 4;

export const portAskKey = (item: Pick<TaskInboxItem, 'id' | 'timestamp'>): string =>
	`${item.id}@${Math.round(item.timestamp || 0)}`;

const hrefOf = (item: TaskInboxItem): string =>
	item.href || (item.session_id ? `/c/${encodeURIComponent(item.session_id)}` : '');

const isAnswerable = (item: TaskInboxItem): boolean =>
	(/^team:(?!group:)/.test(item.id) && item.kind === 'team') ||
	/^(hermes|runner-stat|video):/.test(item.id);

async function resolveTeamAsk(token: string, item: TaskInboxItem): Promise<ResolvedPortAsk | null> {
	const teamId = item.id.slice('team:'.length);
	const teamsApi = await import('$lib/apis/teams');
	const getTeam = readExport(() => teamsApi.getTeam);
	const sendTeamMessage = readExport(() => teamsApi.sendTeamMessage);
	if (typeof getTeam !== 'function' || typeof sendTeamMessage !== 'function') {
		return null;
	}
	const { live } = await getTeam(token, teamId);
	for (const task of live?.tasks ?? []) {
		if (task.sub_status !== 'waiting_user' || task.quota) continue;
		const questions = parseMemberQuestions(
			String(task.current_run?.question || task.block_reason || '')
		);
		if (!questions.length) continue;
		return {
			type: 'question',
			draft: `team:${teamId}:${task.id}:${task.attempts ?? 0}`,
			runner: task.member,
			questions,
			member: true,
			send: (text) => sendTeamMessage(token, teamId, task.id, text)
		};
	}
	return null;
}

export async function readPortAsk(token: string, item: TaskInboxItem): Promise<ResolvedPortAsk | null> {
	if (!isAnswerable(item)) return null;
	if (/^team:(?!group:)/.test(item.id) && item.kind === 'team') {
		return resolveTeamAsk(token, item);
	}
	const getAsk = readExport(() => hermesApi.getTaskInboxAsk);
	const answerAsk = readExport(() => hermesApi.answerTaskInboxAsk);
	if (typeof getAsk !== 'function' || typeof answerAsk !== 'function') {
		return null;
	}
	const found = await getAsk(token, item.id);
	if (found.type === 'question') {
		const questions = parseRunQuestions(found.question);
		if (!questions.length) return null;
		return {
			type: 'question',
			draft: found.run_id,
			runner: found.runner,
			questions,
			member: false,
			send: (text) => answerAsk(token, item.id, { text })
		};
	}
	if (found.type === 'approval') {
		return {
			type: 'approval',
			command: found.command,
			description: found.description,
			cut: Boolean(found.cut),
			choices: found.choices,
			ref: found.ref,
			send: (choice) => answerAsk(token, item.id, { choice, ref: found.ref })
		};
	}
	return null;
}

/**
 * Fetch pending inbox items that can be answered directly inside 星港.
 * Fails silently to [] when the inbox API is unavailable or mocked without inbox helpers.
 */
export async function fetchPortAsks(
	token: string,
	skipKeys: ReadonlySet<string> = new Set()
): Promise<PortAskItem[]> {
	const getInbox = readExport(() => hermesApi.getTaskInbox);
	if (!token || typeof getInbox !== 'function') return [];
	let inbox;
	try {
		inbox = await getInbox(token, 7);
	} catch {
		return [];
	}
	const candidates = (inbox?.attention ?? [])
		.filter((item) => isAnswerable(item) && !skipKeys.has(portAskKey(item)))
		.slice(0, MAX_SCAN);
	if (!candidates.length) return [];

	const resolved = await Promise.all(
		candidates.map(async (item): Promise<PortAskItem | null> => {
			try {
				const ask = await readPortAsk(token, item);
				if (!ask) return null;
				return {
					id: item.id,
					key: portAskKey(item),
					title: item.title || '待处理任务',
					href: hrefOf(item),
					agent: item.agent || '',
					timestamp: item.timestamp || 0,
					ask
				};
			} catch {
				return null;
			}
		})
	);
	return resolved.filter((row): row is PortAskItem => row !== null);
}
