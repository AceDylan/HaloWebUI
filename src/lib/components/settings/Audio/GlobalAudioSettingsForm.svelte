<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { createEventDispatcher, onMount, getContext, tick } from 'svelte';
	const dispatch = createEventDispatcher();

	import { getAuthenticatedBackendConfig } from '$lib/apis';
	import {
		getAudioConfig,
		updateAudioConfig,
		getModels as _getModels,
		getVoices as _getVoices
	} from '$lib/apis/audio';
	import { config } from '$lib/stores';

	import SensitiveInput from '$lib/components/common/SensitiveInput.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import HermesVoiceSettings from './HermesVoiceSettings.svelte';
	import { cloneSettingsSnapshot, isSettingsSnapshotEqual } from '$lib/utils/settings-dirty';

	import { TTS_RESPONSE_SPLIT } from '$lib/types';

	import type { Writable } from 'svelte/store';
	import type { i18n as i18nType } from 'i18next';

	// Global audio policy form rendered inside /settings/audio.
	const i18n = getContext<Writable<i18nType>>('i18n');

	// Audio
	let TTS_OPENAI_API_BASE_URL = '';
	let TTS_OPENAI_API_KEY = '';
	let TTS_API_KEY = '';
	let TTS_ENGINE = '';
	let TTS_MODEL = '';
	let TTS_VOICE = '';
	let TTS_SPLIT_ON: TTS_RESPONSE_SPLIT = TTS_RESPONSE_SPLIT.PUNCTUATION;
	let TTS_AZURE_SPEECH_REGION = '';
	let TTS_AZURE_SPEECH_OUTPUT_FORMAT = '';

	let STT_OPENAI_API_BASE_URL = '';
	let STT_OPENAI_API_KEY = '';
	let STT_ENGINE = '';
	let STT_MODEL = '';
	let STT_WHISPER_MODEL = '';
	let STT_AZURE_API_KEY = '';
	let STT_AZURE_REGION = '';
	let STT_AZURE_LOCALES = '';
	let STT_DEEPGRAM_API_KEY = '';

	let isSaving = false;
	let initialSnapshot = null;
	let isInitialized = false;
	let useHermesConfig = false;
	let initialUseHermesConfig: boolean | null = null;
	let hermesDirty = false;
	let hermesForm: { save?: () => Promise<boolean>; reset?: () => Promise<void> } | null = null;
	let standaloneListsLoaded = false;

	export let isDirty = false;
	let lastDirtyState: boolean | null = null;

	const buildSnapshot = (
		currentSTTOpenAIBaseUrl: string,
		currentSTTOpenAIKey: string,
		currentSTTEngine: string,
		currentSTTModel: string,
		currentSTTWhisperModel: string,
		currentSTTAzureApiKey: string,
		currentSTTAzureRegion: string,
		currentSTTAzureLocales: string,
		currentSTTDeepgramApiKey: string,
		currentTTSOpenAIBaseUrl: string,
		currentTTSOpenAIKey: string,
		currentTTSApiKey: string,
		currentTTSEngine: string,
		currentTTSModel: string,
		currentTTSVoice: string,
		currentTTSSplitOn: TTS_RESPONSE_SPLIT,
		currentTTSAzureSpeechRegion: string,
		currentTTSAzureSpeechOutputFormat: string
	) => ({
		stt: {
			STT_OPENAI_API_BASE_URL: currentSTTOpenAIBaseUrl,
			STT_OPENAI_API_KEY: currentSTTOpenAIKey,
			STT_ENGINE: currentSTTEngine,
			STT_MODEL: currentSTTModel,
			STT_WHISPER_MODEL: currentSTTWhisperModel,
			STT_AZURE_API_KEY: currentSTTAzureApiKey,
			STT_AZURE_REGION: currentSTTAzureRegion,
			STT_AZURE_LOCALES: currentSTTAzureLocales,
			STT_DEEPGRAM_API_KEY: currentSTTDeepgramApiKey
		},
		tts: {
			TTS_OPENAI_API_BASE_URL: currentTTSOpenAIBaseUrl,
			TTS_OPENAI_API_KEY: currentTTSOpenAIKey,
			TTS_API_KEY: currentTTSApiKey,
			TTS_ENGINE: currentTTSEngine,
			TTS_MODEL: currentTTSModel,
			TTS_VOICE: currentTTSVoice,
			TTS_SPLIT_ON: currentTTSSplitOn,
			TTS_AZURE_SPEECH_REGION: currentTTSAzureSpeechRegion,
			TTS_AZURE_SPEECH_OUTPUT_FORMAT: currentTTSAzureSpeechOutputFormat
		}
	});

	let snapshot = {
		stt: {
			STT_OPENAI_API_BASE_URL: '',
			STT_OPENAI_API_KEY: '',
			STT_ENGINE: '',
			STT_MODEL: '',
			STT_WHISPER_MODEL: '',
			STT_AZURE_API_KEY: '',
			STT_AZURE_REGION: '',
			STT_AZURE_LOCALES: '',
			STT_DEEPGRAM_API_KEY: ''
		},
		tts: {
			TTS_OPENAI_API_BASE_URL: '',
			TTS_OPENAI_API_KEY: '',
			TTS_API_KEY: '',
			TTS_ENGINE: '',
			TTS_MODEL: '',
			TTS_VOICE: '',
			TTS_SPLIT_ON: TTS_RESPONSE_SPLIT.PUNCTUATION,
			TTS_AZURE_SPEECH_REGION: '',
			TTS_AZURE_SPEECH_OUTPUT_FORMAT: ''
		}
	};
	$: snapshot = buildSnapshot(
		STT_OPENAI_API_BASE_URL,
		STT_OPENAI_API_KEY,
		STT_ENGINE,
		STT_MODEL,
		STT_WHISPER_MODEL,
		STT_AZURE_API_KEY,
		STT_AZURE_REGION,
		STT_AZURE_LOCALES,
		STT_DEEPGRAM_API_KEY,
		TTS_OPENAI_API_BASE_URL,
		TTS_OPENAI_API_KEY,
		TTS_API_KEY,
		TTS_ENGINE,
		TTS_MODEL,
		TTS_VOICE,
		TTS_SPLIT_ON,
		TTS_AZURE_SPEECH_REGION,
		TTS_AZURE_SPEECH_OUTPUT_FORMAT
	);
	$: dirtySections = initialSnapshot
		? {
				stt: !isSettingsSnapshotEqual(snapshot.stt, initialSnapshot.stt),
				tts: !isSettingsSnapshotEqual(snapshot.tts, initialSnapshot.tts)
			}
		: { stt: false, tts: false };
	$: modeDirty = initialUseHermesConfig !== null && useHermesConfig !== initialUseHermesConfig;
	$: standaloneDirty = !useHermesConfig && (dirtySections.stt || dirtySections.tts);
	$: isDirty = modeDirty || (useHermesConfig ? hermesDirty : standaloneDirty);
	$: if (!useHermesConfig) hermesDirty = false;
	$: if (lastDirtyState !== isDirty) {
		lastDirtyState = isDirty;
		dispatch('dirtyChange', { value: isDirty });
	}

	const normalizeText = (value: string | null | undefined) => value ?? '';

	// Audio config arrives asynchronously; lock the baseline to hydrated values, not a timeout window.
	const syncBaseline = () => {
		initialSnapshot = cloneSettingsSnapshot(
			buildSnapshot(
				STT_OPENAI_API_BASE_URL,
				STT_OPENAI_API_KEY,
				STT_ENGINE,
				STT_MODEL,
				STT_WHISPER_MODEL,
				STT_AZURE_API_KEY,
				STT_AZURE_REGION,
				STT_AZURE_LOCALES,
				STT_DEEPGRAM_API_KEY,
				TTS_OPENAI_API_BASE_URL,
				TTS_OPENAI_API_KEY,
				TTS_API_KEY,
				TTS_ENGINE,
				TTS_MODEL,
				TTS_VOICE,
				TTS_SPLIT_ON,
				TTS_AZURE_SPEECH_REGION,
				TTS_AZURE_SPEECH_OUTPUT_FORMAT
			)
		);
	};

	// eslint-disable-next-line no-undef
	let voices: SpeechSynthesisVoice[] = [];
	let models: Awaited<ReturnType<typeof _getModels>>['models'] = [];
	const MIMO_TTS_MODELS = [
		{ id: 'mimo-v2.5-tts', name: 'MiMo-V2.5-TTS' },
		{ id: 'mimo-v2-tts', name: 'MiMo-V2-TTS' }
	];
	const MIMO_TTS_VOICES = [
		{ id: 'mimo_default', name: 'MiMo Default' },
		{ id: 'default_zh', name: 'MiMo V2 Chinese Female' },
		{ id: 'default_en', name: 'MiMo V2 English Female' },
		{ id: '\u51b0\u7cd6', name: '\u51b0\u7cd6' },
		{ id: '\u8309\u8389', name: '\u8309\u8389' },
		{ id: '\u82cf\u6253', name: '\u82cf\u6253' },
		{ id: '\u767d\u6866', name: '\u767d\u6866' },
		{ id: 'Mia', name: 'Mia' },
		{ id: 'Chloe', name: 'Chloe' },
		{ id: 'Milo', name: 'Milo' },
		{ id: 'Dean', name: 'Dean' }
	];
	const MIMO_TTS_MODEL_OPTIONS = MIMO_TTS_MODELS.map((model) => ({
		value: model.id,
		label: model.name
	}));
	const MIMO_TTS_VOICE_OPTIONS = MIMO_TTS_VOICES.map((voice) => ({
		value: voice.id,
		label: voice.name,
		description: voice.id !== voice.name ? voice.id : undefined
	}));

	const applyTTSEngineDefaults = (engine: string) => {
		if (engine === 'openai') {
			TTS_VOICE = 'alloy';
			TTS_MODEL = 'tts-1';
		} else if (engine === 'mimo') {
			TTS_VOICE = 'mimo_default';
			TTS_MODEL = 'mimo-v2.5-tts';
		} else {
			TTS_VOICE = '';
			TTS_MODEL = '';
		}
	};

	const handleTTSEngineChange = async (engine: string) => {
		applyTTSEngineDefaults(engine);

		if (engine === '') {
			await getVoices();
			models = [];
		} else if (engine === 'mimo') {
			voices = MIMO_TTS_VOICES as any;
			models = MIMO_TTS_MODELS;
		} else {
			voices = [];
			models = [];
		}
	};

	const getModels = async () => {
		if (TTS_ENGINE === '') {
			models = [];
		} else if (TTS_ENGINE === 'mimo') {
			models = MIMO_TTS_MODELS;
		} else {
			const res = await _getModels(localStorage.token).catch((e) => {
				toast.error(formatError(e));
			});

			if (res) {
				models = res.models;
			}
		}
	};

	const getVoices = async () => {
		if (TTS_ENGINE === '') {
			const getVoicesLoop = setInterval(() => {
				voices = speechSynthesis.getVoices();

				// do your loop
				if (voices.length > 0) {
					clearInterval(getVoicesLoop);
					voices.sort((a, b) => a.name.localeCompare(b.name, $i18n.resolvedLanguage));
				}
			}, 100);
		} else if (TTS_ENGINE === 'mimo') {
			voices = MIMO_TTS_VOICES as any;
		} else {
			const res = await _getVoices(localStorage.token).catch((e) => {
				toast.error(formatError(e));
			});

			if (res) {
				console.log(res);
				voices = res.voices;
				voices.sort((a, b) => a.name.localeCompare(b.name, $i18n.resolvedLanguage));
			}
		}
	};

	const buildGlobalPatch = () => {
		return {
			use_hermes_config: useHermesConfig,
			tts: {
				OPENAI_API_BASE_URL: TTS_OPENAI_API_BASE_URL,
				OPENAI_API_KEY: TTS_OPENAI_API_KEY,
				API_KEY: TTS_API_KEY,
				ENGINE: TTS_ENGINE,
				MODEL: TTS_MODEL,
				VOICE: TTS_VOICE,
				SPLIT_ON: TTS_SPLIT_ON,
				AZURE_SPEECH_REGION: TTS_AZURE_SPEECH_REGION,
				AZURE_SPEECH_OUTPUT_FORMAT: TTS_AZURE_SPEECH_OUTPUT_FORMAT
			},
			stt: {
				OPENAI_API_BASE_URL: STT_OPENAI_API_BASE_URL,
				OPENAI_API_KEY: STT_OPENAI_API_KEY,
				ENGINE: STT_ENGINE,
				MODEL: STT_MODEL,
				WHISPER_MODEL: STT_WHISPER_MODEL,
				DEEPGRAM_API_KEY: STT_DEEPGRAM_API_KEY,
				AZURE_API_KEY: STT_AZURE_API_KEY,
				AZURE_REGION: STT_AZURE_REGION,
				AZURE_LOCALES: STT_AZURE_LOCALES
			}
		};
	};

	const selectAudioMode = async (nextHermes: boolean) => {
		if (useHermesConfig === nextHermes) return;
		useHermesConfig = nextHermes;
		if (!nextHermes && !standaloneListsLoaded) {
			standaloneListsLoaded = true;
			await Promise.all([getVoices(), getModels()]);
		}
	};

	const updateConfigHandler = async () => {
		if (isSaving) {
			return false;
		}

		isSaving = true;
		try {
			if (modeDirty || !useHermesConfig) {
				const res = await updateAudioConfig(localStorage.token, buildGlobalPatch());
				if (!res) return false;
				initialUseHermesConfig = useHermesConfig;
				await tick();
				syncBaseline();
			}

			if (useHermesConfig && hermesForm && hermesDirty) {
				const savedHermes = await hermesForm.save?.();
				if (savedHermes === false) return false;
			}

			config.set(await getAuthenticatedBackendConfig());
			return true;
		} finally {
			isSaving = false;
		}
	};

	export const save = async () => {
		return await updateConfigHandler();
	};

	onMount(async () => {
		const res = await getAudioConfig(localStorage.token);

		if (res) {
			useHermesConfig = Boolean(res.use_hermes_config);
			initialUseHermesConfig = useHermesConfig;
			TTS_OPENAI_API_BASE_URL = normalizeText(res.tts.OPENAI_API_BASE_URL);
			TTS_OPENAI_API_KEY = normalizeText(res.tts.OPENAI_API_KEY);
			TTS_API_KEY = normalizeText(res.tts.API_KEY);

			TTS_ENGINE = normalizeText(res.tts.ENGINE);
			TTS_MODEL = normalizeText(res.tts.MODEL);
			TTS_VOICE = normalizeText(res.tts.VOICE);

			TTS_SPLIT_ON = res.tts.SPLIT_ON || TTS_RESPONSE_SPLIT.PUNCTUATION;

			TTS_AZURE_SPEECH_OUTPUT_FORMAT = normalizeText(res.tts.AZURE_SPEECH_OUTPUT_FORMAT);
			TTS_AZURE_SPEECH_REGION = normalizeText(res.tts.AZURE_SPEECH_REGION);

			STT_OPENAI_API_BASE_URL = normalizeText(res.stt.OPENAI_API_BASE_URL);
			STT_OPENAI_API_KEY = normalizeText(res.stt.OPENAI_API_KEY);

			STT_ENGINE = normalizeText(res.stt.ENGINE);
			STT_MODEL = normalizeText(res.stt.MODEL);
			STT_WHISPER_MODEL = normalizeText(res.stt.WHISPER_MODEL);
			STT_AZURE_API_KEY = normalizeText(res.stt.AZURE_API_KEY);
			STT_AZURE_REGION = normalizeText(res.stt.AZURE_REGION);
			STT_AZURE_LOCALES = normalizeText(res.stt.AZURE_LOCALES);
			STT_DEEPGRAM_API_KEY = normalizeText(res.stt.DEEPGRAM_API_KEY);
		}

		syncBaseline();
		isInitialized = true;
		if (!useHermesConfig) {
			standaloneListsLoaded = true;
			await Promise.all([getVoices(), getModels()]);
		}
		await tick();
	});

	const resetSectionChanges = (section: 'stt' | 'tts') => {
		if (!initialSnapshot) return;
		const next = cloneSettingsSnapshot(initialSnapshot[section]);

		if (section === 'stt') {
			STT_OPENAI_API_BASE_URL = next.STT_OPENAI_API_BASE_URL;
			STT_OPENAI_API_KEY = next.STT_OPENAI_API_KEY;
			STT_ENGINE = next.STT_ENGINE;
			STT_MODEL = next.STT_MODEL;
			STT_WHISPER_MODEL = next.STT_WHISPER_MODEL;
			STT_AZURE_API_KEY = next.STT_AZURE_API_KEY;
			STT_AZURE_REGION = next.STT_AZURE_REGION;
			STT_AZURE_LOCALES = next.STT_AZURE_LOCALES;
			STT_DEEPGRAM_API_KEY = next.STT_DEEPGRAM_API_KEY;
			return;
		}

		TTS_OPENAI_API_BASE_URL = next.TTS_OPENAI_API_BASE_URL;
		TTS_OPENAI_API_KEY = next.TTS_OPENAI_API_KEY;
		TTS_API_KEY = next.TTS_API_KEY;
		TTS_ENGINE = next.TTS_ENGINE;
		TTS_MODEL = next.TTS_MODEL;
		TTS_VOICE = next.TTS_VOICE;
		TTS_SPLIT_ON = next.TTS_SPLIT_ON;
		TTS_AZURE_SPEECH_REGION = next.TTS_AZURE_SPEECH_REGION;
		TTS_AZURE_SPEECH_OUTPUT_FORMAT = next.TTS_AZURE_SPEECH_OUTPUT_FORMAT;
	};

	export const reset = async () => {
		if (initialUseHermesConfig !== null) {
			useHermesConfig = initialUseHermesConfig;
		}
		resetSectionChanges('stt');
		resetSectionChanges('tts');
		await hermesForm?.reset?.();
		if (!useHermesConfig) {
			await getVoices();
			await getModels();
		}
	};
