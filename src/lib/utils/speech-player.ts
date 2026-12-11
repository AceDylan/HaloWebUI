/**
 * Site-wide singleton speech player.
 * - Shares one `<audio>` element across chunks and unlocks it synchronously in the click
 *   handler (silent data URI) so iOS Safari allows async playback after TTS fetch resolves.
 * - Prefetches at most one next chunk (`i + 1`) while chunk `i` plays.
 * - Uses a monotonic generation counter + AbortController so stop / switch / destroy /
 *   chat navigation / pagehide cancels in-flight requests, ignores late replies, and
 *   revokes every Blob URL.
 */

import { get, writable, type Readable } from 'svelte/store';
import { toast } from 'svelte-sonner';
import { synthesizeOpenAISpeech } from '$lib/apis/audio';
import { chatId, config, settings } from '$lib/stores';
import { formatError } from './format-error';
import { prepareSpeechText, splitSpeechChunks } from './speech-text';

export type SpeechStatus = 'idle' | 'loading' | 'playing';

export type SpeechState = {
	id: string | null;
	status: SpeechStatus;
};

export type ToggleSpeechOptions = {
	id: string;
	content: string;
	model?: string;
	token?: string;
	playbackRate?: number;
	engine?: string;
	voice?: string;
	auto?: boolean;
	onEnded?: () => void;
};

// Minimal valid 44-byte silent PCM WAV for synchronous iOS Safari audio unlock.
const SILENT_WAV_URI =
	'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const AUTOPLAY_BLOCKED_MSG = '浏览器拦截了自动播放，点一下朗读按钮';

const internalState = writable<SpeechState>({ id: null, status: 'idle' });

export const speechState: Readable<SpeechState> = {
	subscribe: internalState.subscribe
};

let generation = 0;
let activeController: AbortController | null = null;
let sharedAudio: HTMLAudioElement | null = null;
let sharedAudioCtor: typeof Audio | null = null;
let cancelCurrentAudioWait: (() => void) | null = null;
const activeBlobUrls = new Set<string>();
let listenersAttached = false;

const normalizeRate = (value: unknown): number => {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
};

const isAbortError = (err: unknown): boolean =>
	Boolean(
		err &&
			typeof err === 'object' &&
			'name' in err &&
			(err as { name?: unknown }).name === 'AbortError'
	);

const isAutoplayBlockedError = (err: unknown): boolean => {
	if (!err || typeof err !== 'object') return false;
	const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : '';
	const message = 'message' in err ? String((err as { message?: unknown }).message ?? '') : '';
	return name === 'NotAllowedError' || /notallowed|autoplay|user gesture/i.test(message);
};

const revokeBlobUrl = (url: string) => {
	if (!url || !activeBlobUrls.has(url)) return;
	activeBlobUrls.delete(url);
	try {
		URL.revokeObjectURL(url);
	} catch {
		/* ignore */
	}
};

const revokeAllBlobUrls = () => {
	for (const url of Array.from(activeBlobUrls)) {
		revokeBlobUrl(url);
	}
};

const clearAudioHandlers = (audio: HTMLAudioElement | null) => {
	if (!audio) return;
	audio.onended = null;
	audio.onerror = null;
	audio.onloadedmetadata = null;
};

const getSharedAudio = (): HTMLAudioElement | null => {
	if (typeof Audio === 'undefined') return null;
	if (!sharedAudio || sharedAudioCtor !== Audio) {
		sharedAudio = new Audio();
		sharedAudioCtor = Audio;
	}
	return sharedAudio;
};

const unlockSharedAudio = (audio: HTMLAudioElement | null, gen: number) => {
	if (!audio) return;
	clearAudioHandlers(audio);
	audio.muted = true;
	audio.src = SILENT_WAV_URI;
	try {
		const res = audio.play();
		if (res && typeof res.then === 'function') {
			res
				.then(() => {
					if (gen === generation && audio.src === SILENT_WAV_URI) {
						try {
							audio.pause();
						} catch {
							/* ignore */
						}
					}
				})
				.catch(() => {
					/* real playback will report autoplay errors if still blocked */
				});
		}
	} catch {
		/* ignore synchronous unlock failure */
	}
};

const ensureGlobalListeners = () => {
	if (listenersAttached) return;
	listenersAttached = true;

	if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
		window.addEventListener('pagehide', () => {
			stopSpeech();
		});
	}

	let prevChatId: string | undefined;
	let initialized = false;
	chatId.subscribe((next) => {
		if (!initialized) {
			prevChatId = next;
			initialized = true;
			return;
		}
		if (next !== prevChatId) {
			prevChatId = next;
			stopSpeech();
		}
	});
};

