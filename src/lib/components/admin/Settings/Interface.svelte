<script lang="ts">
	import { getAuthenticatedBackendConfig, getTaskConfig, updateTaskConfig } from '$lib/apis';
	import { config, models } from '$lib/stores';
	import { createEventDispatcher, onDestroy, onMount, getContext, tick } from 'svelte';

	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import Textarea from '$lib/components/common/Textarea.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import { getModelChatDisplayName } from '$lib/utils/model-display';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import { cloneSettingsSnapshot, isSettingsSnapshotEqual } from '$lib/utils/settings-dirty';
	import { getModelSelectionId, resolveModelSelectionId } from '$lib/utils/model-identity';

	import type { Writable } from 'svelte/store';
	const i18n: Writable<any> = getContext('i18n');

	const dispatch = createEventDispatcher();

	let taskConfig = {
		TASK_MODEL: '',
		TASK_MODEL_EXTERNAL: '',
		VISION_FALLBACK_MODEL: '',
		ENABLE_TITLE_GENERATION: true,
		TITLE_GENERATION_PROMPT_TEMPLATE: '',
		IMAGE_PROMPT_GENERATION_PROMPT_TEMPLATE: '',
		ENABLE_AUTOCOMPLETE_GENERATION: true,
		AUTOCOMPLETE_GENERATION_INPUT_MAX_LENGTH: -1,
		TAGS_GENERATION_PROMPT_TEMPLATE: '',
		ENABLE_TAGS_GENERATION: true,
		ENABLE_SEARCH_QUERY_GENERATION: true,
		ENABLE_RETRIEVAL_QUERY_GENERATION: true,
		QUERY_GENERATION_PROMPT_TEMPLATE: '',
		TOOLS_FUNCTION_CALLING_PROMPT_TEMPLATE: '',
		CODE_INTERPRETER_PROMPT_TEMPLATE: ''
	};
	const editableTaskConfigFields = [
		'TASK_MODEL_EXTERNAL',
		'VISION_FALLBACK_MODEL',
		'TITLE_GENERATION_PROMPT_TEMPLATE',
		'QUERY_GENERATION_PROMPT_TEMPLATE',
		'TOOLS_FUNCTION_CALLING_PROMPT_TEMPLATE'
	] as const;

	// Keep toggles owned by their dedicated settings page instead of resaving them here.
	const getEditableTaskConfig = () =>
		Object.fromEntries(editableTaskConfigFields.map((field) => [field, taskConfig[field]]));

	let loading = true;
	let initialSnapshot: ReturnType<typeof buildSnapshot> | null = null;
	let autoSyncBaseline = false;
	let baselineSyncTimeout: ReturnType<typeof setTimeout> | null = null;
	const BASELINE_SYNC_WINDOW_MS = 400;

	const buildSnapshot = () => ({
		taskConfig: cloneSettingsSnapshot(getEditableTaskConfig())
	});

	let snapshot: ReturnType<typeof buildSnapshot> | null = null;
	let tasksDirty = false;

	$: {
		taskConfig;
		snapshot = buildSnapshot();
	}
	$: tasksDirty = !!(
		snapshot &&
		initialSnapshot &&
		!isSettingsSnapshotEqual(snapshot, initialSnapshot)
	);
	$: if ($models.length > 0 && taskConfig?.TASK_MODEL_EXTERNAL) {
		const resolvedTaskModel = resolveModelSelectionId($models, taskConfig.TASK_MODEL_EXTERNAL);
		if (resolvedTaskModel && resolvedTaskModel !== taskConfig.TASK_MODEL_EXTERNAL) {
			taskConfig = { ...taskConfig, TASK_MODEL_EXTERNAL: resolvedTaskModel };
		}
	}

	$: if ($models.length > 0 && taskConfig?.VISION_FALLBACK_MODEL) {
		const resolvedVisionModel = resolveModelSelectionId($models, taskConfig.VISION_FALLBACK_MODEL);
		if (resolvedVisionModel && resolvedVisionModel !== taskConfig.VISION_FALLBACK_MODEL) {
			taskConfig = { ...taskConfig, VISION_FALLBACK_MODEL: resolvedVisionModel };
		}
	}

	// 看图兜底: only models that read images can describe them.
	$: visionModelOptions = $models.filter(
		(model) =>
			((model?.info?.meta?.capabilities as { vision?: boolean } | undefined)?.vision ?? true) !== false
	);

	// Unified dirty / save / reset API for parent page shell
	let lastDirtyState: boolean | null = null;
	$: if (tasksDirty !== lastDirtyState) {
		lastDirtyState = tasksDirty;
		dispatch('dirtyChange', { value: tasksDirty });
	}

	export const save = async () => {
		await updateInterfaceHandler();
	};

	export const reset = async () => {
		resetTasksChanges();
	};

	$: if (
		snapshot &&
		autoSyncBaseline &&
		(initialSnapshot === null || !isSettingsSnapshotEqual(snapshot, initialSnapshot))
	) {
		initialSnapshot = cloneSettingsSnapshot(snapshot);
	}

	const startBaselineSync = () => {
		autoSyncBaseline = true;
		if (baselineSyncTimeout) {
			clearTimeout(baselineSyncTimeout);
		}
		baselineSyncTimeout = setTimeout(() => {
			autoSyncBaseline = false;
			baselineSyncTimeout = null;
		}, BASELINE_SYNC_WINDOW_MS);
	};

	const updateInterfaceHandler = async () => {
		taskConfig = await updateTaskConfig(localStorage.token, getEditableTaskConfig());
		await config.set(await getAuthenticatedBackendConfig());
		await tick();
		startBaselineSync();
		initialSnapshot = cloneSettingsSnapshot(buildSnapshot());
	};

	const resetTasksChanges = () => {
		if (!initialSnapshot) return;
		taskConfig = { ...taskConfig, ...cloneSettingsSnapshot(initialSnapshot.taskConfig) };
	};

	onMount(async () => {
		taskConfig = await getTaskConfig(localStorage.token);
		await tick();
		startBaselineSync();
		initialSnapshot = cloneSettingsSnapshot(buildSnapshot());
		loading = false;
	});

	onDestroy(() => {
		if (baselineSyncTimeout) {
			clearTimeout(baselineSyncTimeout);
		}
	});