</script>

{#if !isInitialized}
	<div class="glass-item flex items-center gap-3 px-4 py-3 text-sm text-gray-500 dark:text-gray-400">
		<Spinner className="size-4" />
		<span>{$i18n.t('Loading audio settings...')}</span>
	</div>
{:else}
	<div class="space-y-4">
		<!-- Voice configuration source -->
		<div class="space-y-2">
			<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
				语音配置来源
			</div>
			<div class="grid grid-cols-1 min-[600px]:grid-cols-2 gap-2.5">
				<button
					type="button"
					aria-pressed={useHermesConfig}
					data-audio-mode="hermes"
					class="glass-item p-3.5 text-left transition border {useHermesConfig
						? 'border-primary-500/60 bg-primary-500/[0.08]'
						: 'border-transparent hover:border-gray-300/60 dark:hover:border-gray-700/80'}"
					on:click={() => selectAudioMode(true)}
				>
					<div class="text-sm font-medium text-gray-900 dark:text-gray-100">
						复用 Hermes 配置
					</div>
					<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
						与宿主机 Hermes 共用同一份识别与朗读配置，两边修改即时生效
					</p>
				</button>

				<button
					type="button"
					aria-pressed={!useHermesConfig}
					data-audio-mode="standalone"
					class="glass-item p-3.5 text-left transition border {!useHermesConfig
						? 'border-primary-500/60 bg-primary-500/[0.08]'
						: 'border-transparent hover:border-gray-300/60 dark:hover:border-gray-700/80'}"
					on:click={() => selectAudioMode(false)}
				>
					<div class="text-sm font-medium text-gray-900 dark:text-gray-100">
						HaloWebUI 独立配置
					</div>
					<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
						仅在 HaloWebUI 内独立配置语音引擎，不读写宿主机 Hermes
					</p>
				</button>
			</div>
		</div>

		{#if useHermesConfig}
			<HermesVoiceSettings
				bind:this={hermesForm}
				parentDirty={modeDirty}
				on:dirtyChange={(event) => {
					hermesDirty = !!event.detail?.value;
				}}
			/>
		{:else}
			<div class="space-y-3">
		<!-- STT -->
		<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
			{$i18n.t('STT Settings')}
		</div>

		<div class="glass-item px-4 py-3">
			<div class="flex items-center justify-between">
				<div class="text-sm font-medium">{$i18n.t('Speech-to-Text Engine')}</div>
				<HaloSelect
					bind:value={STT_ENGINE}
					placeholder="Select an engine"
					options={[
						{ value: 'openai', label: 'OpenAI' },
						{ value: 'web', label: $i18n.t('Web API') },
						{ value: 'deepgram', label: 'Deepgram' },
						{ value: 'azure', label: 'Azure AI Speech' }
					]}
					className="w-fit"
				/>
			</div>
		</div>

		{#if STT_ENGINE === 'openai'}
			<div class="space-y-3">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
					{$i18n.t('Engine Credentials')}
				</div>
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Base URL')}</div>
						<input class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" placeholder={$i18n.t('Enter API Base URL')} bind:value={STT_OPENAI_API_BASE_URL} required />
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Key')}</div>
						<SensitiveInput placeholder={$i18n.t('Enter API Key')} bind:value={STT_OPENAI_API_KEY} />
					</div>
				</div>
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('STT Model')}</div>
					<input list="model-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={STT_MODEL} placeholder="Select a model" />
					<datalist id="model-list"><option value="whisper-1" /></datalist>
				</div>
			</div>
		{:else if STT_ENGINE === 'deepgram'}
			<div class="space-y-3">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
					{$i18n.t('Engine Credentials')}
				</div>
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Key')}</div>
					<SensitiveInput placeholder={$i18n.t('Enter Deepgram API Key')} bind:value={STT_DEEPGRAM_API_KEY} />
				</div>
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('STT Model')}</div>
					<input class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={STT_MODEL} placeholder="Select a model (optional)" />
					<div class="mt-1.5 text-xs text-gray-400 dark:text-gray-500">
						{$i18n.t('Leave model field empty to use the default model.')}
						<a class="hover:underline dark:text-gray-200 text-gray-800" href="https://developers.deepgram.com/docs/models" target="_blank">{$i18n.t('Click here to see available models.')}</a>
					</div>
				</div>
			</div>
		{:else if STT_ENGINE === 'azure'}
			<div class="space-y-3">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
					{$i18n.t('Engine Credentials')}
				</div>
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Key')}</div>
						<SensitiveInput placeholder={$i18n.t('Enter Azure API Key')} bind:value={STT_AZURE_API_KEY} required />
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('Azure Region')}</div>
						<input class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" placeholder={$i18n.t('Enter Azure Region')} bind:value={STT_AZURE_REGION} required />
					</div>
				</div>
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('Language Locales')}</div>
					<input class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={STT_AZURE_LOCALES} placeholder={$i18n.t('e.g., en-US,ja-JP (leave blank for auto-detect)')} />
				</div>
			</div>
		{/if}

		<!-- TTS -->
		<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
			{$i18n.t('TTS Settings')}
		</div>

		<div class="glass-item px-4 py-3">
			<div class="flex items-center justify-between">
				<div class="text-sm font-medium">{$i18n.t('Text-to-Speech Engine')}</div>
				<HaloSelect
					bind:value={TTS_ENGINE}
					placeholder="Select a mode"
					options={[
						{ value: '', label: $i18n.t('Web API') },
						{ value: 'transformers', label: `${$i18n.t('Transformers')} (${$i18n.t('Local')})` },
						{ value: 'openai', label: $i18n.t('OpenAI') },
						{ value: 'mimo', label: 'Xiaomi MiMo' },
						{ value: 'elevenlabs', label: $i18n.t('ElevenLabs') },
						{ value: 'azure', label: $i18n.t('Azure AI Speech') }
					]}
					className="w-fit"
					on:change={async (e) => {
						await handleTTSEngineChange(e.detail.value);
					}}
				/>
			</div>
		</div>

		{#if TTS_ENGINE === 'openai'}
			<div class="space-y-3">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">{$i18n.t('Engine Credentials')}</div>
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Base URL')}</div>
						<input class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" placeholder={$i18n.t('Enter API Base URL')} bind:value={TTS_OPENAI_API_BASE_URL} required />
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Key')}</div>
						<SensitiveInput placeholder={$i18n.t('Enter API Key')} bind:value={TTS_OPENAI_API_KEY} />
					</div>
				</div>
			</div>
		{:else if TTS_ENGINE === 'elevenlabs'}
			<div class="space-y-3">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">{$i18n.t('Engine Credentials')}</div>
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Key')}</div>
					<SensitiveInput placeholder={$i18n.t('Enter ElevenLabs API Key')} bind:value={TTS_API_KEY} />
				</div>
			</div>
		{:else if TTS_ENGINE === 'mimo'}
			<div class="space-y-3">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">{$i18n.t('Engine Credentials')}</div>
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Key')}</div>
					<SensitiveInput placeholder="Enter Xiaomi MiMo API Key" bind:value={TTS_API_KEY} />
				</div>
			</div>
		{:else if TTS_ENGINE === 'azure'}
			<div class="space-y-3">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">{$i18n.t('Engine Credentials')}</div>
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('API Key')}</div>
						<SensitiveInput placeholder={$i18n.t('Enter Azure API Key')} bind:value={TTS_API_KEY} />
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('Azure Region')}</div>
						<input class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" placeholder={$i18n.t('Enter Azure Region')} bind:value={TTS_AZURE_SPEECH_REGION} required />
					</div>
				</div>
			</div>
		{/if}

		<!-- Voice & Model -->
		<div class="space-y-3">
			<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">{$i18n.t('Voice & Model')}</div>

			{#if TTS_ENGINE === ''}
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Voice')}</div>
					<div class="w-full max-w-[15rem]">
						<HaloSelect bind:value={TTS_VOICE} placeholder={$i18n.t('Default')} options={[{ value: '', label: $i18n.t('Default') }, ...voices.map((voice) => ({ value: voice.voiceURI, label: voice.name }))]} className="w-full" />
					</div>
				</div>
			{:else if TTS_ENGINE === 'transformers'}
				<div class="glass-item p-4">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Model')}</div>
					<input list="model-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={TTS_MODEL} placeholder="CMU ARCTIC speaker embedding name" />
					<datalist id="model-list"><option value="tts-1" /></datalist>
					<div class="mt-1.5 text-xs text-gray-400 dark:text-gray-500">
						{$i18n.t(`Open WebUI uses SpeechT5 and CMU Arctic speaker embeddings.`)}
						To learn more about SpeechT5, <a class="hover:underline dark:text-gray-200 text-gray-800" href="https://github.com/microsoft/SpeechT5" target="_blank">{$i18n.t(`click here`, { name: 'SpeechT5' })}.</a>
						To see the available CMU Arctic speaker embeddings, <a class="hover:underline dark:text-gray-200 text-gray-800" href="https://huggingface.co/datasets/Matthijs/cmu-arctic-xvectors" target="_blank">{$i18n.t(`click here`)}.</a>
					</div>
				</div>
			{:else if TTS_ENGINE === 'openai'}
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Voice')}</div>
						<input list="voice-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={TTS_VOICE} placeholder="Select a voice" />
						<datalist id="voice-list">{#each voices as voice}<option value={voice.id}>{voice.name}</option>{/each}</datalist>
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Model')}</div>
						<input list="tts-model-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={TTS_MODEL} placeholder="Select a model" />
						<datalist id="tts-model-list">{#each models as model}<option value={model.id} />{/each}</datalist>
					</div>
				</div>
			{:else if TTS_ENGINE === 'elevenlabs'}
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Voice')}</div>
						<input list="voice-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={TTS_VOICE} placeholder="Select a voice" />
						<datalist id="voice-list">{#each voices as voice}<option value={voice.id}>{voice.name}</option>{/each}</datalist>
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Model')}</div>
						<input list="tts-model-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={TTS_MODEL} placeholder="Select a model" />
						<datalist id="tts-model-list">{#each models as model}<option value={model.id} />{/each}</datalist>
					</div>
				</div>
			{:else if TTS_ENGINE === 'mimo'}
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Voice')}</div>
						<HaloSelect
							bind:value={TTS_VOICE}
							placeholder="Select a voice"
							options={MIMO_TTS_VOICE_OPTIONS}
							className="w-full"
							contentAlign="start"
						/>
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Model')}</div>
						<HaloSelect
							bind:value={TTS_MODEL}
							placeholder="Select a model"
							options={MIMO_TTS_MODEL_OPTIONS}
							className="w-full"
							contentAlign="start"
						/>
					</div>
				</div>
			{:else if TTS_ENGINE === 'azure'}
				<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('TTS Voice')}</div>
						<input list="voice-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={TTS_VOICE} placeholder="Select a voice" />
						<datalist id="voice-list">{#each voices as voice}<option value={voice.id}>{voice.name}</option>{/each}</datalist>
					</div>
					<div class="glass-item p-4">
						<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
							{$i18n.t('Output format')}
							<a href="https://learn.microsoft.com/en-us/azure/ai-services/speech-service/rest-text-to-speech?tabs=streaming#audio-outputs" target="_blank"><small class="ml-1 text-gray-400 hover:underline">{$i18n.t('Available list')}</small></a>
						</div>
						<input list="tts-model-list" class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input" bind:value={TTS_AZURE_SPEECH_OUTPUT_FORMAT} placeholder="Select a output format" />
					</div>
				</div>
			{/if}
		</div>

		<!-- Response Splitting -->
		<div class="glass-item px-4 py-3">
			<div class="flex items-center justify-between">
				<div class="text-sm font-medium">{$i18n.t('Response splitting')}</div>
				<HaloSelect bind:value={TTS_SPLIT_ON} options={Object.values(TTS_RESPONSE_SPLIT).map((split) => ({ value: split, label: $i18n.t(split.charAt(0).toUpperCase() + split.slice(1)) }))} className="w-fit" />
			</div>
		</div>
		<div class="text-xs text-gray-400 dark:text-gray-500 pl-1">
			{$i18n.t("Control how message text is split for TTS requests. 'Punctuation' splits into sentences, 'paragraphs' splits into paragraphs, and 'none' keeps the message as a single string.")}
		</div>
			</div>
		{/if}
	</div>
{/if}