export const stopSpeech = (id?: string): void => {
	const current = get(internalState);
	if (id !== undefined && current.id !== id) {
		return;
	}

	generation += 1;

	if (activeController) {
		activeController.abort();
		activeController = null;
	}

	if (cancelCurrentAudioWait) {
		const cancel = cancelCurrentAudioWait;
		cancelCurrentAudioWait = null;
		cancel();
	}

	if (sharedAudio) {
		clearAudioHandlers(sharedAudio);
		try {
			sharedAudio.pause();
		} catch {
			/* ignore */
		}
		try {
			sharedAudio.currentTime = 0;
		} catch {
			/* ignore */
		}
	}

	if (typeof speechSynthesis !== 'undefined' && typeof speechSynthesis.cancel === 'function') {
		try {
			speechSynthesis.cancel();
		} catch {
			/* ignore */
		}
	}

	revokeAllBlobUrls();
	internalState.set({ id: null, status: 'idle' });
};

const resolveVoiceForStandalone = (
	engine: string,
	model?: string
): string => {
	const currentConfig = get(config);
	const currentSettings = get(settings);
	const modelVoices = currentSettings?.audio?.tts?.modelVoices ?? {};
	if (model && modelVoices[model]) {
		return modelVoices[model];
	}
	const globalVoice = currentConfig?.audio?.tts?.voice ?? '';
	if (engine === '') {
		return currentSettings?.audio?.tts?.voice || globalVoice;
	}
	if (currentSettings?.audio?.tts?.defaultVoice === globalVoice) {
		return currentSettings?.audio?.tts?.voice ?? globalVoice;
	}
	return globalVoice;
};

const playWebSpeech = async (
	id: string,
	gen: number,
	spokenText: string,
	voiceName: string,
	playbackRate: number,
	onEnded?: () => void
): Promise<void> => {
	if (typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
		if (gen === generation) {
			internalState.set({ id: null, status: 'idle' });
			toast.error('当前浏览器不支持语音朗读');
		}
		return;
	}

	let voices = speechSynthesis.getVoices();
	if (voices.length === 0) {
		for (let i = 0; i < 6 && gen === generation && voices.length === 0; i++) {
			await new Promise((resolve) => setTimeout(resolve, 80));
			voices = speechSynthesis.getVoices();
		}
	}
	if (gen !== generation) return;

	const utterance = new SpeechSynthesisUtterance(spokenText);
	utterance.rate = playbackRate;
	if (voiceName) {
		const matched = voices.find((v) => v.voiceURI === voiceName || v.name === voiceName);
		if (matched) utterance.voice = matched;
	}

	internalState.set({ id, status: 'playing' });

	await new Promise<void>((resolve) => {
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			resolve();
		};
		cancelCurrentAudioWait = finish;

		utterance.onend = () => {
			if (gen === generation) {
				cancelCurrentAudioWait = null;
				internalState.set({ id: null, status: 'idle' });
				onEnded?.();
			}
			finish();
		};
		utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
			const code = String(event?.error ?? '');
			if (gen === generation) {
				cancelCurrentAudioWait = null;
				internalState.set({ id: null, status: 'idle' });
				if (code !== 'canceled' && code !== 'interrupted') {
					if (code === 'not-allowed') {
						toast.info(AUTOPLAY_BLOCKED_MSG);
					} else {
						toast.error('浏览器语音朗读失败');
					}
				}
			}
			finish();
		};

		try {
			speechSynthesis.speak(utterance);
		} catch (error) {
			if (gen === generation) {
				cancelCurrentAudioWait = null;
				internalState.set({ id: null, status: 'idle' });
				toast.error(formatError(error, '浏览器语音朗读失败'));
			}
			finish();
		}
	});
};

const playSingleChunk = (
	audio: HTMLAudioElement,
	url: string,
	playbackRate: number,
	gen: number
): Promise<boolean> =>
	new Promise<boolean>((resolve, reject) => {
		if (gen !== generation) {
			resolve(false);
			return;
		}

		let settled = false;
		const done = (ok: boolean) => {
			if (settled) return;
			settled = true;
			clearAudioHandlers(audio);
			if (cancelCurrentAudioWait === cancel) {
				cancelCurrentAudioWait = null;
			}
			resolve(ok);
		};
		const fail = (err: unknown) => {
			if (settled) return;
			settled = true;
			clearAudioHandlers(audio);
			if (cancelCurrentAudioWait === cancel) {
				cancelCurrentAudioWait = null;
			}
			reject(err);
		};
		const cancel = () => done(false);
		cancelCurrentAudioWait = cancel;

		audio.muted = false;
		audio.src = url;
		audio.playbackRate = playbackRate;
		audio.onloadedmetadata = () => {
			if (gen === generation) {
				audio.playbackRate = playbackRate;
			}
		};
		audio.onended = () => done(true);
		audio.onerror = () => fail(new Error('音频播放失败'));

		try {
			const playPromise = audio.play();
			if (playPromise && typeof playPromise.then === 'function') {
				playPromise
					.then(() => {
						if (gen === generation) {
							audio.playbackRate = playbackRate;
						}
					})
					.catch((err) => {
						if (gen !== generation) {
							done(false);
							return;
						}
						fail(err);
					});
			}
		} catch (err) {
			if (gen !== generation) {
				done(false);
				return;
			}
			fail(err);
		}
	});

