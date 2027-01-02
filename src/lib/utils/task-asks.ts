/** What a task under 「等我处理」 asks, and how to answer it without opening it: the 置顶小窗
 * (layout/TaskWindow.svelte) and the errands of 星港 (orbit/errands.ts) both settle it this way. */
import { answerTaskInboxAsk, getTaskInboxAsk, type TaskInboxAsk, type TaskInboxItem } from '$lib/apis/hermes';
import { getTeam, sendTeamMessage, type LiveTask } from '$lib/apis/teams';
import { parseMemberQuestions, parseRunQuestions, type RunQuestion } from '$lib/utils/run-questions';

export type TaskQuestion = {
	type: 'question';
	/** the key its half-written answer is kept under */
	draft: string;
	runner: string;
	questions: RunQuestion[];
	send: (text: string) => Promise<unknown>;
	member: boolean;
};
export type TaskAsk = Exclude<TaskInboxAsk, { type: 'question' }> | TaskQuestion;

const teamAsk = async (item: TaskInboxItem): Promise<TaskAsk> => {
	const teamId = item.id.slice('team:'.length);
	const { live } = await getTeam(localStorage.token, teamId);
	for (const task of (live?.tasks ?? []) as LiveTask[]) {
		if (task.sub_status !== 'waiting_user' || task.quota) continue;
		const questions = parseMemberQuestions(String(task.current_run?.question || task.block_reason || ''));
		if (!questions.length) continue;
		return {
			type: 'question',
			draft: `team:${teamId}:${task.id}:${task.attempts ?? 0}`,
			runner: task.member,
			questions,
			member: true,
			send: (text) => sendTeamMessage(localStorage.token, teamId, task.id, text)
		};
	}
	return { type: 'open' };
};

export const readTaskAsk = async (item: TaskInboxItem): Promise<TaskAsk> => {
	if (/^team:(?!group:)/.test(item.id) && item.kind === 'team') return teamAsk(item);
	if (!/^(hermes|runner-stat|video):/.test(item.id)) return { type: 'open' };
	const found = await getTaskInboxAsk(localStorage.token, item.id);
	if (found.type !== 'question') return found;
	const questions = parseRunQuestions(found.question);
	if (!questions.length) return { type: 'open' };
	return {
		type: 'question',
		draft: found.run_id,
		runner: found.runner,
		questions,
		member: false,
		send: (text) => answerTaskInboxAsk(localStorage.token, item.id, { text })
	};
};

/** Where its page is; '' when it has none. */
export const taskHref = (item: TaskInboxItem) =>
	item.href || (item.session_id ? `/c/${encodeURIComponent(item.session_id)}` : '');
