import { describe, expect, it } from 'vitest';

import type { VideoTask } from '$lib/apis/video-studio';
import { videoChip, videoLive, videoPaused, videoStateLabel, videoSteps, videoTone } from './video-task';

const task = (over: Partial<VideoTask> = {}): VideoTask => ({
	id: 'v1',
	chatId: 'chat-v1',
	messageId: 'm1',
	title: '雪夜城市',
	maker: 'Hermes',
	state: 'running',
	now: '在写 film.py',
	prep: null,
	steps: 3,
	startedAt: 100,
	endedAt: null,
	videos: [],
	runner: null,
	error: '',
	endedIn: null,
	...over
});
const states = (t: VideoTask) => videoSteps(t).map((s) => `${s.key}:${s.state}`);

describe('videoSteps', () => {
	it('Hermes makes it: the enhancement first when the brief waited for one', () => {
		expect(states(task())).toEqual(['make:active', 'video:pending']);
		expect(states(task({ prep: 'running' }))).toEqual(['prep:active', 'make:pending', 'video:pending']);
		expect(states(task({ prep: 'done' }))).toEqual(['prep:done', 'make:active', 'video:pending']);
		expect(videoSteps(task())[0].label).toBe('Hermes 制作');
	});

	it('a runner makes it in the background: handed over, then at work', () => {
		const bg = task({ maker: 'codex', state: 'background', runner: { runId: 'r', agent: 'codex', step: 12 } });
		expect(states(bg)).toEqual(['hand:done', 'make:active', 'video:pending']);
		expect(videoSteps(bg).map((s) => s.label)).toEqual(['交给 codex', 'codex 制作', '成片入库']);
		// Hermes still handing it over
		expect(states(task({ maker: 'codex' }))).toEqual(['hand:active', 'make:pending', 'video:pending']);
	});

	it('done: every step, the last one says where the video is', () => {
		expect(states(task({ state: 'done' }))).toEqual(['make:done', 'video:done']);
		const pc = videoSteps(task({ state: 'done', pcVideos: ['D:\\HermesWork\\视频\\a.mp4'] }));
		expect(pc.at(-1)).toMatchObject({ label: '成片在家里电脑', state: 'done' });
	});

	it('failed or stopped: marked where it ended, nothing after it ran', () => {
		expect(states(task({ maker: 'codex', state: 'stopped', endedIn: 'runner' }))).toEqual([
			'hand:done',
			'make:stopped',
			'video:pending'
		]);
		expect(states(task({ state: 'failed', endedIn: 'prep', prep: null }))).toEqual(['prep:failed', 'make:pending', 'video:pending']);
		// answered without a video: it has not reached the video
		expect(states(task({ state: 'replied' }))).toEqual(['make:done', 'video:pending']);
	});
});

describe('videoTone / videoLive', () => {
	it('reads the task as a whole from its state', () => {
		expect([videoLive(task()), videoLive(task({ state: 'background' })), videoLive(task({ state: 'done' }))]).toEqual([
			true,
			true,
			false
		]);
		expect(
			(['running', 'done', 'replied', 'failed', 'stopped'] as const).map((state) => videoTone(task({ state })))
		).toEqual(['moving', 'done', 'waiting', 'attention', 'paused']);
	});
});

describe('画面小样 steps and labels', () => {
	it('a runner shows its samples, waits for you, then makes the whole video', () => {
		const at = (over: Partial<VideoTask>) =>
			states(task({ maker: 'codex', samplePhase: 'sample', ...over }));
		expect(at({ state: 'running' })).toEqual([
			'hand:active',
			'sample:pending',
			'look:pending',
			'make:pending',
			'video:pending'
		]);
		expect(at({ state: 'background' })).toEqual(['hand:done', 'sample:active', 'look:pending', 'make:pending', 'video:pending']);
		expect(at({ state: 'replied', waiting: 'sample' })).toEqual([
			'hand:done',
			'sample:done',
			'look:active',
			'make:pending',
			'video:pending'
		]);
		expect(at({ state: 'background', samplePhase: 'batch', round: 1 })).toEqual([
			'hand:done',
			'sample:done',
			'look:done',
			'make:active',
			'video:pending'
		]);
		// changes asked for: the samples again
		expect(at({ state: 'background', round: 1 })[1]).toBe('sample:active');
		expect(at({ state: 'done', samplePhase: 'batch' }).every((s) => s.endsWith(':done'))).toBe(true);
		expect(at({ state: 'stopped', samplePhase: 'batch', endedIn: 'runner' })[3]).toBe('make:stopped');
	});

	it('Hermes making it itself has no hand-over step; the label says what the reply waits for', () => {
		expect(videoSteps(task({ samplePhase: 'sample' })).map((s) => s.label)).toEqual([
			'Hermes 出小样',
			'看小样',
			'Hermes 制作',
			'成片入库'
		]);
		expect(videoStateLabel(task({ state: 'replied', waiting: 'sample' }))).toBe('等你看小样');
		expect(videoStateLabel(task({ state: 'replied', waiting: 'question' }))).toBe('等你回复');
		expect(videoStateLabel(task({ state: 'replied' }))).toBe('已回复');
		// a task without samples keeps its old steps
		expect(states(task({ state: 'replied' }))).toEqual(['make:done', 'video:pending']);
	});
});

describe('waiting for the quota (pause)', () => {
	const paused = (over: Partial<VideoTask> = {}) =>
		task({
			maker: 'codex',
			state: 'background',
			runner: { runId: 'r', agent: 'codex' },
			pause: { resumeAt: '22:41' },
			...over
		});

	it('halts at the making step: not at work, not failed, still followed', () => {
		expect(states(paused())).toEqual(['hand:done', 'make:pending', 'video:pending']);
		expect(videoSteps(paused())[1].note).toBe('等额度重置');
		expect(videoStateLabel(paused())).toBe('等额度重置');
		expect(videoTone(paused())).toBe('paused');
		expect(videoChip(paused())).toBe('quota_wait');
		expect(videoLive(paused())).toBe(true);
		expect(videoPaused(paused({ pause: { resumeAt: '' } }))).toBe(true);
		// with samples, after the go-ahead: at 制作 too
		expect(states(paused({ samplePhase: 'batch', round: 1 }))[3]).toBe('make:pending');
		expect(states(paused({ samplePhase: 'sample' }))[1]).toBe('sample:pending');
	});

	it('an older backend (no pause) reads as before', () => {
		const bg = task({ maker: 'codex', state: 'background', runner: { runId: 'r', agent: 'codex' } });
		expect(videoPaused(bg)).toBe(false);
		expect(videoChip(bg)).toBe('running');
		expect(videoStateLabel(bg)).toBe('后台制作');
		expect(videoTone(bg)).toBe('moving');
		expect(states(bg)).toEqual(['hand:done', 'make:active', 'video:pending']);
		expect(videoSteps(bg).every((s) => !s.note)).toBe(true);
		// a pause left on a task that ended does not count
		expect(videoPaused(task({ state: 'failed', pause: { resumeAt: '22:41' } }))).toBe(false);
	});

	it('a runner that failed is marked where it failed', () => {
		expect(states(task({ maker: 'codex', state: 'failed', endedIn: 'runner' }))).toEqual([
			'hand:done',
			'make:failed',
			'video:pending'
		]);
	});
});
