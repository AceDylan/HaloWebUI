import { describe, expect, it } from 'vitest';
import { downsampleToInt16, floatToInt16, int16BytesToFloat32, level } from './pcm';
import {
	addFinishedJob,
	addTranscript,
	detachRunningJobs,
	emptyTranscript,
	finishTurn,
	jobMarkdown,
	upsertJob
} from './turns';
import { liveSocketUrl } from './session';

describe('live voice pcm', () => {
	it('downsamples 48k to 16k by averaging each window', () => {
		const input = Float32Array.from([0.3, 0.3, 0.3, -0.6, -0.6, -0.6, 1, 1, 1]);
		expect(Array.from(downsampleToInt16(input, 48000))).toEqual([
			Math.round(0.3 * 0x7fff),
			Math.round(-0.6 * 0x8000),
			0x7fff
		]);
	});

	it('resamples 44.1k without phase drift and upsamples 8k cleanly', () => {
		const oneSec44k = new Float32Array(44100).fill(0.25);
		const out44k = downsampleToInt16(oneSec44k, 44100, 16000);
		expect(out44k).toHaveLength(16000);
		expect(out44k[0]).toBe(Math.round(0.25 * 0x7fff));
		expect(out44k[15999]).toBe(Math.round(0.25 * 0x7fff));

		const up8k = downsampleToInt16(Float32Array.from([0, 1, 0]), 8000, 16000);
		expect(up8k).toHaveLength(6);
		expect(up8k[3]).toBe(Math.round(0.5 * 0x7fff));
	});

	it('clips and keeps matching rates as is', () => {
		expect(Array.from(floatToInt16(Float32Array.from([2, -2, 0])))).toEqual([0x7fff, -0x8000, 0]);
		expect(downsampleToInt16(Float32Array.from([0.5, 0.5]), 16000)).toHaveLength(2);
	});

	it('reads little-endian PCM16 and drops a dangling byte', () => {
		const bytes = new Uint8Array([0x00, 0x40, 0x00, 0xc0, 0x7f]).buffer;
		expect(Array.from(int16BytesToFloat32(bytes))).toEqual([0.5, -0.5]);
	});

	it('reports a bounded level', () => {
		expect(level(new Float32Array(0))).toBe(0);
		expect(level(Float32Array.from([1, -1]))).toBe(1);
		expect(level(Int16Array.from([0, 0]))).toBe(0);
	});
});

describe('live voice turns', () => {
	it('joins chunks per speaker and commits a turn with Hermes results', () => {
		let state = emptyTranscript();
		state = addTranscript(state, 'user', '帮我看下');
		state = addTranscript(state, 'user', '磁盘');
		state = addTranscript(state, 'assistant', '好的');
		state = addTranscript(state, 'assistant', '，交给 Hermes');
		expect(state.lines.map((line) => [line.role, line.text])).toEqual([
			['user', '帮我看下磁盘'],
			['assistant', '好的，交给 Hermes']
		]);
		let done = finishTurn(state);
		expect(done.turn).toEqual({ user: '帮我看下磁盘', assistant: '好的，交给 Hermes' });
		state = addFinishedJob(done.state, { id: 'c1', task: '查磁盘', state: 'done', output: '剩 40G' });
		state = addTranscript(state, 'assistant', '还剩 40G');
		done = finishTurn(state);
		expect(done.turn).toEqual({
			user: '',
			assistant: '还剩 40G\n\n---\n\n**交给 Hermes：**查磁盘\n\n剩 40G'
		});
		expect(done.state.pendingJobs).toEqual([]);
		expect(done.state.lines).toHaveLength(3);
		expect(finishTurn(done.state).turn).toBeNull();
	});

	it('describes unfinished Hermes jobs', () => {
		expect(jobMarkdown({ id: 'x', task: 't', state: 'failed' })).toBe('**交给 Hermes（未完成）：**t\n\n（没有结果）');
	});

	it('keeps Hermes jobs in chronological feed order and detaches running jobs on end', () => {
		let state = emptyTranscript();
		state = addTranscript(state, 'user', '先查磁盘');
		state = upsertJob(state, { id: 'j1', task: '查磁盘', state: 'running' });
		state = addTranscript(state, 'user', '顺便聊点别的');
		state = upsertJob(state, { id: 'j1', task: '查磁盘', state: 'done', output: '剩 40G' });
		state = upsertJob(state, { id: 'j2', task: '查内存', state: 'running' });
		expect(state.feed.map((item) => item.kind)).toEqual(['line', 'job', 'line', 'job']);
		expect(state.pendingJobs.map((job) => job.id)).toEqual(['j1']);

		const detached = detachRunningJobs(state);
		const j2 = detached.feed.find((item) => item.kind === 'job' && item.id === 'j2');
		expect(j2 && j2.kind === 'job' ? j2.job.state : null).toBe('detached');
	});
});

describe('live voice socket url', () => {
	it('follows the page scheme or an absolute base', () => {
		expect(liveSocketUrl({ protocol: 'https:', host: 'a.example:3001' })).toBe(
			'wss://a.example:3001/api/v1/live/ws'
		);
		expect(liveSocketUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe(
			'ws://localhost:5173/api/v1/live/ws'
		);
		expect(liveSocketUrl({ protocol: 'http:', host: 'x' }, 'http://127.0.0.1:8080')).toBe(
			'ws://127.0.0.1:8080/api/v1/live/ws'
		);
	});
});
