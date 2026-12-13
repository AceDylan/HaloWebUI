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
	state: 'running' | 'done' | 'failed' | 'detached';
	output?: string;
};

export type LiveFeedItem =
	| { kind: 'line'; id: number; role: 'user' | 'assistant'; text: string }
	| { kind: 'job'; id: string; job: HermesJob };

export type LiveTurn = { user: string; assistant: string };

export type LiveTranscript = {
	lines: LiveLine[];
	feed: LiveFeedItem[];
	current: LiveTurn;
	// 已完成、还没写进对话的 Hermes 结果
	pendingJobs: HermesJob[];
	nextId: number;
	// 上一轮已结束：下一段转写另起一行，哪怕还是同一个人在说。
	sealed: boolean;
};

export const emptyTranscript = (): LiveTranscript => ({
	lines: [],
	feed: [],
	current: { user: '', assistant: '' },
	pendingJobs: [],
	nextId: 1,
	sealed: false
});

/** 追加一段转写：同一轮里同一个人连续说的接在同一行，换人或换轮另起一行。 */
export function addTranscript(state: LiveTranscript, role: 'user' | 'assistant', text: string): LiveTranscript {
	if (!text) return state;
	const lines = [...state.lines];
	const feed = [...state.feed];
	const lastLine = lines.at(-1);
	const lastFeed = feed.at(-1);
	const joinLine = !!lastLine && lastLine.role === role && !state.sealed;
	const joinFeed = lastFeed?.kind === 'line' && lastFeed.role === role && !state.sealed;
	const lineId = joinLine ? lastLine.id : state.nextId;
	if (joinLine) {
		lines[lines.length - 1] = { ...lastLine, text: lastLine.text + text };
	} else {
		lines.push({ id: lineId, role, text });
	}
	if (joinFeed) {
		feed[feed.length - 1] = { ...lastFeed, text: lastFeed.text + text };
	} else {
		const feedId = joinLine ? state.nextId : lineId;
		feed.push({ kind: 'line', id: feedId, role, text });
	}
	const consumedNextId = !joinLine || !joinFeed;
	return {
		...state,
		lines,
		feed,
		nextId: consumedNextId ? state.nextId + 1 : state.nextId,
		sealed: false,
		current: { ...state.current, [role]: state.current[role] + text }
	};
}

export function addFinishedJob(state: LiveTranscript, job: HermesJob): LiveTranscript {
	if (state.pendingJobs.some((item) => item.id === job.id)) return state;
	return { ...state, pendingJobs: [...state.pendingJobs, job] };
}

/** 按时间顺序记录/更新 Hermes 任务卡片；完成后自动排队随下一轮写进对话。 */
export function upsertJob(state: LiveTranscript, job: HermesJob): LiveTranscript {
	const feed = [...state.feed];
	const existing = feed.findIndex((item) => item.kind === 'job' && item.id === job.id);
	if (existing >= 0) {
		feed[existing] = { kind: 'job', id: job.id, job };
	} else {
		feed.push({ kind: 'job', id: job.id, job });
	}
	let next: LiveTranscript = { ...state, feed };
	if (job.state === 'done' || job.state === 'failed') {
		next = addFinishedJob(next, job);
	}
	return next;
}

/** 通话结束时把仍在进行中的任务转为「后台继续」，不再停在转圈态。 */
export function detachRunningJobs(state: LiveTranscript): LiveTranscript {
	let changed = false;
	const feed = state.feed.map((item) => {
		if (item.kind === 'job' && item.job.state === 'running') {
			changed = true;
			return { ...item, job: { ...item.job, state: 'detached' as const } };
		}
		return item;
	});
	return changed ? { ...state, feed } : state;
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
