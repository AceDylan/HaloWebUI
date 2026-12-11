<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { createEventDispatcher, onMount, getContext, tick } from 'svelte';
	import type { Writable } from 'svelte/store';

	import { user, settings, config } from '$lib/stores';
	import { getVoices as _getVoices } from '$lib/apis/audio';

	import Switch from '$lib/components/common/Switch.svelte';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import { cloneSettingsSnapshot, isSettingsSnapshotEqual } from '$lib/utils/settings-dirty';
	const dispatch = createEventDispatcher();

	// Personal read-aloud preferences rendered inside /settings/audio. Speech-to-text has no
	// personal choices here: the chat has no microphone, and uploaded audio uses the global engine.
	const i18n = getContext<Writable<any>>('i18n');

	export let saveSettings: Function;

	let responseAutoPlayback = false;
	let nonLocalVoices = false;

	let voices: any[] = [];
	let voice = '';
	let storedDefaultVoice = '';

	// Per-model voice overrides ({ modelId: voiceName }): no control here any more, but the stored
	// map is read by the chat and written back as it was.
	let modelVoices: Record<string, string> = {};

	let playbackRate: string | number = '1';
	const speedOptions = [2, 1.75, 1.5, 1.25, 1, 0.75, 0.5];
	let canUseTTS = false;
	let initialSnapshot: ReturnType<typeof buildSnapshot> | null = null;

	export let isDirty = false;
	let lastDirtyState: boolean | null = null;

	$: canUseTTS = $user?.role === 'admin' || ($user?.permissions?.chat?.tts ?? true);
	$: isHermesMode =
		Boolean($config?.audio?.use_hermes_config) || $config?.audio?.tts?.engine === 'hermes';

	const getVoices = async () => {
		if (isHermesMode) {
			return;
		}
		if ($config?.audio?.tts?.engine === '') {
			const getVoicesLoop = setInterval(async () => {
				voices = await speechSynthesis.getVoices();

				if (voices.length > 0) {
					clearInterval(getVoicesLoop);
				}
			}, 100);
		} else {
			const res = await _getVoices(localStorage.token).catch((e) => {
				toast.error(formatError(e));
			});

			if (res) {
				voices = res.voices;
			}
		}
	};

	const normalizePlaybackRate = (value: string | number | null | undefined) => {
		const parsed = Number(value);
		return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
	};

	const buildUserPatch = () => {
		if (!canUseTTS) return null;

		// Clean modelVoices: remove empty values
		const cleanedModelVoices: Record<string, string> = {};
		for (const [k, v] of Object.entries(modelVoices)) {
			if (v && v.trim()) cleanedModelVoices[k] = v;
		}

		return {
			audio: {
				// The server deep-merges the patch: audio.stt is left as stored. engine is '' on
				// purpose: the browser Kokoro.js engine is gone, so an old choice falls back to the
				// default (the server's engine, else the browser's own voices).
				// Under Hermes mode, keep the previously stored voice / defaultVoice / modelVoices
				// untouched so switching back to standalone mode restores them.
				tts: {
					engine: '',
					playbackRate: normalizePlaybackRate(playbackRate),
					voice,
					defaultVoice: isHermesMode ? storedDefaultVoice : ($config?.audio?.tts?.voice ?? ''),
					nonLocalVoices: isHermesMode
						? $settings?.audio?.tts?.nonLocalVoices
						: $config?.audio?.tts?.engine === ''
							? nonLocalVoices
							: undefined,
					modelVoices: cleanedModelVoices
				}
			},
			responseAutoPlayback
		};
	};

	const buildSnapshot = (
		currentCanUseTTS: boolean,
		currentResponseAutoPlayback: boolean,
		currentPlaybackRate: string | number,
		currentVoice: string,
		currentNonLocalVoices: boolean,
		currentModelVoices: Record<string, string>
	) =>
		currentCanUseTTS
			? {
					responseAutoPlayback: currentResponseAutoPlayback,
					playbackRate: normalizePlaybackRate(currentPlaybackRate),
					voice: currentVoice,
					nonLocalVoices: currentNonLocalVoices,
					modelVoices: currentModelVoices
				}
			: null;

	// Audio lists load asynchronously; keep dirty tracking tied to real form values, not timing windows.
	const syncBaseline = () => {
		initialSnapshot = cloneSettingsSnapshot(
			buildSnapshot(
				canUseTTS,
				responseAutoPlayback,
				playbackRate,
				voice,
				nonLocalVoices,
				modelVoices
			)
		);
	};

	export const save = async () => {
		const patch = buildUserPatch();
		if (patch) {
			await saveSettings(patch);
		}

		await tick();
		syncBaseline();
		dispatch('save');
	};

	let snapshot: ReturnType<typeof buildSnapshot> = null;
	$: snapshot = buildSnapshot(
		canUseTTS,
		responseAutoPlayback,
		playbackRate,
		voice,
		nonLocalVoices,
		modelVoices
	);
	$: isDirty = !!(initialSnapshot && !isSettingsSnapshotEqual(snapshot, initialSnapshot));
	$: if (lastDirtyState !== isDirty) {
		lastDirtyState = isDirty;
		dispatch('dirtyChange', { value: isDirty });
	}

	onMount(async () => {
		playbackRate = String($settings.audio?.tts?.playbackRate ?? 1);
		responseAutoPlayback = $settings.responseAutoPlayback ?? false;
		storedDefaultVoice = $settings?.audio?.tts?.defaultVoice ?? '';

		if (isHermesMode) {
			voice = $settings?.audio?.tts?.voice ?? '';
		} else if ($settings?.audio?.tts?.defaultVoice === $config?.audio?.tts?.voice) {
			voice = $settings?.audio?.tts?.voice ?? $config?.audio?.tts?.voice ?? '';
		} else {
			voice = $config?.audio?.tts?.voice ?? '';
		}

		nonLocalVoices = $settings.audio?.tts?.nonLocalVoices ?? false;
		modelVoices = $settings?.audio?.tts?.modelVoices ?? {};

		syncBaseline();
		if (!isHermesMode) {
			await getVoices();
		}
		await tick();
	});

	export const reset = async () => {
		const next = cloneSettingsSnapshot(initialSnapshot);
		if (!next) return;

		responseAutoPlayback = next.responseAutoPlayback;
		playbackRate = String(next.playbackRate);
		voice = next.voice;
		nonLocalVoices = next.nonLocalVoices;
		modelVoices = next.modelVoices;

		await getVoices();
	};