</script>

{#if !loading && taskConfig}
	<form
		class="flex flex-col space-y-3 text-sm"
		on:submit|preventDefault={async () => {
			await updateInterfaceHandler();
			dispatch('save');
		}}
	>
		<div class="space-y-3">
			<!-- Task Model -->
			<div class="glass-item p-4">
				<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<div class="flex items-center gap-1.5">
						<div class="text-sm font-medium">{$i18n.t('Set Task Model')}</div>
					<Tooltip
						content={$i18n.t(
							'A task model is used when performing tasks such as generating titles for chats and web search queries'
						)}
					>
						<svg
							xmlns="http://www.w3.org/2000/svg"
							fill="none"
							viewBox="0 0 24 24"
							stroke-width="1.5"
							stroke="currentColor"
							class="size-3.5 text-gray-400 dark:text-gray-500"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z"
							/>
						</svg>
					</Tooltip>
					</div>
					<HaloSelect
						bind:value={taskConfig.TASK_MODEL_EXTERNAL}
						options={[
							{ value: '', label: $i18n.t('Current Model') },
							...$models.map((model) => ({
								value: getModelSelectionId(model),
								label: getModelChatDisplayName(model)
							}))
						]}
						placeholder={$i18n.t('Select a model')}
						searchEnabled={true}
						searchPlaceholder={$i18n.t('Search a model')}
						noResultsText={$i18n.t('No results found')}
						className="w-full sm:w-72 sm:shrink-0"
					/>
				</div>
			</div>

			<!-- 看图兜底 (utils/vision_fallback.py) -->
			<div class="glass-item p-4" data-vision-fallback-setting>
				<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
					<div class="min-w-0">
						<div class="text-sm font-medium">看图模型</div>
						<p class="mt-1 text-xs leading-5 text-gray-500 dark:text-gray-400">
							用不能看图的模型（比如 DeepSeek）聊天时，发来的图片先交给这个模型转成文字再回答；每张图只转一次。不选就照旧：这类模型不能发图。
						</p>
					</div>
					<HaloSelect
						bind:value={taskConfig.VISION_FALLBACK_MODEL}
						options={[
							{ value: '', label: '不用（不能看图的模型不收图片）' },
							...visionModelOptions.map((model) => ({
								value: getModelSelectionId(model),
								label: getModelChatDisplayName(model)
							}))
						]}
						placeholder={$i18n.t('Select a model')}
						searchEnabled={true}
						searchPlaceholder={$i18n.t('Search a model')}
						noResultsText={$i18n.t('No results found')}
						className="w-full sm:w-72 sm:shrink-0"
					/>
				</div>
			</div>

			<!-- Title Generation -->
			<div class="glass-item p-4">
				<div class="text-sm font-medium mb-3">{$i18n.t('Title Generation')}</div>
				<p class="mb-3 text-xs leading-5 text-gray-500 dark:text-gray-400">统一用于对话、自动分流、精答、多模型讨论、协作台和生图记录；手动修改的对话标题会保留。</p>
				<div>
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('Title Generation Prompt')}</div>
					<Textarea
						bind:value={taskConfig.TITLE_GENERATION_PROMPT_TEMPLATE}
						placeholder={$i18n.t(
							'Leave empty to use the default prompt, or enter a custom prompt'
						)}
					/>
				</div>
			</div>

			<!-- Query Generation -->
			<div class="glass-item p-4">
				<div class="text-sm font-medium mb-3">{$i18n.t('Query Generation')}</div>
				<div>
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">{$i18n.t('Query Generation Prompt')}</div>
					<Textarea
						bind:value={taskConfig.QUERY_GENERATION_PROMPT_TEMPLATE}
						placeholder={$i18n.t(
							'Leave empty to use the default prompt, or enter a custom prompt'
						)}
					/>
				</div>
			</div>

			<!-- Tools Function Calling -->
			<div class="glass-item p-4">
				<div class="text-sm font-medium mb-3">{$i18n.t('Tools Function Calling')}</div>
				<div>
					<div class="text-xs font-medium text-gray-500 dark:text-gray-400 mb-1.5">
						{$i18n.t('Tools Function Calling Prompt')}
					</div>
					<Textarea
						bind:value={taskConfig.TOOLS_FUNCTION_CALLING_PROMPT_TEMPLATE}
						placeholder={$i18n.t(
							'Leave empty to use the default prompt, or enter a custom prompt'
						)}
					/>
				</div>
			</div>
		</div>
	</form>
{:else}
	<div class="h-full w-full flex justify-center items-center">
		<Spinner className="size-5" />
	</div>
{/if}
