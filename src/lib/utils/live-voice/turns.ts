// 实时语音的转写整理：把服务器推来的零碎转写拼成「一轮」，一轮结束时交给对话保存。
// Hermes 的结果先挂着，跟着下一轮（通常就是模型转述结果的那一轮）一起写进对话。

export type LiveLine = {
	id: number;
	role: 'user' | 'assistant';
	text: string;
};

export type HermesJob = {
	id: string;
	task: string;
	state: 'running' | 'done' | 'failed';
	output?: string;
};

export type LiveTurn = { user: string; assistant: string };

export type LiveTranscript = {
	lines: LiveLine[];
	current: LiveTurn;
	// 已完成、还没写进对话的 Hermes 结果
	pendingJobs: HermesJob[];
	nextId: number;
	// 上一轮已结束：下一段转写另起一行，哪怕还是同一个人在说。
	sealed: boolean;
};

export const emptyTranscript = (): LiveTranscript => ({
	lines: [],
	current: { user: '', assistant: '' },
	pendingJobs: [],
	nextId: 1,
	sealed: false
});

/** 追加一段转写：同一轮里同一个人连续说的接在同一行，换人或换轮另起一行。 */
export function addTranscript(state: LiveTranscript, role: 'user' | 'assistant', text: string): LiveTranscript {
	if (!text) return state;
	const lines = [...state.lines];
	const last = lines.at(-1);
	const join = !!last && last.role === role && !state.sealed;
	if (join) {
		lines[lines.length - 1] = { ...last, text: last.text + text };
	} else {
		lines.push({ id: state.nextId, role, text });
	}
	return {
		...state,
		lines,
		nextId: join ? state.nextId : state.nextId + 1,
		sealed: false,
		current: { ...state.current, [role]: state.current[role] + text }
	};
}

export function addFinishedJob(state: LiveTranscript, job: HermesJob): LiveTranscript {
	return { ...state, pendingJobs: [...state.pendingJobs, job] };
}

export function jobMarkdown(job: HermesJob): string {
	const head = job.state === 'done' ? '**交给 Hermes：**' : '**交给 Hermes（未完成）：**';
	const body = (job.output ?? '').trim() || (job.state === 'done' ? '（没有返回文字）' : '（没有结果）');
	return `${head}${job.task}\n\n${body}`;
}

/**
 * 结束一轮：返回要写进对话的内容（没有就是 null）和清空后的状态。
 * 模型说的话在前，Hermes 的完整结果附在后面，语音里只转述了重点。
 */
export function finishTurn(state: LiveTranscript): { turn: LiveTurn | null; state: LiveTranscript } {
	const user = state.current.user.trim();
	const parts = [state.current.assistant.trim(), ...state.pendingJobs.map(jobMarkdown)].filter(Boolean);
	const assistant = parts.join('\n\n---\n\n');
	const next = { ...state, current: { user: '', assistant: '' }, pendingJobs: [], sealed: true };
	if (!user && !assistant) return { turn: null, state: next };
	return { turn: { user, assistant }, state: next };
}
