// 视频工作台 task (backend utils/video_tasks.py) in the starcore vocabulary: its steps, how it reads
// as a whole, its labels. Only the task's own fields (state / prep / endedIn / maker / runner /
// pcVideos / pause) decide anything; the workbench list and the chat reply show the same card.
import type { VideoTask } from '$lib/apis/video-studio';
import type { RunStep, RunTone } from '$lib/components/starcore/run-model';

export const VIDEO_STATE_LABEL: Record<VideoTask['state'], string> = {
	running: '制作中',
	background: '后台制作',
	done: '已完成',
	replied: '已回复',
	failed: '失败',
	stopped: '已停止'
};

/** The status chip each state wears (teams/StatusChip). */
export const VIDEO_CHIP: Record<VideoTask['state'], string> = {
	running: 'running',
	background: 'running',
	done: 'done',
	replied: 'waiting_user',
	failed: 'failed',
	stopped: 'stopped'
};

/** A runner out of quota: still background (polled, can be stopped), going on by itself once
 * the quota resets. */
export const videoPaused = (task: Pick<VideoTask, 'state' | 'pause'>): boolean =>
	task.state === 'background' && !!task.pause;

/** The status chip the task wears: waiting for the quota reads as 额度等待, not at work. */
export const videoChip = (task: Pick<VideoTask, 'state' | 'pause'>): string =>
	videoPaused(task) ? 'quota_wait' : VIDEO_CHIP[task.state];

/** The state as the card names it: a reply that waits for the user says what for. */
export const videoStateLabel = (task: Pick<VideoTask, 'state' | 'waiting' | 'pause'>): string =>
	videoPaused(task)
		? '等额度重置'
		: task.state === 'replied' && task.waiting === 'sample'
		? '等你看小样'
		: task.state === 'replied' && task.waiting === 'question'
			? '等你回复'
			: VIDEO_STATE_LABEL[task.state];

export const videoLive = (task: Pick<VideoTask, 'state'>) => task.state === 'running' || task.state === 'background';

/** Made by a runner (codex, reclaude …) rather than by Hermes itself. */
const viaRunner = (task: Pick<VideoTask, 'maker'>) => task.maker !== 'Hermes';

/** The step the task is at, or ended at. */
const stageKey = (task: VideoTask): string => {
	const stage =
		task.state === 'running'
			? task.prep === 'running'
				? 'prep'
				: 'make'
			: task.state === 'background'
				? 'runner'
				: task.state === 'done' || task.state === 'replied'
					? 'video'
					: (task.endedIn ?? 'make');
	if (stage === 'make') return viaRunner(task) ? 'hand' : 'make';
	return stage === 'runner' ? 'make' : stage;
};

/**
 * 增强需求 (when the brief waited for it) → 交给 X → X 制作 (or Hermes 制作) → 成片入库 / 成片在家里电脑.
 * The steps before the one it is at are done; that one is at work, or failed / stopped where it
 * ended; a reply without a video has not reached the video.
 */
export const videoSteps = (task: VideoTask): RunStep[] => {
	if (task.samplePhase || task.waiting === 'sample') return sampleSteps(task);
	const runner = viaRunner(task);
	const list: Omit<RunStep, 'state'>[] = [
		...(task.prep || task.endedIn === 'prep' ? [{ key: 'prep', label: '增强需求' }] : []),
		...(runner
			? [
					{ key: 'hand', label: `交给 ${task.maker}` },
					{ key: 'make', label: `${task.maker} 制作` }
				]
			: [{ key: 'make', label: 'Hermes 制作' }]),
		{ key: 'video', label: task.pcVideos?.length ? '成片在家里电脑' : '成片入库' }
	];
	if (task.state === 'done') return list.map((step) => ({ ...step, state: 'done' }));
	const at = Math.max(0, list.findIndex((step) => step.key === stageKey(task)));
	const here: RunStep['state'] =
		task.state === 'failed'
			? 'failed'
			: task.state === 'stopped'
				? 'stopped'
				: task.state === 'replied' || videoPaused(task)
					? 'pending'
					: 'active';
	return pauseNote(task, list.map((step, i) => ({ ...step, state: i < at ? 'done' : i > at ? 'pending' : here })), at);
};

/** Waiting for the quota: the step it halted at says so (not at work, not failed). */
const pauseNote = (task: VideoTask, steps: RunStep[], at: number): RunStep[] =>
	videoPaused(task) ? steps.map((step, i) => (i === at ? { ...step, note: '等额度重置' } : step)) : steps;

export const videoTone = (task: Pick<VideoTask, 'state' | 'pause'>): RunTone =>
	videoPaused(task)
		? 'paused'
		: videoLive(task)
		? 'moving'
		: task.state === 'done'
			? 'done'
			: task.state === 'replied'
				? 'waiting'
				: task.state === 'failed'
					? 'attention'
					: 'paused';

/**
 * A task that shows its 画面小样 first: 增强需求 → 交给 X → X 出小样 → 看小样 (you) → X 制作 → 成片.
 * Before the go-ahead it is at 出小样 (or 看小样 while the samples wait for you); after it, at 制作.
 */
const sampleSteps = (task: VideoTask): RunStep[] => {
	const runner = viaRunner(task);
	const list: Omit<RunStep, 'state'>[] = [
		...(task.prep || task.endedIn === 'prep' ? [{ key: 'prep', label: '增强需求' }] : []),
		...(runner ? [{ key: 'hand', label: `交给 ${task.maker}` }] : []),
		{ key: 'sample', label: `${task.maker} 出小样` },
		{ key: 'look', label: '看小样' },
		{ key: 'make', label: `${task.maker} 制作` },
		{ key: 'video', label: task.pcVideos?.length ? '成片在家里电脑' : '成片入库' }
	];
	if (task.state === 'done') return list.map((step) => ({ ...step, state: 'done' }));
	const batch = task.samplePhase === 'batch' && task.waiting !== 'sample';
	const making = batch ? 'make' : 'sample';
	let stage: string;
	let here: RunStep['state'] = 'active';
	if (task.state === 'running' && task.prep === 'running') stage = 'prep';
	else if (task.state === 'running' && runner && !batch && !task.round) stage = 'hand';
	else if (task.state === 'running' || task.state === 'background') {
		stage = making;
		if (videoPaused(task)) here = 'pending';
	} else if (task.state === 'replied') {
		stage = task.waiting === 'sample' ? 'look' : task.waiting === 'question' ? making : 'video';
		if (!task.waiting) here = 'pending';
	} else {
		stage = task.endedIn === 'prep' ? 'prep' : making;
		here = task.state === 'failed' ? 'failed' : 'stopped';
	}
	const at = Math.max(0, list.findIndex((step) => step.key === stage));
	return pauseNote(task, list.map((step, i) => ({ ...step, state: i < at ? 'done' : i > at ? 'pending' : here })), at);
};
