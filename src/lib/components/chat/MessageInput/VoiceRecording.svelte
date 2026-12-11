<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { createEventDispatcher, getContext, onMount, onDestroy } from 'svelte';
	import type { Readable } from 'svelte/store';
	import type { i18n as I18n } from 'i18next';
	import { config, settings } from '$lib/stores';
	import { blobToFile } from '$lib/utils';
	import { transcribeAudio } from '$lib/apis/audio';

	const i18n = getContext<Readable<I18n> | undefined>('i18n');
	const dispatch = createEventDispatcher();
	export let recording = false;
	export let className = ' p-2 w-full max-w-full';

	const tr = (zhKey: string, enDefault: string, opts?: Record<string, unknown>) => {
		const instance = i18n ? $i18n : undefined;
		if (!instance) return zhKey;
		const lang = `${instance.resolvedLanguage ?? instance.language ?? ''}`.trim();
		const fallback = lang && !lang.startsWith('zh') ? enDefault : zhKey;
		const text = instance.t(zhKey, { defaultValue: fallback, ...(opts ?? {}) });
		return text || fallback;
	};

	const MIME_CANDIDATES = [
		'audio/webm;codecs=opus',
		'audio/webm',
		'audio/mp4',
		'audio/ogg;codecs=opus'
	];

	const extensionForMime = (mime: string): string => {
		const base = mime.split(';')[0].trim().toLowerCase();
		if (base === 'audio/mp4' || base === 'video/mp4') return 'mp4';
		if (base === 'audio/x-m4a' || base === 'audio/m4a') return 'm4a';
		if (base === 'audio/ogg') return 'ogg';
		if (base === 'audio/wav' || base === 'audio/wave' || base === 'audio/x-wav') return 'wav';
		if (base === 'audio/mpeg' || base === 'audio/mp3') return 'mp3';
		if (base === 'audio/webm' || base === 'video/webm') return 'webm';
		return 'webm';
	};

	const pickSupportedMime = (): string => {
		if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
			return '';
		}
		for (const candidate of MIME_CANDIDATES) {
			try {
				if (MediaRecorder.isTypeSupported(candidate)) return candidate;
			} catch {
				/* ignore unsupported query */
			}
		}
		return '';
	};

	const isLowMotionEnvironment = () =>
		typeof window !== 'undefined' &&
		typeof window.matchMedia === 'function' &&
		window.matchMedia(
			'(prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse)'
		).matches;

	const isAbortError = (error: unknown): boolean =>
		Boolean(
			error &&
				typeof error === 'object' &&
				'name' in error &&
				(error as { name?: unknown }).name === 'AbortError'
		);

	const describeCaptureError = (error: unknown): string => {
		const name =
			error && typeof error === 'object' && 'name' in error
				? String((error as { name?: unknown }).name ?? '')
				: '';
		if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
			return tr('未获得麦克风权限，请在浏览器设置中允许访问麦克风', 'Microphone permission denied');
		}
		if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
			return tr('未检测到可用的麦克风设备', 'No microphone found');
		}
		if (name === 'NotReadableError' || name === 'TrackStartError') {
			return tr('麦克风正被其他应用占用，无法启动录音', 'Microphone is busy');
		}
		return formatError(error, '无法启动录音，请稍后重试');
	};

	// Older profiles may not have speech options. Capture the active engine and language
	// together for this recording instead of changing engine halfway through a session.
	type SpeechPreferences = {
		audio?: {
			use_hermes_config?: boolean;
			stt?: { engine?: string; language?: string };
		};
	};
	const speechOptions = (value: unknown) => (value as SpeechPreferences | undefined)?.audio?.stt;
	const isHermesVoiceEnabled = (value: unknown) => {
		const audio = (value as SpeechPreferences | undefined)?.audio;
		return Boolean(audio?.use_hermes_config) || audio?.stt?.engine === 'hermes';
	};

	type Recognition = {
		continuous: boolean;
		lang: string;
		onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
		onend: (() => void) | null;
		onerror: ((event: { error: string }) => void) | null;
		start(): void;
		stop(): void;
		abort(): void;
	};
	type Session = {
		controller: AbortController;
		confirming: boolean;
		language?: string;
		pendingFile?: File;
		stream?: MediaStream;
		recorder?: MediaRecorder;
		speech?: Recognition;
		context?: AudioContext;
		source?: MediaStreamAudioSourceNode;
		analyser?: AnalyserNode;
		frame?: number;
		waveTimer?: ReturnType<typeof setInterval>;
		timer?: ReturnType<typeof setInterval>;
		silence?: ReturnType<typeof setTimeout>;
	};
	let session: Session | null = null;
	let mounted = false;
	let loading = false;
	let retryError = '';
	let durationSeconds = 0;
	let visualizerLength = 300;
	let visualizerData: number[] = Array(visualizerLength).fill(0);
	const formatSeconds = (seconds: number) =>
		`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

	const releaseInput = (s: Session) => {
		clearInterval(s.timer);
		clearInterval(s.waveTimer);
		clearTimeout(s.silence);
		if (s.frame !== undefined) window.cancelAnimationFrame(s.frame);
		s.frame = undefined;
		s.waveTimer = undefined;
		s.source?.disconnect();
		s.analyser?.disconnect();
		s.source = undefined;
		s.analyser = undefined;
		if (s.context && s.context.state !== 'closed') void s.context.close().catch(() => {});
		s.context = undefined;
		s.stream?.getTracks().forEach((track) => track.stop());
		s.stream = undefined;
	};
	const dispose = () => {
		const s = session;
		session = null; // Invalidate pending permission, recorder events and transcription first.
		retryError = '';
		if (!s) return;
		s.controller.abort();
		releaseInput(s);
		if (s.speech) {
			s.speech.onend = s.speech.onresult = s.speech.onerror = null;
			try {
				s.speech.abort();
			} catch {
				/* already stopped */
			}
		}
		if (s.recorder) {
			s.recorder.onstart =
				s.recorder.onstop =
				s.recorder.ondataavailable =
				s.recorder.onerror =
					null;
			if (s.recorder.state !== 'inactive') s.recorder.stop();
		}
		loading = false;
		durationSeconds = 0;
	};
	const cancelRecording = () => {
		dispose();
		recording = false;
		dispatch('cancel');
	};

	const analyseAudio = (s: Session, stream: MediaStream) => {
		s.context = new AudioContext();
		s.source = s.context.createMediaStreamSource(stream);
		const analyser = (s.analyser = s.context.createAnalyser());
		analyser.minDecibels = -45;
		s.source.connect(analyser);
		const samples = new Uint8Array(analyser.fftSize);
		const sampleOnce = () => {
			if (session !== s || s.confirming) return;
			analyser.getByteTimeDomainData(samples);
			let squares = 0;
			for (const value of samples) squares += ((value - 128) / 128) ** 2;
			const amplitude = Math.sqrt(squares / samples.length) * 10;
			visualizerData = [...visualizerData, Math.min(1, Math.max(0.01, amplitude ** 1.5))].slice(
				-visualizerLength
			);
		};
		if (isLowMotionEnvironment()) {
			// Cap updates to 4 Hz on touch / Fold6 / narrow / reduced-motion viewports.
			s.waveTimer = setInterval(sampleOnce, 250);
			return;
		}
		const draw = () => {
			if (session !== s || s.confirming) return;
			sampleOnce();
			s.frame = window.requestAnimationFrame(draw);
		};
		s.frame = window.requestAnimationFrame(draw);
	};

	const submitTranscription = async (s: Session, file: File) => {
		s.controller = new AbortController();
		loading = true;
		retryError = '';
		try {
			const result = await transcribeAudio(
				localStorage.token,
				file,
				s.language,
				s.controller.signal
			);
			if (session !== s) return;
			const transcript = String(result?.text ?? '').trim();
			if (!result || result.no_speech || !transcript) {
				toast.info(tr('没听清，请再说一次', 'Could not hear clearly, please try again'));
				cancelRecording();
				return;
			}
			dispatch('confirm', { ...result, text: transcript });
			dispose();
			recording = false;
		} catch (error) {
			if (session !== s || isAbortError(error)) return;
			loading = false;
			retryError = formatError(error, '语音识别失败，请重试');
			toast.error(retryError);
		}
	};

	const retryTranscription = () => {
		const s = session;
		if (!s?.pendingFile || loading) return;
		void submitTranscription(s, s.pendingFile);
	};

	const startRecording = async () => {
		if (session) return;
		const s: Session = { controller: new AbortController(), confirming: false };
		session = s;
		loading = true;
		retryError = '';
		const fail = (error: unknown) => {
			if (s !== session) return;
			toast.error(describeCaptureError(error));
			cancelRecording();
		};
		try {
			if (typeof window !== 'undefined' && window.isSecureContext === false) {
				toast.error(
					tr(
						'当前页面不是 HTTPS 安全连接，无法使用麦克风',
						'HTTPS is required to use the microphone'
					)
				);
				cancelRecording();
				return;
			}
			if (
				typeof navigator === 'undefined' ||
				!navigator.mediaDevices?.getUserMedia ||
				typeof MediaRecorder === 'undefined'
			) {
				toast.error(tr('当前浏览器不支持录音', 'Audio recording is not supported in this browser'));
				cancelRecording();
				return;
			}

			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
			});
			if (session !== s || !recording || !mounted) {
				stream.getTracks().forEach((track) => track.stop());
				return;
			}
			s.stream = stream;
			const preferredMime = pickSupportedMime();
			const recorderOptions: { mimeType?: string; audioBitsPerSecond?: number } = {
				audioBitsPerSecond: 48000
			};
			if (preferredMime) recorderOptions.mimeType = preferredMime;
			let recorder: MediaRecorder;
			try {
				recorder = new MediaRecorder(stream, recorderOptions);
			} catch {
				recorder = new MediaRecorder(stream);
			}
			s.recorder = recorder;

			const useHermes = isHermesVoiceEnabled($config);
			const serverSttEngine = speechOptions($config)?.engine;
			const preferences = speechOptions($settings);
			// When server uses Hermes, ignore stale personal web/language preferences.
			const web = !useHermes && (serverSttEngine === 'web' || preferences?.engine === 'web');
			s.language = useHermes ? undefined : preferences?.language || undefined;

			const chunks: Blob[] = [];
			recorder.onstart = () => {
				if (session !== s || s.confirming) return;
				loading = false;
				s.timer = setInterval(() => durationSeconds++, 1000);
				try {
					analyseAudio(s, stream);
				} catch {
					/* waveform is optional */
				}
			};
			recorder.onerror = fail;
			recorder.ondataavailable = (event) => {
				if (!web && session === s && event.data && event.data.size > 0) chunks.push(event.data);
			};
			recorder.onstop = async () => {
				if (session !== s || web) return;
				if (!s.confirming) {
					cancelRecording();
					return;
				}
				const rawMime =
					recorder.mimeType ||
					preferredMime ||
					chunks.find((chunk) => chunk.type)?.type ||
					'audio/webm';
				const blob = new Blob(chunks, { type: rawMime });
				if (blob.size === 0) {
					toast.info(tr('没听清，请再说一次', 'Could not hear clearly, please try again'));
					cancelRecording();
					return;
				}
				const ext = extensionForMime(rawMime);
				const file = blobToFile(blob, `recording.${ext}`);
				s.pendingFile = file;
				await submitTranscription(s, file);
			};
			recorder.start();
			if (web) {
				const api = window as Window & {
					SpeechRecognition?: new () => Recognition;
					webkitSpeechRecognition?: new () => Recognition;
				};
				const Engine = api.SpeechRecognition || api.webkitSpeechRecognition;
				if (!Engine)
					throw new Error(
						tr('当前浏览器不支持语音识别', 'Speech recognition is not supported in this browser.')
					);
				const speech = (s.speech = new Engine());
				speech.continuous = true;
				if (s.language) speech.lang = s.language;
				let transcript = '';
				speech.onresult = (event) => {
					if (session !== s) return;
					const { results } = event;
					transcript += results[results.length - 1][0].transcript;
					clearTimeout(s.silence);
					if (!s.confirming)
						s.silence = setTimeout(() => {
							if (session === s) confirmRecording();
						}, 2000);
				};
				speech.onerror = (event) =>
					fail(
						tr('语音识别出错：{{error}}', 'Speech recognition error: {{error}}', {
							error: event.error
						})
					);
				speech.onend = () => {
					if (session !== s) return;
					const trimmed = transcript.trim();
					if (!trimmed) {
						toast.info(tr('没听清，请再说一次', 'Could not hear clearly, please try again'));
						cancelRecording();
						return;
					}
					dispatch('confirm', { text: trimmed });
					dispose();
					recording = false;
				};
				speech.start();
			}
		} catch (error) {
			fail(error);
		}
	};

	const confirmRecording = () => {
		const s = session;
		if (!s?.recorder || s.confirming) return;
		s.confirming = true;
		loading = true;
		if (s.recorder.state !== 'inactive') s.recorder.stop();
		releaseInput(s);
		s.speech?.stop(); // let the final Web Speech result arrive before emitting confirm
	};

	$: if (mounted && recording) startRecording();
	else dispose();
	onMount(() => {
		mounted = true;
		const observer = new ResizeObserver(() => {
			visualizerLength = Math.max(1, Math.floor(window.innerWidth / 4));
			visualizerData = visualizerData.slice(-visualizerLength);
		});
		observer.observe(document.body);
		window.addEventListener('pagehide', cancelRecording);
		return () => {
			observer.disconnect();
			window.removeEventListener('pagehide', cancelRecording);
		};
	});
	onDestroy(() => {
		mounted = false;
		dispose();
	});
</script>

<div
	class="{retryError
		? 'bg-red-500/10 dark:bg-red-500/15'
		: loading
			? 'bg-gray-100/70 dark:bg-gray-850/70'
			: 'bg-indigo-300/10 dark:bg-indigo-500/10'} rounded-full flex items-center justify-between gap-1.5 {className}"
	data-halo-voice-bar
>
	<div class="flex items-center shrink-0">
		<button
			type="button"
			aria-label={tr('取消录音', 'Cancel recording')}
			class="min-w-10 min-h-10 sm:min-w-8 sm:min-h-8 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center p-2 {loading
				? 'bg-gray-200 text-gray-700 dark:bg-gray-700/70 dark:text-gray-200'
				: retryError
					? 'bg-red-500/15 text-red-600 dark:text-red-300'
					: 'bg-indigo-400/20 text-indigo-600 dark:text-indigo-300'} rounded-full transition"
			on:click={cancelRecording}
		>
			<svg
				xmlns="http://www.w3.org/2000/svg"
				fill="none"
				viewBox="0 0 24 24"
				stroke-width="3"
				stroke="currentColor"
				class="size-4"
				aria-hidden="true"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
			</svg>
		</button>
	</div>

	{#if retryError && !loading}
		<div
			class="min-w-0 flex-1 truncate px-1 text-xs text-red-700 dark:text-red-300"
			title={retryError}
			role="alert"
		>
			{retryError}
		</div>

		<div class="flex items-center shrink-0">
			<button
				type="button"
				aria-label={tr('重试识别', 'Retry transcription')}
				data-halo-voice-retry
				class="min-h-10 sm:min-h-8 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 rounded-full bg-indigo-500 px-3.5 text-xs font-medium text-white hover:bg-indigo-600 transition"
				on:click={retryTranscription}
			>
				{tr('重试', 'Retry')}
			</button>
		</div>
	{:else}
		<div
			class="flex flex-1 self-center items-center justify-between ml-1 mx-1 overflow-hidden h-6"
			dir="rtl"
		>
			<div
				class="flex items-center gap-0.5 h-6 w-full max-w-full overflow-hidden overflow-x-hidden flex-wrap"
			>
				{#each visualizerData.slice().reverse() as rms}
					<div class="flex items-center h-full">
						<div
							class="w-[2px] shrink-0 {loading
								? 'bg-gray-500 dark:bg-gray-400'
								: 'bg-indigo-500 dark:bg-indigo-400'} inline-block h-full"
							style="height: {Math.min(100, Math.max(14, rms * 100))}%;"
						/>
					</div>
				{/each}
			</div>
		</div>

		<div class="flex items-center shrink-0">
			<div class="mx-1.5 pr-1 flex justify-center items-center">
				<div
					class="text-sm tabular-nums {loading
						? 'text-gray-500 dark:text-gray-400'
						: 'text-indigo-500 dark:text-indigo-300'} font-medium flex-1 mx-auto text-center"
				>
					{formatSeconds(durationSeconds)}
				</div>
			</div>

			<div class="flex items-center">
				{#if loading}
					<div
						class="min-w-10 min-h-10 sm:min-w-8 sm:min-h-8 inline-flex items-center justify-center text-gray-500 rounded-full"
						aria-label={tr('正在识别', 'Transcribing')}
					>
						<span class="halo-voice-loader size-4" aria-hidden="true" />
					</div>
				{:else}
					<button
						type="button"
						aria-label={tr('完成录音', 'Confirm recording')}
						class="min-w-10 min-h-10 sm:min-w-8 sm:min-h-8 [@media(hover:none)_and_(pointer:coarse)]:min-w-10 [@media(hover:none)_and_(pointer:coarse)]:min-h-10 inline-flex items-center justify-center p-2 bg-indigo-500 text-white hover:bg-indigo-600 rounded-full transition"
						on:click={confirmRecording}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							fill="none"
							viewBox="0 0 24 24"
							stroke-width="2.5"
							stroke="currentColor"
							class="size-4"
							aria-hidden="true"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" />
						</svg>
					</button>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.halo-voice-loader {
		display: inline-block;
		border-radius: 9999px;
		border: 2px solid currentColor;
		border-right-color: transparent;
		animation: halo-voice-spin 0.8s linear infinite;
	}

	@keyframes halo-voice-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.halo-voice-loader {
			animation: none;
			border-style: dotted;
			border-right-color: currentColor;
		}
	}
</style>