</script>

<div class="space-y-3">
	{#if canUseTTS}
		<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
			{$i18n.t('TTS Settings')}
		</div>

		<div class="flex items-center justify-between glass-item px-4 py-3">
			<div class="text-sm font-medium">{$i18n.t('Auto-playback response')}</div>
			<Switch bind:state={responseAutoPlayback} />
		</div>

		<div class="glass-item px-4 py-3">
			<div class="flex items-center justify-between">
				<div class="text-sm font-medium">{$i18n.t('Speech Playback Speed')}</div>
				<HaloSelect
					className="w-fit"
					bind:value={playbackRate}
					options={speedOptions.map((s) => ({ value: String(s), label: `${s}x` }))}
				/>
			</div>
		</div>

		<!-- Voice Selection -->
		<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">
			{$i18n.t('Set Voice')}
		</div>

		{#if isHermesMode}
			<div class="glass-item p-4" data-personal-audio-hermes-note>
				<div class="text-sm font-medium text-gray-800 dark:text-gray-100">
					音色跟随 Hermes 配置
				</div>
				<p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
					在「全局设置」或宿主机 Hermes 中修改朗读音色后，网页端与其他渠道会同步生效。
				</p>
			</div>
		{:else if $config?.audio?.tts?.engine === ''}
			<div class="glass-item p-4">
				<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
					{$i18n.t('Voice')}
				</div>
				<div class="w-full max-w-[15rem]">
					<HaloSelect
						className="w-full"
						bind:value={voice}
						options={[
							{ value: '', label: $i18n.t('Default') },
							...voices
								.filter((v) => nonLocalVoices || v.localService === true)
								.map((v) => ({ value: v.name, label: v.name }))
						]}
					/>
				</div>
			</div>

			<div class="flex items-center justify-between glass-item px-4 py-3">
				<div class="text-sm font-medium">{$i18n.t('Allow non-local voices')}</div>
				<Switch bind:state={nonLocalVoices} />
			</div>
		{:else}
			<div class="glass-item p-4">
				<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
					{$i18n.t('Voice')}
				</div>
				<input
					list="voice-list"
					class="w-full py-2 px-3 text-sm dark:text-gray-300 glass-input"
					bind:value={voice}
					placeholder={$i18n.t('Select a voice')}
				/>
				<datalist id="voice-list">
					{#each voices as v}
						<option value={v.id}>{v.name}</option>
					{/each}
				</datalist>
			</div>
		{/if}
	{/if}
</div>
