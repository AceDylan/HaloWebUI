import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';

const toastMock = vi.hoisted(() => ({
	info: vi.fn(),
	error: vi.fn(),
	success: vi.fn(),
	warning: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast: toastMock }));

import { chatId, config, settings } from '$lib/stores';
import { speechState, stopSpeech, toggleSpeech } from './speech-player';

class FakeAudio {
	static instances: FakeAudio[] = [];
	private _src = '';
	muted = false;
	playbackRate = 1;
	currentTime = 0;
	onended: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onloadedmetadata: (() => void) | null = null;
	srcHistory: string[] = [];
	ratesAfterSrc: number[] = [];
	paused = false;

	constructor() {
		FakeAudio.instances.push(this);
	}

	get src() {
		return this._src;
	}

	set src(value: string) {
		this._src = value;
		// Simulate real browser resetting playbackRate on src change.
		this.playbackRate = 1;
		this.srcHistory.push(value);
	}

	play = vi.fn(async () => {
		this.paused = false;
		if (!this._src.startsWith('data:')) {
			this.ratesAfterSrc.push(this.playbackRate);
		}
	});

	pause = vi.fn(() => {
		this.paused = true;
	});

	finish() {
		this.onended?.();
	}
}

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (err: unknown) => void;
};

const deferred = <T>(): Deferred<T> => {
	let resolve!: (value: T) => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
};

const flushMicrotasks = async () => {
	for (let i = 0; i < 6; i++) {
		await Promise.resolve();
	}
	await new Promise((resolve) => setTimeout(resolve, 10));
};

const makeAudioResponse = (label: string) =>
	new Response(new Blob([label], { type: 'audio/mpeg' }), {
		status: 200,
		headers: { 'Content-Type': 'audio/mpeg' }
	});

let fetchMock: ReturnType<typeof vi.fn>;
let createdUrls: string[];
let revokedUrls: string[];

beforeEach(() => {
	FakeAudio.instances = [];
	createdUrls = [];
	revokedUrls = [];
	toastMock.info.mockReset();
	toastMock.error.mockReset();

	fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);
	class ScopedAudio extends FakeAudio {}
	vi.stubGlobal('Audio', ScopedAudio);
	vi.stubGlobal('localStorage', { token: 'test-token' });

	let counter = 0;
	vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
		const url = `blob:speech-${++counter}`;
		createdUrls.push(url);
		return url;
	});
	vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
		revokedUrls.push(url);
	});

	chatId.set('chat-1');
	config.set({
		audio: {
			use_hermes_config: true,
			tts: { engine: 'hermes', voice: '', split_on: 'punctuation' },
			stt: { engine: 'hermes' }
		}
	} as never);
	settings.set({
		audio: {
			tts: {
				playbackRate: 1.5,
				voice: 'Google 普通话（中国大陆）',
				defaultVoice: ''
			}
		}
	} as never);
	stopSpeech();
});

