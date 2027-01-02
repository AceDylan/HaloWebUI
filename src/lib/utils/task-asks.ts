/** What a task under 「等我处理」 asks, and how to answer it without opening it: the 置顶小窗
 * (layout/TaskWindow.svelte), the strip on top of 星港 (orbit/port-asks.ts) and its 真事卡
 * (orbit/errands.ts) all settle it this way. */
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

/** What can be said to a command away from its own page. One that is too long to be sent whole is not
 * read to its end here, so it cannot be allowed here either: only 拒绝 is left. */
export const askChoices = (ask: Extract<TaskInboxAsk, { type: 'approval' }>) =>
	ask.cut ? ask.choices.filter((choice) => choice.key === 'deny') : ask.choices;
export const ASK_CUT = '命令太长，这里放不全。要允许，请去原页面看完再点；这里只能拒绝。';

/** One round of one thing that waits: asked again later, it is another. */
export const taskAskKey = (item: Pick<TaskInboxItem, 'id' | 'timestamp'>) => `${item.id}@${Math.round(item.timestamp || 0)}`;

const ofTeam = (item: TaskInboxItem) => item.kind === 'team' && /^team:(?!group:)/.test(item.id);
/** Whether it can be read at all without opening it. */
export const canReadAsk = (item: TaskInboxItem) => ofTeam(item) || /^(hermes|runner-stat|video):/.test(item.id);

const teamAsk = async (item: TaskInboxItem, token: string): Promise<TaskAsk> => {
	const teamId = item.id.slice('team:'.length);
	const { live } = await getTeam(token, teamId);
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
			send: (text) => sendTeamMessage(token, teamId, task.id, text)
		};
	}
	return { type: 'open' };
};

export const readTaskAsk = async (item: TaskInboxItem, token: string = localStorage.token): Promise<TaskAsk> => {
	if (!canReadAsk(item)) return { type: 'open' };
	if (ofTeam(item)) return teamAsk(item, token);
	const found = await getTaskInboxAsk(token, item.id);
	if (found.type !== 'question') return found;
	const questions = parseRunQuestions(found.question);
	if (!questions.length) return { type: 'open' };
	return {
		type: 'question',
		draft: found.run_id,
		runner: found.runner,
		questions,
		member: false,
		send: (text) => answerTaskInboxAsk(token, item.id, { text })
	};
};

/** Where its page is; '' when it has none. */
export const taskHref = (item: TaskInboxItem) =>
	item.href || (item.session_id ? `/c/${encodeURIComponent(item.session_id)}` : '');
