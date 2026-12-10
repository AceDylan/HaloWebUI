<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { createEventDispatcher, getContext, onMount, onDestroy } from 'svelte';
	import type { Readable } from 'svelte/store';
	import type { i18n as I18n } from 'i18next';
	import { config, settings } from '$lib/stores';
	import { blobToFile } from '$lib/utils';
	import { transcribeAudio } from '$lib/apis/audio';

	const i18n = getContext<Readable<I18n>>('i18n');
	const dispatch = createEventDispatcher();
	export let recording = false;
	export let className = ' p-2.5 w-full max-w-full';

	// Older profiles may not have speech options. Capture the active engine and language
	// together for this recording instead of changing engine halfway through a session.
	type SpeechPreferences = { audio?: { stt?: { engine?: string; language?: string } } };
	const speechOptions = (value: unknown) => (value as SpeechPreferences | undefined)?.audio?.stt;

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
		stream?: MediaStream;
		recorder?: MediaRecorder;
		speech?: Recognition;
		context?: AudioContext;
		source?: MediaStreamAudioSourceNode;
		analyser?: AnalyserNode;
		frame?: number;
		timer?: ReturnType<typeof setInterval>;
		silence?: ReturnType<typeof setTimeout>;
	};
	let session: Session | null = null;
	let mounted = false;
	let loading = false;
	let durationSeconds = 0;
	let visualizerLength = 300;
	let visualizerData: number[] = Array(visualizerLength).fill(0);
	const formatSeconds = (seconds: number) =>
		`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

	const releaseInput = (s: Session) => {
		clearInterval(s.timer);
		clearTimeout(s.silence);
		if (s.frame !== undefined) window.cancelAnimationFrame(s.frame);
		s.frame = undefined;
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
		const draw = () => {
			if (session !== s || s.confirming) return;
			analyser.getByteTimeDomainData(samples);
			let squares = 0;
			for (const value of samples) squares += ((value - 128) / 128) ** 2;
			const amplitude = Math.sqrt(squares / samples.length) * 10;
			visualizerData = [...visualizerData, Math.min(1, Math.max(0.01, amplitude ** 1.5))].slice(
				-visualizerLength
			);
			s.frame = window.requestAnimationFrame(draw);
		};
		s.frame = window.requestAnimationFrame(draw);
	};

	const startRecording = async () => {
		if (session) return;
		const s: Session = { controller: new AbortController(), confirming: false };
		session = s;
		loading = true;
		const fail = (error: unknown) => {
			if (s !== session) return;
			toast.error(formatError(error));
			cancelRecording();
		};
		try {
			const stream = await navigator.mediaDevices.getUserMedia({
				audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
			});
			if (session !== s || !recording || !mounted) {
				stream.getTracks().forEach((track) => track.stop());
				return;
			}
			s.stream = stream;
			const recorder = (s.recorder = new MediaRecorder(stream));
			const preferences = speechOptions($settings);
			const web = speechOptions($config)?.engine === 'web' || preferences?.engine === 'web';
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
				if (!web && session === s) chunks.push(event.data);
			};
			recorder.onstop = async () => {
				if (session !== s || web) return;
				if (!s.confirming) {
					cancelRecording();
					return;
				}
				try {
					const file = blobToFile(new Blob(chunks, { type: 'audio/wav' }), 'recording.wav');
					const result = await transcribeAudio(
						localStorage.token,
						file,
						preferences?.language || undefined,
						s.controller.signal
					);
					if (session !== s) return;
					if (result) dispatch('confirm', result);
					else dispatch('cancel');
					dispose();
					recording = false;
				} catch (error) {
					fail(error);
				}
			};
			recorder.start();
			if (web) {
				const api = window as Window & {
					SpeechRecognition?: new () => Recognition;
					webkitSpeechRecognition?: new () => Recognition;
				};
				const Engine = api.SpeechRecognition || api.webkitSpeechRecognition;
				if (!Engine)
					throw new Error($i18n.t('Speech recognition is not supported in this browser.'));
				const speech = (s.speech = new Engine());
				speech.continuous = true;
				if (preferences?.language) speech.lang = preferences.language;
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
					fail($i18n.t('Speech recognition error: {{error}}', { error: event.error }));
				speech.onend = () => {
					if (session !== s) return;
					dispatch('confirm', { text: transcript });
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
	class="{loading
		? ' bg-gray-100/50 dark:bg-gray-850/50'
		: 'bg-indigo-300/10 dark:bg-indigo-500/10 '} rounded-full flex justify-between {className}"
>
	<div class="flex items-center mr-1">
		<button
			type="button"
			class="p-[7px]

            {loading
				? ' bg-gray-200 dark:bg-gray-700/50'
				: 'bg-indigo-400/20 text-indigo-600 dark:text-indigo-300 '} 


             rounded-full"
			on:click={cancelRecording}
		>
			<svg
				xmlns="http://www.w3.org/2000/svg"
				fill="none"
				viewBox="0 0 24 24"
				stroke-width="3"
				stroke="currentColor"
				class="size-4"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
			</svg>
		</button>
	</div>

	<div
		class="flex flex-1 self-center items-center justify-between ml-2 mx-1 overflow-hidden h-6"
		dir="rtl"
	>
		<div
			class="flex items-center gap-0.5 h-6 w-full max-w-full overflow-hidden overflow-x-hidden flex-wrap"
		>
			{#each visualizerData.slice().reverse() as rms}
				<div class="flex items-center h-full">
					<div
						class="w-[2px] shrink-0
                    
                    {loading
							? ' bg-gray-500 dark:bg-gray-400   '
							: 'bg-indigo-500 dark:bg-indigo-400  '} 
                    
                    inline-block h-full"
						style="height: {Math.min(100, Math.max(14, rms * 100))}%;"
					/>
				</div>
			{/each}
		</div>
	</div>

	<div class="flex">
		<div class="  mx-1.5 pr-1 flex justify-center items-center">
			<div
				class="text-sm
        
        
        {loading ? ' text-gray-500  dark:text-gray-400  ' : ' text-indigo-400 '} 
       font-medium flex-1 mx-auto text-center"
			>
				{formatSeconds(durationSeconds)}
			</div>
		</div>

		<div class="flex items-center">
			{#if loading}
				<div class=" text-gray-500 rounded-full cursor-not-allowed">
					<svg
						width="24"
						height="24"
						viewBox="0 0 24 24"
						xmlns="http://www.w3.org/2000/svg"
						fill="currentColor"
						><style>
							.spinner_OSmW {
								transform-origin: center;
								animation: spinner_T6mA 0.75s step-end infinite;
							}
							@keyframes spinner_T6mA {
								8.3% {
									transform: rotate(30deg);
								}
								16.6% {
									transform: rotate(60deg);
								}
								25% {
									transform: rotate(90deg);
								}
								33.3% {
									transform: rotate(120deg);
								}
								41.6% {
									transform: rotate(150deg);
								}
								50% {
									transform: rotate(180deg);
								}
								58.3% {
									transform: rotate(210deg);
								}
								66.6% {
									transform: rotate(240deg);
								}
								75% {
									transform: rotate(270deg);
								}
								83.3% {
									transform: rotate(300deg);
								}
								91.6% {
									transform: rotate(330deg);
								}
								100% {
									transform: rotate(360deg);
								}
							}
						</style><g class="spinner_OSmW"
							><rect x="11" y="1" width="2" height="5" opacity=".14" /><rect
								x="11"
								y="1"
								width="2"
								height="5"
								transform="rotate(30 12 12)"
								opacity=".29"
							/><rect
								x="11"
								y="1"
								width="2"
								height="5"
								transform="rotate(60 12 12)"
								opacity=".43"
							/><rect
								x="11"
								y="1"
								width="2"
								height="5"
								transform="rotate(90 12 12)"
								opacity=".57"
							/><rect
								x="11"
								y="1"
								width="2"
								height="5"
								transform="rotate(120 12 12)"
								opacity=".71"
							/><rect
								x="11"
								y="1"
								width="2"
								height="5"
								transform="rotate(150 12 12)"
								opacity=".86"
							/><rect x="11" y="1" width="2" height="5" transform="rotate(180 12 12)" /></g
						></svg
					>
				</div>
			{:else}
				<button
					type="button"
					class="p-[7px] bg-indigo-500 text-white dark:bg-indigo-500 dark:text-blue-950 rounded-full"
					on:click={confirmRecording}
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						fill="none"
						viewBox="0 0 24 24"
						stroke-width="2.5"
						stroke="currentColor"
						class="size-4"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" />
					</svg>
				</button>
			{/if}
		</div>
	</div>
</div>

<style>
	.visualizer {
		display: flex;
		height: 100%;
	}

	.visualizer-bar {
		width: 2px;
		background-color: #4a5aba; /* or whatever color you need */
	}
</style>
