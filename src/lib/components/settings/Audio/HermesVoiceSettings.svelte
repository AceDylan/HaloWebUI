<script lang="ts">
	import { createEventDispatcher, onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { getAuthenticatedBackendConfig } from '$lib/apis';
	import {
		AudioApiError,
		getHermesVoiceConfig,
		updateHermesVoiceConfig,
		type HermesVoiceConfig,
		type HermesVoiceConfigPatch,
		type HermesVoiceProviderConfig,
		type HermesVoiceProviderPatch
	} from '$lib/apis/audio';
	import { config } from '$lib/stores';
	import { formatError } from '$lib/utils/format-error';
	import { speechState, stopSpeech, toggleSpeech } from '$lib/utils/speech-player';
	import SensitiveInput from '$lib/components/common/SensitiveInput.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import Switch from '$lib/components/common/Switch.svelte';

	const dispatch = createEventDispatcher<{ dirtyChange: { value: boolean } }>();

	export let parentDirty = false;
	export let isDirty = false;

	const PREVIEW_SPEECH_ID = 'hermes-voice-settings-preview';
	const PREVIEW_TEXT = '你好，这是当前 Hermes 语音配置的试听效果。';

	type ProviderDraft = {
		model: string;
		voice: string;
		base_url: string;
		api_key: string;
	};

	let loading = true;
	let refreshingConflict = false;
	let loadError = '';
	let conflictError = '';
	let serverConfig: HermesVoiceConfig | null = null;

	let sttEnabled = true;
	let sttProvider = '';
	let sttFallbacks: string[] = [];
	let sttLanguage = '';
	let sttProviders: Record<string, ProviderDraft> = {};

	let ttsProvider = '';
	let ttsFallbacks: string[] = [];
	let ttsProviders: Record<string, ProviderDraft> = {};

	let lastDirty: boolean | null = null;

	const buildProviderDrafts = (
		providers: Record<string, HermesVoiceProviderConfig>
	): Record<string, ProviderDraft> => {
		const drafts: Record<string, ProviderDraft> = {};
		for (const [name, info] of Object.entries(providers)) {
			drafts[name] = {
				model: info.model ?? '',
				voice: info.voice ?? '',
				base_url: info.base_url ?? '',
				api_key: ''
			};
		}
		return drafts;
	};

	const hydrate = (data: HermesVoiceConfig) => {
		serverConfig = data;
		sttEnabled = Boolean(data.stt.enabled);
		sttProvider = data.stt.provider ?? '';
		sttFallbacks = [...(data.stt.fallback_providers ?? [])];
		sttLanguage = data.stt.language ?? '';
		sttProviders = buildProviderDrafts(data.stt.providers ?? {});

		ttsProvider = data.tts.provider ?? '';
		ttsFallbacks = [...(data.tts.fallback_providers ?? [])];
		ttsProviders = buildProviderDrafts(data.tts.providers ?? {});
		conflictError = '';
	};

	const applyPendingEdits = (patch: HermesVoiceConfigPatch, data: HermesVoiceConfig) => {
		if (patch.stt) {
			if (patch.stt.enabled !== undefined) {
				sttEnabled = patch.stt.enabled;
			}
			if (
				patch.stt.provider !== undefined &&
				(patch.stt.provider === '' || Boolean(data.stt.providers?.[patch.stt.provider]))
			) {
				sttProvider = patch.stt.provider;
				sttFallbacks = sttFallbacks.filter((name) => name !== sttProvider);
			}
			if (patch.stt.fallback_providers !== undefined) {
				sttFallbacks = patch.stt.fallback_providers.filter(
					(name) => Boolean(data.stt.providers?.[name]) && name !== sttProvider
				);
			}
			if (patch.stt.language !== undefined) {
				sttLanguage = patch.stt.language;
			}
			if (patch.stt.providers) {
				for (const [name, providerPatch] of Object.entries(patch.stt.providers)) {
					const freshInfo = data.stt.providers?.[name];
					const draft = sttProviders[name];
					if (!freshInfo || !draft) continue;
					for (const field of ['model', 'voice', 'base_url', 'api_key'] as const) {
						const nextVal = providerPatch[field];
						if (nextVal !== undefined && freshInfo.editable.includes(field)) {
							draft[field] = nextVal;
						}
					}
				}
				sttProviders = { ...sttProviders };
			}
		}

		if (patch.tts) {
			if (patch.tts.provider !== undefined && Boolean(data.tts.providers?.[patch.tts.provider])) {
				ttsProvider = patch.tts.provider;
				ttsFallbacks = ttsFallbacks.filter((name) => name !== ttsProvider);
			}
			if (patch.tts.fallback_providers !== undefined) {
				ttsFallbacks = patch.tts.fallback_providers.filter(
					(name) => Boolean(data.tts.providers?.[name]) && name !== ttsProvider
				);
			}
			if (patch.tts.providers) {
				for (const [name, providerPatch] of Object.entries(patch.tts.providers)) {
					const freshInfo = data.tts.providers?.[name];
					const draft = ttsProviders[name];
					if (!freshInfo || !draft) continue;
					for (const field of ['model', 'voice', 'base_url', 'api_key'] as const) {
						const nextVal = providerPatch[field];
						if (nextVal !== undefined && freshInfo.editable.includes(field)) {
							draft[field] = nextVal;
						}
					}
				}
				ttsProviders = { ...ttsProviders };
			}
		}
	};

	export const reload = async (options?: { preserveEdits?: boolean }) => {
		const preserveEdits = Boolean(options?.preserveEdits && serverConfig);
		const pendingEdits = preserveEdits ? buildPatch() : null;
		if (preserveEdits) {
			refreshingConflict = true;
		} else {
			loading = true;
			loadError = '';
		}
		try {
			const data = await getHermesVoiceConfig(localStorage.token);
			hydrate(data);
			if (pendingEdits) {
				applyPendingEdits(pendingEdits, data);
			}
		} catch (err) {
			const message = formatError(err, '读取 Hermes 语音配置失败');
			if (preserveEdits) {
				toast.error(message);
			} else {
				loadError = message;
			}
		} finally {
			if (preserveEdits) {
				refreshingConflict = false;
			} else {
				loading = false;
			}
		}
	};

	const arraysEqual = (a: string[], b: string[]) =>
		a.length === b.length && a.every((item, idx) => item === b[idx]);

	const diffProviders = (
		serverMap: Record<string, HermesVoiceProviderConfig>,
		draftMap: Record<string, ProviderDraft>
	): Record<string, HermesVoiceProviderPatch> => {
		const changes: Record<string, HermesVoiceProviderPatch> = {};
		for (const [name, serverProvider] of Object.entries(serverMap)) {
			const draft = draftMap[name];
			if (!draft) continue;
			const patch: HermesVoiceProviderPatch = {};
			for (const field of serverProvider.editable) {
				if (field === 'api_key') {
					const trimmed = draft.api_key.trim();
					if (trimmed) {
						patch.api_key = trimmed;
					}
				} else if (field === 'model' || field === 'voice' || field === 'base_url') {
					const currentVal = (draft[field] ?? '').trim();
					const originalVal = (serverProvider[field] ?? '').trim();
					if (currentVal !== originalVal) {
						patch[field] = currentVal;
					}
				}
			}
			if (Object.keys(patch).length > 0) {
				changes[name] = patch;
			}
		}
		return changes;
	};

	const buildPatch = (): HermesVoiceConfigPatch | null => {
		if (!serverConfig) return null;
		const patch: HermesVoiceConfigPatch = { revision: serverConfig.revision };

		const sttPatch: NonNullable<HermesVoiceConfigPatch['stt']> = {};
		if (sttEnabled !== Boolean(serverConfig.stt.enabled)) {
			sttPatch.enabled = sttEnabled;
		}
		if (sttProvider !== (serverConfig.stt.provider ?? '')) {
			sttPatch.provider = sttProvider;
		}
		const cleanSttFallbacks = sttFallbacks.filter((name) => name !== sttProvider);
		if (!arraysEqual(cleanSttFallbacks, serverConfig.stt.fallback_providers ?? [])) {
			sttPatch.fallback_providers = cleanSttFallbacks;
		}
		if (sttLanguage.trim() !== (serverConfig.stt.language ?? '').trim()) {
			sttPatch.language = sttLanguage.trim();
		}
		const sttProviderPatch = diffProviders(serverConfig.stt.providers ?? {}, sttProviders);
		if (Object.keys(sttProviderPatch).length > 0) {
			sttPatch.providers = sttProviderPatch;
		}
		if (Object.keys(sttPatch).length > 0) {
			patch.stt = sttPatch;
		}

		const ttsPatch: NonNullable<HermesVoiceConfigPatch['tts']> = {};
		if (ttsProvider !== (serverConfig.tts.provider ?? '')) {
			ttsPatch.provider = ttsProvider;
		}
		const cleanTtsFallbacks = ttsFallbacks.filter((name) => name !== ttsProvider);
		if (!arraysEqual(cleanTtsFallbacks, serverConfig.tts.fallback_providers ?? [])) {
			ttsPatch.fallback_providers = cleanTtsFallbacks;
		}
		const ttsProviderPatch = diffProviders(serverConfig.tts.providers ?? {}, ttsProviders);
		if (Object.keys(ttsProviderPatch).length > 0) {
			ttsPatch.providers = ttsProviderPatch;
		}
		if (Object.keys(ttsPatch).length > 0) {
			patch.tts = ttsPatch;
		}

		return patch;
	};

	$: currentPatch =
		serverConfig &&
		(sttEnabled || !sttEnabled) &&
		(sttProvider || !sttProvider) &&
		sttFallbacks &&
		(sttLanguage || !sttLanguage) &&
		sttProviders &&
		(ttsProvider || !ttsProvider) &&
		ttsFallbacks &&
		ttsProviders
			? buildPatch()
			: null;

	$: isDirty = Boolean(currentPatch && (currentPatch.stt || currentPatch.tts));
	$: if (lastDirty !== isDirty) {
		lastDirty = isDirty;
		dispatch('dirtyChange', { value: isDirty });
	}

	const isProviderSelectable = (
		info: HermesVoiceProviderConfig,
		draft: ProviderDraft | undefined
	): boolean => info.available || Boolean(info.editable.includes('api_key') && draft?.api_key.trim());

	const toggleFallback = (section: 'stt' | 'tts', name: string) => {
		if (section === 'stt') {
			sttFallbacks = sttFallbacks.includes(name)
				? sttFallbacks.filter((item) => item !== name)
				: [...sttFallbacks, name];
		} else {
			ttsFallbacks = ttsFallbacks.includes(name)
				? ttsFallbacks.filter((item) => item !== name)
				: [...ttsFallbacks, name];
		}
	};

	const visibleProviders = (
		primary: string,
		fallbacks: string[],
		all: Record<string, HermesVoiceProviderConfig>
	): string[] => {
		const ordered: string[] = [];
		const push = (name: string) => {
			if (name && all[name] && !ordered.includes(name)) ordered.push(name);
		};
		push(primary);
		for (const fb of fallbacks) push(fb);
		for (const [name, info] of Object.entries(all)) {
			if (info.editable.includes('api_key')) push(name);
		}
		return ordered;
	};

	$: sttProviderNames = serverConfig ? Object.keys(serverConfig.stt.providers ?? {}) : [];
	$: ttsProviderNames = serverConfig ? Object.keys(serverConfig.tts.providers ?? {}) : [];
	$: sttDetailNames = serverConfig
		? visibleProviders(sttProvider, sttFallbacks, serverConfig.stt.providers ?? {})
		: [];
	$: ttsDetailNames = serverConfig
		? visibleProviders(ttsProvider, ttsFallbacks, serverConfig.tts.providers ?? {})
		: [];

	$: previewStatus = $speechState.id === PREVIEW_SPEECH_ID ? $speechState.status : 'idle';
	$: previewBlockedByDirty = isDirty || parentDirty;

	const handlePreview = () => {
		if (previewBlockedByDirty) {
			toast.info('请先保存配置后再试听');
			return;
		}
		void toggleSpeech({
			id: PREVIEW_SPEECH_ID,
			content: PREVIEW_TEXT
		});
	};

	export const save = async (): Promise<boolean> => {
		if (!serverConfig) return false;
		const patch = buildPatch();
		if (!patch || (!patch.stt && !patch.tts)) {
			return true;
		}
		try {
			const updated = await updateHermesVoiceConfig(localStorage.token, patch);
			hydrate(updated);
			try {
				config.set(await getAuthenticatedBackendConfig());
			} catch {
				/* config refresh is best-effort after a confirmed save */
			}
			return true;
		} catch (err) {
			if (err instanceof AudioApiError && err.status === 409) {
				conflictError = 'Hermes 的语音配置刚被改过，已为你保留输入，请刷新后再保存';
				throw new AudioApiError(conflictError, { status: 409 });
			}
			throw err;
		}
	};

	export const reset = async () => {
		if (serverConfig) {
			hydrate(serverConfig);
		}
	};

	onMount(() => {
		void reload();
	});

	onDestroy(() => {
		stopSpeech(PREVIEW_SPEECH_ID);
	});
</script>

{#if loading}
	<div class="glass-item flex items-center gap-3 px-4 py-3 text-sm text-gray-500 dark:text-gray-400">
		<Spinner className="size-4" />
		<span>正在读取 Hermes 语音配置…</span>
	</div>
{:else if loadError}
	<div
		class="glass-item border border-red-500/25 bg-red-500/[0.06] px-4 py-3.5 space-y-2.5"
		role="alert"
		data-hermes-voice-error
	>
		<div class="text-sm font-medium text-red-700 dark:text-red-300">读取 Hermes 语音配置失败</div>
		<p class="text-xs text-red-600/90 dark:text-red-300/90">{loadError}</p>
		<button
			type="button"
			class="rounded-xl bg-red-600/10 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-600/20 dark:text-red-200 transition"
			data-hermes-voice-retry
			on:click={() => reload()}
		>
			重试
		</button>
	</div>
{:else if serverConfig}
	<div class="space-y-4" data-hermes-voice-settings>
		{#if conflictError}
			<div
				class="glass-item border border-amber-500/35 bg-amber-500/[0.08] px-4 py-3 flex flex-wrap items-center justify-between gap-2"
				role="alert"
				data-hermes-voice-conflict
			>
				<span class="text-xs text-amber-800 dark:text-amber-200">{conflictError}</span>
				<button
					type="button"
					disabled={refreshingConflict}
					class="rounded-xl bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-100 hover:bg-amber-500/30 disabled:opacity-60 transition"
					data-hermes-voice-refresh
					on:click={() => reload({ preserveEdits: true })}
				>
					{refreshingConflict ? '正在刷新…' : '刷新配置'}
				</button>
			</div>
		{/if}

		<div class="text-xs text-gray-500 dark:text-gray-400 pl-1">
			直接读写宿主机 Hermes 的语音配置与密钥，保存后网页端与 Telegram / QQ / CLI 均即时生效。
		</div>

		<!-- STT -->
		<div class="space-y-3">
			<div class="text-sm font-medium text-gray-500 dark:text-gray-400 pl-1">语音识别（STT）</div>

			<div class="glass-item flex items-center justify-between px-4 py-3">
				<div>
					<div class="text-sm font-medium">启用语音识别</div>
					<div class="text-xs text-gray-400 dark:text-gray-500">
						关闭后网页语音输入与音频附件转写将暂停使用 Hermes 识别
					</div>
				</div>
				<Switch bind:state={sttEnabled} ariaLabel="启用语音识别" />
			</div>

			<div class="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
				<div class="glass-item p-4">
					<label
						for="hermes-stt-provider"
						class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5"
					>
						主识别引擎
					</label>
					<select
						id="hermes-stt-provider"
						bind:value={sttProvider}
						class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
					>
						<option value="">自动选择</option>
						{#each sttProviderNames as name}
							{@const info = serverConfig.stt.providers[name]}
							{@const selectable = isProviderSelectable(info, sttProviders[name])}
							<option value={name} disabled={!selectable}>
								{name}{info.kind === 'command' ? '（命令型）' : ''}{!selectable
									? `（不可用：${info.unavailable_reason || '未就绪'}）`
									: ''}
							</option>
						{/each}
					</select>
				</div>

				<div class="glass-item p-4">
					<label
						for="hermes-stt-language"
						class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5"
					>
						识别语言
					</label>
					<input
						id="hermes-stt-language"
						type="text"
						class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
						bind:value={sttLanguage}
						placeholder="留空自动识别（如 zh、en）"
					/>
				</div>
			</div>

			<div class="glass-item p-4 space-y-2">
				<div class="text-xs font-medium text-gray-500 dark:text-gray-400">
					降级识别引擎（主引擎失败时按顺序回退）
				</div>
				<div class="flex flex-wrap gap-2">
					{#each sttProviderNames.filter((name) => name !== sttProvider) as name}
						{@const info = serverConfig.stt.providers[name]}
						{@const active = sttFallbacks.includes(name)}
						{@const selectable = isProviderSelectable(info, sttProviders[name])}
						<button
							type="button"
							disabled={!selectable && !active}
							aria-pressed={active}
							class="rounded-xl border px-3 py-1.5 text-xs transition {active
								? 'border-primary-500/60 bg-primary-500/15 text-primary-700 dark:text-primary-300 font-medium'
								: selectable
									? 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-500/10'
									: 'border-gray-200/60 dark:border-gray-800 text-gray-400 dark:text-gray-600 cursor-not-allowed opacity-70'}"
							title={!selectable ? info.unavailable_reason : ''}
							on:click={() => toggleFallback('stt', name)}
						>
							{name}{#if !selectable && info.unavailable_reason}（{info.unavailable_reason}）{/if}
						</button>
					{/each}
				</div>
			</div>

			{#each sttDetailNames as name (name)}
				{@const info = serverConfig.stt.providers[name]}
				{#if info && sttProviders[name]}
					<div class="glass-item p-4 space-y-3" data-hermes-stt-provider={name}>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="flex items-center gap-2">
								<span class="text-sm font-medium">{name}</span>
								<span class="rounded-full bg-gray-500/10 px-2 py-0.5 text-[11px] text-gray-500 dark:text-gray-400">
									{name === sttProvider
										? '主引擎'
										: sttFallbacks.includes(name)
											? '降级引擎'
											: info.kind === 'command'
												? '命令型'
												: '可选引擎'}
								</span>
							</div>
							<span
								class="text-xs {info.available
									? 'text-emerald-600 dark:text-emerald-400'
									: 'text-amber-600 dark:text-amber-400'}"
							>
								{info.available ? '可用' : `不可用：${info.unavailable_reason || '未就绪'}`}
							</span>
						</div>

						<div class="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
							{#if info.editable.includes('model')}
								<div>
									<label
										for="hermes-stt-{name}-model"
										class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1"
									>
										模型
									</label>
									<input
										id="hermes-stt-{name}-model"
										type="text"
										class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
										bind:value={sttProviders[name].model}
										placeholder="留空使用默认模型"
									/>
								</div>
							{/if}

							{#if info.editable.includes('base_url')}
								<div>
									<label
										for="hermes-stt-{name}-url"
										class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1"
									>
										接口地址
									</label>
									<input
										id="hermes-stt-{name}-url"
										type="text"
										class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
										bind:value={sttProviders[name].base_url}
										placeholder="https://... 或 http://127.0.0.1:..."
									/>
								</div>
							{/if}

							{#if info.editable.includes('api_key')}
								<div class="min-[600px]:col-span-2">
									<div class="flex items-center justify-between gap-2 mb-1">
										<span class="text-xs font-medium text-gray-500 dark:text-gray-400">API 密钥</span>
										<span class="text-[11px] text-gray-400 dark:text-gray-500">
											{info.api_key_configured
												? `已配置（${info.api_key_source}）`
												: '未配置'}
										</span>
									</div>
									<SensitiveInput
										required={false}
										placeholder={info.api_key_configured
											? '已配置，留空保持不变'
											: '输入新密钥（仅写入 Hermes .env）'}
										bind:value={sttProviders[name].api_key}
									/>
								</div>
							{:else if info.kind === 'builtin' && info.api_key_source !== undefined}
								<div class="min-[600px]:col-span-2 text-xs text-gray-400 dark:text-gray-500">
									密钥状态：{info.api_key_configured
										? `已配置（${info.api_key_source}，请在 Hermes 中修改）`
										: '未配置（请在 Hermes 中修改）'}
								</div>
							{/if}
						</div>
					</div>
				{/if}
			{/each}
		</div>

		<!-- TTS -->
		<div class="space-y-3 pt-2">
			<div class="flex flex-wrap items-center justify-between gap-2 pl-1">
				<div class="text-sm font-medium text-gray-500 dark:text-gray-400">语音朗读（TTS）</div>
				<div class="flex items-center gap-2">
					{#if previewBlockedByDirty}
						<span class="text-xs text-amber-600 dark:text-amber-400">请先保存配置后再试听</span>
					{/if}
					<button
						type="button"
						disabled={previewBlockedByDirty}
						data-hermes-voice-preview
						class="rounded-xl border border-gray-200 dark:border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-500/10 disabled:opacity-50 disabled:cursor-not-allowed transition"
						on:click={handlePreview}
					>
						{previewStatus === 'loading'
							? '取消试听…'
							: previewStatus === 'playing'
								? '停止试听'
								: '试听'}
					</button>
				</div>
			</div>

			<div class="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
				<div class="glass-item p-4">
					<label
						for="hermes-tts-provider"
						class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5"
					>
						主朗读引擎
					</label>
					<select
						id="hermes-tts-provider"
						bind:value={ttsProvider}
						class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
					>
						{#each ttsProviderNames as name}
							{@const info = serverConfig.tts.providers[name]}
							{@const selectable = isProviderSelectable(info, ttsProviders[name])}
							<option value={name} disabled={!selectable}>
								{name}{info.kind === 'command' ? '（命令型）' : ''}{!selectable
									? `（不可用：${info.unavailable_reason || '未就绪'}）`
									: ''}
							</option>
						{/each}
					</select>
				</div>

				<div class="glass-item p-4 space-y-2">
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400">
						降级朗读引擎（按顺序回退）
					</div>
					<div class="flex flex-wrap gap-1.5">
						{#each ttsProviderNames.filter((name) => name !== ttsProvider) as name}
							{@const info = serverConfig.tts.providers[name]}
							{@const active = ttsFallbacks.includes(name)}
							{@const selectable = isProviderSelectable(info, ttsProviders[name])}
							<button
								type="button"
								disabled={!selectable && !active}
								aria-pressed={active}
								class="rounded-xl border px-2.5 py-1 text-xs transition {active
									? 'border-primary-500/60 bg-primary-500/15 text-primary-700 dark:text-primary-300 font-medium'
									: selectable
										? 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-500/10'
										: 'border-gray-200/60 dark:border-gray-800 text-gray-400 dark:text-gray-600 cursor-not-allowed opacity-70'}"
								title={!selectable ? info.unavailable_reason : ''}
								on:click={() => toggleFallback('tts', name)}
							>
								{name}{#if !selectable && info.unavailable_reason}（{info.unavailable_reason}）{/if}
							</button>
						{/each}
					</div>
				</div>
			</div>

			{#each ttsDetailNames as name (name)}
				{@const info = serverConfig.tts.providers[name]}
				{#if info && ttsProviders[name]}
					<div class="glass-item p-4 space-y-3" data-hermes-tts-provider={name}>
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="flex items-center gap-2">
								<span class="text-sm font-medium">{name}</span>
								<span class="rounded-full bg-gray-500/10 px-2 py-0.5 text-[11px] text-gray-500 dark:text-gray-400">
									{name === ttsProvider
										? '主引擎'
										: ttsFallbacks.includes(name)
											? '降级引擎'
											: info.kind === 'command'
												? '命令型'
												: '可选引擎'}
								</span>
							</div>
							<span
								class="text-xs {info.available
									? 'text-emerald-600 dark:text-emerald-400'
									: 'text-amber-600 dark:text-amber-400'}"
							>
								{info.available ? '可用' : `不可用：${info.unavailable_reason || '未就绪'}`}
							</span>
						</div>

						<div class="grid grid-cols-1 min-[600px]:grid-cols-2 gap-3">
							{#if info.editable.includes('model')}
								<div>
									<label
										for="hermes-tts-{name}-model"
										class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1"
									>
										模型
									</label>
									<input
										id="hermes-tts-{name}-model"
										type="text"
										class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
										bind:value={ttsProviders[name].model}
										placeholder="留空使用默认模型"
									/>
								</div>
							{/if}

							{#if info.editable.includes('voice')}
								<div>
									<label
										for="hermes-tts-{name}-voice"
										class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1"
									>
										音色
									</label>
									<input
										id="hermes-tts-{name}-voice"
										type="text"
										list={info.voice_options?.length ? `hermes-voice-opts-${name}` : undefined}
										class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
										bind:value={ttsProviders[name].voice}
										placeholder="留空使用默认音色"
									/>
									{#if info.voice_options?.length}
										<datalist id="hermes-voice-opts-{name}">
											{#each info.voice_options as option}
												<option value={option} />
											{/each}
										</datalist>
										<div class="mt-1.5 flex flex-wrap gap-1">
											{#each info.voice_options as option}
												<button
													type="button"
													class="rounded-lg border px-2 py-0.5 text-[11px] transition {ttsProviders[name]
														.voice === option
														? 'border-primary-500/60 bg-primary-500/15 text-primary-700 dark:text-primary-300'
														: 'border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:bg-gray-500/10'}"
													on:click={() => {
														ttsProviders[name].voice = option;
														ttsProviders = { ...ttsProviders };
													}}
												>
													{option}
												</button>
											{/each}
										</div>
									{/if}
								</div>
							{/if}

							{#if info.editable.includes('base_url')}
								<div class="min-[600px]:col-span-2">
									<label
										for="hermes-tts-{name}-url"
										class="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1"
									>
										接口地址
									</label>
									<input
										id="hermes-tts-{name}-url"
										type="text"
										class="w-full py-2 px-3 text-sm dark:text-gray-200 glass-input"
										bind:value={ttsProviders[name].base_url}
										placeholder="https://... 或 http://127.0.0.1:..."
									/>
								</div>
							{/if}

							{#if info.editable.includes('api_key')}
								<div class="min-[600px]:col-span-2">
									<div class="flex items-center justify-between gap-2 mb-1">
										<span class="text-xs font-medium text-gray-500 dark:text-gray-400">API 密钥</span>
										<span class="text-[11px] text-gray-400 dark:text-gray-500">
											{info.api_key_configured
												? `已配置（${info.api_key_source}）`
												: '未配置'}
										</span>
									</div>
									<SensitiveInput
										required={false}
										placeholder={info.api_key_configured
											? '已配置，留空保持不变'
											: '输入新密钥（仅写入 Hermes .env）'}
										bind:value={ttsProviders[name].api_key}
									/>
								</div>
							{:else if info.kind === 'builtin' && info.api_key_source !== undefined}
								<div class="min-[600px]:col-span-2 text-xs text-gray-400 dark:text-gray-500">
									密钥状态：{info.api_key_configured
										? `已配置（${info.api_key_source}，请在 Hermes 中修改）`
										: '未配置（请在 Hermes 中修改）'}
								</div>
							{/if}
						</div>
					</div>
				{/if}
			{/each}
		</div>
	</div>
{/if}
