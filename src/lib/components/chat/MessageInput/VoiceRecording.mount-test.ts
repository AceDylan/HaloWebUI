import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom();
const transcribe = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/audio', () => ({ transcribeAudio: transcribe }));
vi.mock('$lib/utils', () => ({ blobToFile: (blob: Blob, name: string) => new File([blob], name) }));
vi.mock('svelte-sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }));
vi.mock('$lib/stores', async () => {
	const { writable } = await import('svelte/store');
	return { config: writable({}), settings: writable({}) };
});
vi.mock(
	'$lib/components/common/RichTextInput.svelte',
	() => import('$lib/test-support/CodeEditorStub.svelte')
);
vi.mock(
	'$lib/components/common/Tooltip.svelte',
	() => import('$lib/test-support/PassThrough.svelte')
);
const { default: NoteModal } = await import(
	'$lib/components/workspace/Knowledge/KnowledgeBase/AddTextContentModal.svelte'
);
const { config, settings } = await import('$lib/stores');
const { toast } = await import('svelte-sonner');
const { writable } = await import('svelte/store');
const { tick } = await import('svelte');
const { default: Voice } = await import('./VoiceRecording.svelte');

class Recorder {
	static supportedTypes = new Set<string>();
	static isTypeSupported = vi.fn((type: string) => Recorder.supportedTypes.has(type));
	static nextChunk: Blob | null = null;
	state = 'inactive';
	mimeType = '';
	options?: MediaRecorderOptions;
	onstart: (() => void) | null = null;
	onstop: (() => void) | null = null;
	ondataavailable: ((event: { data: Blob }) => void) | null = null;
	constructor(_stream?: MediaStream, options?: MediaRecorderOptions) {
		this.options = options;
		this.mimeType = options?.mimeType ?? '';
		recorders.push(this);
	}
	start() {
		this.state = 'recording';
		this.onstart?.();
	}
	stop = vi.fn(() => {
		this.state = 'inactive';
		queueMicrotask(() => {
			const chunk = Recorder.nextChunk ?? new Blob(['final bytes'], { type: this.mimeType });
			this.ondataavailable?.({ data: chunk });
			this.onstop?.();
		});
	});
}
class Recognition {
	onend: (() => void) | null = null;
	onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
	start = vi.fn();
	stop = vi.fn(() => this.onend?.());
	abort = vi.fn(() => this.onend?.());
	constructor() {
		recognizers.push(this);
	}
}
const track = { stop: vi.fn() };
const stream = { getTracks: () => [track] };
const permission = vi.fn(async () => stream);
const disconnect = vi.fn();
const close = vi.fn(async () => {});
const confirm = vi.fn();
const recorders: Recorder[] = [];
const recognizers: Recognition[] = [];
let app: InstanceType<typeof Voice> | undefined;
let target: HTMLDivElement;
const settle = async () => {
	await tick();
	await Promise.resolve();
	await Promise.resolve();
	await tick();
};
const mount = async (web = false) => {
	config.set({ audio: { stt: { engine: web ? 'web' : 'server' } } } as never);
	app = new Voice({
		target,
		props: { recording: true },
		context: new Map([['i18n', writable({ t: (s: string) => s })]])
	});
	app.$on('confirm', (event) => confirm(event.detail));
	await settle();
};
const destroy = () => {
	app?.$destroy();
	app = undefined;
};
beforeEach(() => {
	vi.useFakeTimers();
	vi.clearAllMocks();
	Recorder.supportedTypes = new Set();
	Recorder.nextChunk = null;
	settings.set({});
	recorders.length = recognizers.length = 0;
	target = document.createElement('div');
	document.body.appendChild(target);
	vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: permission } });
	vi.stubGlobal('MediaRecorder', Recorder);
	vi.stubGlobal(
		'AudioContext',
		class {
			close = close;
			createMediaStreamSource() {
				return { connect: vi.fn(), disconnect };
			}
			createAnalyser() {
				return { fftSize: 8, disconnect };
			}
		}
	);
	Object.assign(window, { SpeechRecognition: Recognition });
	vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(123);
	vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
	transcribe.mockReset().mockResolvedValue({ text: 'confirmed' });
});
afterEach(() => {
	destroy();
	target.remove();
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('voice input lifetime', () => {
	it('closing and reopening the knowledge note popup does not restart the microphone', async () => {
		vi.useRealTimers();
		const modal = new NoteModal({
			target,
			props: { show: true },
			context: new Map([['i18n', writable({ t: (s: string) => s })]])
		});
		try {
			await settle();
			const mic = () =>
				document.querySelector<HTMLButtonElement>('button[aria-label="Voice Input"]')!;
			mic().click();
			await settle();
			expect(permission).toHaveBeenCalledOnce();
			modal.$set({ show: false });
			await settle();
			expect(track.stop).toHaveBeenCalledOnce();
			modal.$set({ show: true });
			await settle();
			expect(mic()).toBeTruthy();
			expect(permission).toHaveBeenCalledOnce();
			expect(transcribe).not.toHaveBeenCalled();
		} finally {
			modal.$destroy();
		}
	});
	it('stops a permission grant delivered after closing, without starting a recorder', async () => {
		let grant!: (value: typeof stream) => void;
		permission.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					grant = resolve;
				})
		);
		await mount();
		destroy();
		grant(stream);
		await settle();
		expect(track.stop).toHaveBeenCalledOnce();
		expect(recorders).toHaveLength(0);
		expect(transcribe).not.toHaveBeenCalled();
	});
	it.each(['unmount', 'hide', 'cancel', 'pagehide'])(
		'releases active recorder and waveform on %s, without transcription',
		async (action) => {
			await mount();
			expect(recorders[0].state).toBe('recording');
			if (action === 'unmount') destroy();
			if (action === 'hide') app!.$set({ recording: false });
			if (action === 'cancel') target.querySelector('button')!.click();
			if (action === 'pagehide') window.dispatchEvent(new Event('pagehide'));
			await settle();
			expect(recorders[0].stop).toHaveBeenCalledOnce();
			expect(track.stop).toHaveBeenCalledOnce();
			expect(disconnect).toHaveBeenCalledTimes(2);
			expect(close).toHaveBeenCalledOnce();
			expect(window.cancelAnimationFrame).toHaveBeenCalledWith(123);
			expect(vi.getTimerCount()).toBe(0);
			expect(transcribe).not.toHaveBeenCalled();
			expect(confirm).not.toHaveBeenCalled();
		}
	);
	it('explicit confirmation sends the final recorder bytes once and releases the microphone', async () => {
		await mount();
		target.querySelectorAll('button')[1].click();
		await settle();
		expect(transcribe).toHaveBeenCalledOnce();
		expect(await (transcribe.mock.calls[0][1] as File).text()).toBe('final bytes');
		expect(track.stop).toHaveBeenCalledOnce();
		expect(confirm).toHaveBeenCalledOnce();
		expect(confirm).toHaveBeenCalledWith({ text: 'confirmed' });
	});
	it('aborts an in-flight transcription and ignores a late reply after closing', async () => {
		let finish!: (value: { text: string }) => void;
		transcribe.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				})
		);
		await mount();
		target.querySelectorAll('button')[1].click();
		await settle();
		const signal = transcribe.mock.calls[0][3] as AbortSignal;
		expect(signal.aborted).toBe(false);
		destroy();
		expect(signal.aborted).toBe(true);
		finish({ text: 'stale' });
		await settle();
		expect(confirm).not.toHaveBeenCalled();
	});
	it.each([true, false])(
		'cancels or completes web speech intentionally (cancel=%s)',
		async (cancel) => {
			await mount(true);
			const speech = recognizers[0];
			const lateEnd = speech.onend!;
			speech.onresult!({ results: [[{ transcript: 'dictation' }]] });
			target.querySelectorAll('button')[cancel ? 0 : 1].click();
			await settle();
			lateEnd();
			if (cancel) {
				expect(speech.abort).toHaveBeenCalledOnce();
				expect(confirm).not.toHaveBeenCalled();
			} else {
				expect(speech.stop).toHaveBeenCalledOnce();
				expect(confirm).toHaveBeenCalledOnce();
				expect(confirm).toHaveBeenCalledWith({ text: 'dictation' });
			}
			expect(track.stop).toHaveBeenCalledOnce();
			expect(transcribe).not.toHaveBeenCalled();
			expect(vi.getTimerCount()).toBe(0);
		}
	);

	it.each([
		['audio/webm;codecs=opus', 'recording.webm'],
		['audio/mp4', 'recording.mp4']
	])('uses real container extension for %s (%s) with 48kbps bitrate', async (mime, expectedName) => {
		Recorder.supportedTypes = new Set([mime]);
		await mount();
		expect(recorders[0].options).toMatchObject({ mimeType: mime, audioBitsPerSecond: 48000 });
		target.querySelectorAll('button')[1].click();
		await settle();
		expect(transcribe).toHaveBeenCalledOnce();
		const uploaded = transcribe.mock.calls[0][1] as File;
		expect(uploaded.name).toBe(expectedName);
	});

	it('treats an empty recording as no speech without uploading', async () => {
		Recorder.nextChunk = new Blob([]);
		const cancel = vi.fn();
		await mount();
		app!.$on('cancel', cancel);
		target.querySelectorAll('button')[1].click();
		await settle();
		expect(transcribe).not.toHaveBeenCalled();
		expect(confirm).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalledOnce();
		expect(toast.info).toHaveBeenCalledWith('没听清，请再说一次');
	});

	it('treats no_speech response as unheard without confirming empty text', async () => {
		transcribe.mockResolvedValueOnce({ text: '', no_speech: true, provider: 'gemini' });
		const cancel = vi.fn();
		await mount();
		app!.$on('cancel', cancel);
		target.querySelectorAll('button')[1].click();
		await settle();
		expect(confirm).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalledOnce();
		expect(toast.info).toHaveBeenCalledWith('没听清，请再说一次');
	});

	it('keeps the recording bar open on network error and retries with the exact same recording', async () => {
		transcribe
			.mockRejectedValueOnce(new Error('网络连接失败'))
			.mockResolvedValueOnce({ text: '重试成功', no_speech: false });
		await mount();
		target.querySelectorAll('button')[1].click();
		await settle();
		expect(confirm).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith('网络连接失败');
		const firstFile = transcribe.mock.calls[0][1] as File;

		const retryBtn = target.querySelector('[data-halo-voice-retry]') as HTMLButtonElement;
		expect(retryBtn).toBeTruthy();
		retryBtn.click();
		await settle();

		expect(permission).toHaveBeenCalledOnce();
		expect(transcribe).toHaveBeenCalledTimes(2);
		expect(transcribe.mock.calls[1][1]).toBe(firstFile);
		expect(confirm).toHaveBeenCalledWith({ text: '重试成功', no_speech: false });
	});

	it('ignores stale personal web STT engine and language when server uses Hermes', async () => {
		settings.set({ audio: { stt: { engine: 'web', language: 'en-US' } } } as never);
		config.set({
			audio: { use_hermes_config: true, stt: { engine: 'hermes' }, tts: { engine: 'hermes' } }
		} as never);
		app = new Voice({
			target,
			props: { recording: true },
			context: new Map([['i18n', writable({ t: (s: string) => s })]])
		});
		app.$on('confirm', (event) => confirm(event.detail));
		await settle();
		expect(recognizers).toHaveLength(0);
		target.querySelectorAll('button')[1].click();
		await settle();
		expect(transcribe).toHaveBeenCalledOnce();
		expect(transcribe.mock.calls[0][2]).toBeUndefined();
		expect(confirm).toHaveBeenCalledWith({ text: 'confirmed' });
	});
});