afterEach(() => {
	stopSpeech();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('speech-player', () => {
	it('sends only { input } without voice/model in Hermes mode and keeps playbackRate across src changes', async () => {
		const sentence = '这是一句用于验证分段朗读与语速保持的完整中文测试句。';
		const longText = Array.from({ length: 16 }, () => sentence).join('');
		const resolvers: Array<Deferred<Response>> = [];
		fetchMock.mockImplementation(() => {
			const d = deferred<Response>();
			resolvers.push(d);
			return d.promise;
		});

		const run = toggleSpeech({ id: 'msg-1', content: longText });
		await flushMicrotasks();

		// Only chunk 0 is fetched initially; single shared Audio instance unlocked synchronously.
		expect(FakeAudio.instances).toHaveLength(1);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1].body));
		expect(Object.keys(firstBody)).toEqual(['input']);
		expect(firstBody).not.toHaveProperty('voice');
		expect(firstBody).not.toHaveProperty('model');
		expect(get(speechState)).toEqual({ id: 'msg-1', status: 'loading' });

		// Resolve chunk 0 -> begins playing chunk 0 and prefetches at most chunk 1 (not chunk 2!).
		resolvers[0].resolve(makeAudioResponse('chunk-0'));
		await flushMicrotasks();
		expect(get(speechState)).toEqual({ id: 'msg-1', status: 'playing' });
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(FakeAudio.instances[0].playbackRate).toBe(1.5);

		// Resolve chunk 1 while chunk 0 is still playing -> still does NOT fetch chunk 2 yet!
		resolvers[1].resolve(makeAudioResponse('chunk-1'));
		await flushMicrotasks();
		expect(fetchMock).toHaveBeenCalledTimes(2);

		// Finish chunk 0 -> moves to chunk 1, revokes chunk 0 URL, keeps rate 1.5, now prefetches chunk 2.
		FakeAudio.instances[0].finish();
		await flushMicrotasks();
		expect(revokedUrls).toEqual(['blob:speech-1']);
		expect(FakeAudio.instances[0].playbackRate).toBe(1.5);
		expect(FakeAudio.instances[0].ratesAfterSrc).toEqual([1.5, 1.5]);

		// Drain remaining chunks cleanly.
		for (let i = 2; i < resolvers.length || FakeAudio.instances[0].onended; i++) {
			if (resolvers[i]) {
				resolvers[i].resolve(makeAudioResponse(`chunk-${i}`));
				await flushMicrotasks();
			}
			if (FakeAudio.instances[0].onended) {
				FakeAudio.instances[0].finish();
				await flushMicrotasks();
			}
		}
		await run;

		expect(get(speechState)).toEqual({ id: null, status: 'idle' });
		expect(FakeAudio.instances).toHaveLength(1);
		expect(revokedUrls.sort()).toEqual(createdUrls.sort());
	});

	it('clicking the same message again stops playback and aborts in-flight fetch', async () => {
		const pending = deferred<Response>();
		fetchMock.mockReturnValueOnce(pending.promise);

		const run = toggleSpeech({ id: 'msg-same', content: '测试同一条点击取消' });
		await flushMicrotasks();

		const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
		expect(signal.aborted).toBe(false);
		expect(get(speechState)).toEqual({ id: 'msg-same', status: 'loading' });

		// Second click on same id cancels immediately.
		await toggleSpeech({ id: 'msg-same', content: '测试同一条点击取消' });
		expect(signal.aborted).toBe(true);
		expect(get(speechState)).toEqual({ id: null, status: 'idle' });

		// Late response arriving after cancellation must be ignored without creating or playing audio.
		pending.resolve(makeAudioResponse('late'));
		await run;
		await flushMicrotasks();
		expect(createdUrls).toHaveLength(0);
		expect(get(speechState)).toEqual({ id: null, status: 'idle' });
	});

	it('switching to another message aborts the previous request and ignores its late result', async () => {
		const first = deferred<Response>();
		const second = deferred<Response>();
		fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

		const run1 = toggleSpeech({ id: 'msg-a', content: '第一条消息' });
		await flushMicrotasks();
		const signalA = fetchMock.mock.calls[0][1].signal as AbortSignal;

		const run2 = toggleSpeech({ id: 'msg-b', content: '第二条消息' });
		await flushMicrotasks();
		expect(signalA.aborted).toBe(true);
		expect(get(speechState)).toEqual({ id: 'msg-b', status: 'loading' });

		// Late reply for msg-a arrives first: must be discarded!
		first.resolve(makeAudioResponse('late-a'));
		await run1;
		await flushMicrotasks();
		expect(get(speechState)).toEqual({ id: 'msg-b', status: 'loading' });

		// Reply for msg-b arrives and plays cleanly.
		second.resolve(makeAudioResponse('ok-b'));
		await flushMicrotasks();
		expect(get(speechState)).toEqual({ id: 'msg-b', status: 'playing' });

		FakeAudio.instances[0].finish();
		await run2;
		expect(get(speechState)).toEqual({ id: null, status: 'idle' });
		expect(revokedUrls).toEqual(createdUrls);
	});

	it('returns to idle and informs user when browser blocks autoplay', async () => {
		fetchMock.mockResolvedValueOnce(makeAudioResponse('blocked'));

		class BlockedAudio extends FakeAudio {
			play = vi.fn(async () => {
				if (!this.src.startsWith('data:')) {
					throw new DOMException('play blocked', 'NotAllowedError');
				}
			});
		}
		vi.stubGlobal('Audio', BlockedAudio);

		await toggleSpeech({ id: 'msg-auto', content: '自动朗读测试', auto: true });

		expect(get(speechState)).toEqual({ id: null, status: 'idle' });
		expect(toastMock.info).toHaveBeenCalledWith('浏览器拦截了自动播放，点一下朗读按钮');
		expect(revokedUrls).toEqual(createdUrls);
	});

	it('stops playback and releases Blob URLs when chatId changes', async () => {
		fetchMock.mockResolvedValueOnce(makeAudioResponse('chat-switch'));

		const run = toggleSpeech({ id: 'msg-c', content: '切换对话测试' });
		await flushMicrotasks();
		expect(get(speechState)).toEqual({ id: 'msg-c', status: 'playing' });

		chatId.set('chat-2');
		await run;
		await flushMicrotasks();

		expect(get(speechState)).toEqual({ id: null, status: 'idle' });
		expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
		expect(revokedUrls).toEqual(createdUrls);
	});

	it('strips thinking blocks before speaking via browser Web Speech API when engine is empty', async () => {
		config.set({
			audio: {
				use_hermes_config: false,
				tts: { engine: '', voice: '', split_on: 'punctuation' },
				stt: { engine: '' }
			}
		} as never);

		const utterances: Array<{ text: string; rate: number; onend?: () => void }> = [];
		class FakeUtterance {
			text: string;
			rate = 1;
			voice: unknown = null;
			onend: (() => void) | null = null;
			onerror: ((e: unknown) => void) | null = null;
			constructor(text: string) {
				this.text = text;
				utterances.push(this);
			}
		}
		const speak = vi.fn((u: FakeUtterance) => {
			queueMicrotask(() => u.onend?.());
		});
		const cancel = vi.fn();
		vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
		vi.stubGlobal('speechSynthesis', {
			getVoices: () => [{ name: 'Default', voiceURI: 'Default' }],
			speak,
			cancel
		});

		await toggleSpeech({
			id: 'msg-web',
			content: '<details type="reasoning">内部思考</details>\n正文回答'
		});

		expect(speak).toHaveBeenCalledOnce();
		expect(utterances[0].text).toBe('正文回答');
		expect(utterances[0].rate).toBe(1.5);
		expect(get(speechState)).toEqual({ id: null, status: 'idle' });
	});
});