export const toggleSpeech = async (options: ToggleSpeechOptions): Promise<void> => {
	ensureGlobalListeners();

	const current = get(internalState);
	if (current.id === options.id && current.status !== 'idle') {
		stopSpeech();
		return;
	}

	const spokenText = prepareSpeechText(options.content ?? '');
	if (!spokenText) {
		if (!options.auto) {
			toast.info('没有可朗读的正文');
		}
		return;
	}

	// Stop any previously active message before starting this one.
	if (current.status !== 'idle') {
		stopSpeech();
	}

	const gen = ++generation;
	const currentConfig = get(config);
	const currentSettings = get(settings);
	const engine = options.engine ?? currentConfig?.audio?.tts?.engine ?? '';
	const isHermes = Boolean(currentConfig?.audio?.use_hermes_config) || engine === 'hermes';
	const playbackRate = normalizeRate(
		options.playbackRate ?? currentSettings?.audio?.tts?.playbackRate ?? 1
	);

	if (!isHermes && engine === '') {
		const voiceName = options.voice ?? resolveVoiceForStandalone('', options.model);
		internalState.set({ id: options.id, status: 'loading' });
		await playWebSpeech(options.id, gen, spokenText, voiceName, playbackRate, options.onEnded);
		return;
	}

	const chunks = splitSpeechChunks(spokenText);
	if (chunks.length === 0) {
		if (!options.auto) {
			toast.info('没有可朗读的正文');
		}
		return;
	}

	// Synchronously acquire & unlock the single shared <audio> inside the user click stack.
	const audio = getSharedAudio();
	if (!audio) {
		toast.error('当前浏览器不支持音频播放');
		return;
	}
	unlockSharedAudio(audio, gen);

	const controller = new AbortController();
	activeController = controller;
	internalState.set({ id: options.id, status: 'loading' });

	const token =
		options.token ?? (typeof localStorage !== 'undefined' ? (localStorage.token ?? '') : '');
	const speaker = isHermes ? '' : (options.voice ?? resolveVoiceForStandalone(engine, options.model));

	type ChunkEntry = {
		promise: Promise<string>;
		settled: boolean;
	};
	const chunkCache = new Map<number, ChunkEntry>();

	const fetchChunk = (index: number): ChunkEntry => {
		const existing = chunkCache.get(index);
		if (existing) return existing;

		const entry: ChunkEntry = {
			settled: false,
			promise: (async () => {
				const res = await synthesizeOpenAISpeech(
					token,
					speaker,
					chunks[index],
					undefined,
					controller.signal
				);
				if (gen !== generation || controller.signal.aborted) {
					return '';
				}
				const blob = await res.blob();
				if (gen !== generation || controller.signal.aborted) {
					return '';
				}
				const blobUrl = URL.createObjectURL(blob);
				activeBlobUrls.add(blobUrl);
				return blobUrl;
			})().finally(() => {
				entry.settled = true;
			})
		};

		// Attach a silent catch so background prefetch errors do not emit unhandledRejection
		// before the playback loop awaits this entry.
		entry.promise.catch(() => {});
		chunkCache.set(index, entry);
		return entry;
	};

	try {
		for (let i = 0; i < chunks.length; i++) {
			if (gen !== generation || controller.signal.aborted) {
				return;
			}

			const currentEntry = fetchChunk(i);
			if (!currentEntry.settled) {
				internalState.set({ id: options.id, status: 'loading' });
			}

			const url = await currentEntry.promise;
			if (gen !== generation || controller.signal.aborted || !url) {
				if (url) revokeBlobUrl(url);
				return;
			}

			// Prefetch at most ONE next chunk while chunk i is playing.
			if (i + 1 < chunks.length) {
				fetchChunk(i + 1);
			}

			internalState.set({ id: options.id, status: 'playing' });
			try {
				const finishedNaturally = await playSingleChunk(audio, url, playbackRate, gen);
				revokeBlobUrl(url);
				if (!finishedNaturally || gen !== generation) {
					return;
				}
			} catch (playErr) {
				revokeBlobUrl(url);
				if (gen !== generation) return;
				stopSpeech();
				if (isAutoplayBlockedError(playErr)) {
					toast.info(AUTOPLAY_BLOCKED_MSG);
				} else {
					toast.error(formatError(playErr, '语音播放失败'));
				}
				return;
			}
		}

		if (gen === generation) {
			stopSpeech();
			options.onEnded?.();
		}
	} catch (err) {
		if (gen !== generation || controller.signal.aborted || isAbortError(err)) {
			return;
		}
		stopSpeech();
		toast.error(formatError(err, '语音合成失败，请稍后重试'));
	}
};
