import { describe, expect, it } from 'vitest';

import type { VideoTask } from '$lib/apis/video-studio';
import { videoLive, videoSteps, videoTone } from './video-task';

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
