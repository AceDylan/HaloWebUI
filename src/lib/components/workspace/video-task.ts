// 视频工作台 task (backend utils/video_tasks.py) in the starcore vocabulary: its steps, how it reads
// as a whole, its labels. Only the task's own fields (state / prep / endedIn / maker / runner /
// pcVideos) decide anything; the workbench list and the chat reply show the same card.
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
		task.state === 'failed' ? 'failed' : task.state === 'stopped' ? 'stopped' : task.state === 'replied' ? 'pending' : 'active';
	return list.map((step, i) => ({ ...step, state: i < at ? 'done' : i > at ? 'pending' : here }));
};

export const videoTone = (task: Pick<VideoTask, 'state'>): RunTone =>
	videoLive(task)
		? 'moving'
		: task.state === 'done'
			? 'done'
			: task.state === 'replied'
				? 'waiting'
				: task.state === 'failed'
					? 'attention'
					: 'paused';
