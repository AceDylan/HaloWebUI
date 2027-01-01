<script lang="ts">
	import type { Writable } from 'svelte/store';
	import ContinueWork from './Placeholder/ContinueWork.svelte';
	import { playOn } from '$lib/components/orbit/on';
	import { toast } from 'svelte-sonner';
	import { marked } from 'marked';

	import { onMount, getContext, tick, createEventDispatcher } from 'svelte';
	import { blur, fade, scale } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';

	const dispatch = createEventDispatcher();

	// 星港's 今日三件事, once the page itself is up
	const todayRow = () =>
		new Promise((ready) =>
			typeof requestIdleCallback === 'function' ? requestIdleCallback(ready, { timeout: 2500 }) : setTimeout(ready, 800)
		).then(() => import('$lib/components/orbit/TodayRow.svelte'));

	import {
		config,
		user,
		models as _models,
		temporaryChatEnabled,
		settings,
		mobile,
		selectedAssistantScene,
		type Model
	} from '$lib/stores';
	import { sanitizeResponseContent, extractCurlyBraceWords } from '$lib/utils';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import {
		type ChatAssistantSnapshot,
		MAX_FEATURED_ASSISTANTS,
		builtinAssistants,
		findBuiltinAssistant,
		loadBuiltinAssistants,
		libraryEntryToSnapshot,
		readLegacyFeaturedAssistantIds,
		toChatAssistantSnapshot
	} from '$lib/utils/chat-assistants';
	import {
		defaultFavoriteRefs,
		ensureFavoriteRefs,
		migrateFavoriteRefs,
		normalizeFavoriteRefs,
		saveFavoriteRefs
	} from '$lib/utils/assistant-favorites';
	import { listLibrary } from '$lib/apis/assistant-library';
	import { translateWithDefault } from '$lib/i18n';
	import { EMPTY_HERMES_RUN_OPTIONS, type HermesRunOptions } from '$lib/utils/hermes';
	import type { SavedWork } from '$lib/apis/personal';
	import type { PromptRecord } from '$lib/apis/prompts';

	import Suggestions from './Suggestions.svelte';
	import ModelIcon from '$lib/components/common/ModelIcon.svelte';
	import HudReactor from '$lib/components/scifi/HudReactor.svelte';
	import { warp } from '$lib/components/scifi/scifi';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import {
		getModelBaseName,
		getModelChatDisplayName,
		getModelConnectionName
	} from '$lib/utils/model-display';
	import { findModelByIdentity } from '$lib/utils/model-identity';
	import { modelDeck } from '$lib/utils/model-deck';
	import type { WebSearchMode, WebSearchModeSource } from '$lib/utils/web-search-mode';
	import EyeSlash from '$lib/components/icons/EyeSlash.svelte';
	import MessageInput from './MessageInput.svelte';
	import { lazy, reportLoadFailure } from '$lib/utils/lazy-load';
	import AssistantSceneTitle from './Placeholder/AssistantSceneTitle.svelte';
	import AssistantScenePlaceholder from './Placeholder/AssistantScenePlaceholder.svelte';
	import ModelOrbit from './Placeholder/ModelOrbit.svelte';
	import Pencil from '$lib/components/icons/Pencil.svelte';
	import Check from '$lib/components/icons/Check.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';
	import Plus from '$lib/components/icons/Plus.svelte';
	import ArrowLeft from '$lib/components/icons/ArrowLeft.svelte';
	import ArrowRight from '$lib/components/icons/ArrowRight.svelte';

	const i18n: Writable<any> = getContext('i18n');

	export let transparentBackground = false;

	// The greeting follows the time of day (the hour the page opened is enough).
	const greetingKey = (() => {
		const hour = new Date().getHours();
		if (hour < 5) return 'Working late, {{name}}';
		if (hour < 9) return 'Good morning, {{name}}';
		if (hour < 12) return 'Good forenoon, {{name}}';
		if (hour < 14) return 'Good noon, {{name}}';
		if (hour < 18) return 'Good afternoon, {{name}}';
		return 'Good evening, {{name}}';
	})();

	export let createMessagePair: Function;
	export let stopResponse: Function;
	export let onChange: Function = () => {};

	export let autoScroll = false;

	export let atSelectedModel: Model | undefined;
	export let selectedModels: [''];
	/** Picks the new chat's model from the landing page's cards; without it there are no cards. */
	export let onSelectModel: ((selectionId: string) => void) | null = null;
	export let activeAssistant: ChatAssistantSnapshot | null = null;
	export let onActivateAssistant: ((assistant: ChatAssistantSnapshot) => void) | null = null;
	export let onDeactivateAssistant: (() => void) | null = null;

	export let history;

	export let prompt = '';
	export let files = [];

	export let selectedToolIds = [];
	export let toolSelectionTouched = false;
	export let selectedSkillIds = [];
	export let skillSelectionTouched = false;
	export let imageGenerationEnabled = false;
	export let imageGenerationOptions = {};
	export let codeInterpreterEnabled = false;
	export let webSearchMode: WebSearchMode = 'off';
	export let webSearchModeSource: WebSearchModeSource = 'default';

	export let reasoningEffort: string | null = null;
	export let maxThinkingTokens: number | null = null;
	// A new chat offers 方式 (and, with hermes, its options) before the first message,
	// which is when 方式 / 谁来执行 and the model matter.
	export let showHermesOptions = false;
	export let hermesOptions: HermesRunOptions = { ...EMPTY_HERMES_RUN_OPTIONS };
	export let modeBlockedReason = '';
	export let cloudDraft: SavedWork | null = null;
	export let cloudDraftDeviceId = '';
	export let cloudDraftHasLocal = false;
	export let onApplyCloudDraft: ((row: SavedWork) => void) | null = null;
	export let onDismissCloudDraft: ((row: SavedWork) => void) | null = null;
	export let promptToInsert: { nonce: number; prompt: PromptRecord } | null = null;
	export let onPromptInserted: (() => void) | null = null;

	export let toolServers = [];

	let models = [];
	// The orbit names the chosen model itself; the plain name line is for one it doesn't show.
	let orbitShowsSelected = false;
	$: hasOrbit = !!onSelectModel && modelDeck($_models, $settings?.pinnedModels).length > 0;
	$: greeting = $i18n.t(greetingKey, { name: $user?.name });
	let editMode = false;
	let showPickerModal = false;
	// the picker carries the 1.6 MB template list: it loads when first opened
	const assistantPicker = lazy(() => import('./AssistantPickerModal.svelte'), { feedback: true });
	let AssistantPicker: any = assistantPicker.loaded;
	$: if (showPickerModal && !AssistantPicker) {
		void assistantPicker.load().then((component) => {
			if (component) AssistantPicker = component;
			else showPickerModal = false;
		});
	}
	let dragSourceIdx: number | null = null;
	let dropTargetIdx: number | null = null;
	let isMobileSortingMode = false;
	const tr = (key: string, defaultValue: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, key, defaultValue, options);

	$: isMobileSortingMode = $mobile;

	// 精选助手 = the first favourites (server settings, `model:<id>` / `builtin:<id>`). Until the
	// old browser list has been moved over, show what the move will save.
	const seededRefs = migrateFavoriteRefs(undefined, readLegacyFeaturedAssistantIds()).refs;
	$: favoriteRefs = Array.isArray($settings?.assistantFavorites)
		? normalizeFavoriteRefs($settings.assistantFavorites)
		: seededRefs;

	// The user's assistants come from the library (their prompts); a pick adds its own.
	let modelSnapshots: Record<string, ChatAssistantSnapshot> = {};
	let libraryState: 'idle' | 'loading' | 'loaded' = 'idle';
	const loadLibrary = async () => {
		libraryState = 'loading';
		try {
			const res = await listLibrary(localStorage.token);
			const next: Record<string, ChatAssistantSnapshot> = {};
			for (const entry of res?.assistants ?? []) {
				const snapshot = libraryEntryToSnapshot(entry);
				if (snapshot) next[entry.ref] = snapshot;
			}
			modelSnapshots = next;
		} catch {
			// Without the library the user's favourites are left out; templates still show.
		} finally {
			libraryState = 'loaded';
		}
	};
	$: if (libraryState === 'idle' && favoriteRefs.some((ref) => ref.startsWith('model:'))) {
		void loadLibrary();
	}

	// Templates among the favourites come from the built-in list, which loads after the page
	// (chat-assistants.ts); until it is here their cards keep their place.
	let templatesFailed = false;
	$: needsTemplates = favoriteRefs
		.slice(0, MAX_FEATURED_ASSISTANTS)
		.some((ref) => ref.startsWith('builtin:'));
	$: if (needsTemplates && !$builtinAssistants && !templatesFailed) {
		loadBuiltinAssistants().catch((error) => {
			templatesFailed = true;
			reportLoadFailure(error, { quiet: true });
		});
	}
	$: templatesPending = needsTemplates && !$builtinAssistants && !templatesFailed;

	const resolveFavorite = (
		ref: string,
		snapshots: Record<string, ChatAssistantSnapshot>,
		templates: Array<Record<string, unknown>> | null
	) =>
		ref.startsWith('builtin:')
			? toChatAssistantSnapshot(findBuiltinAssistant(ref, templates))
			: (snapshots[ref] ?? null);

	type FeaturedItem = { ref: string; assistant: ChatAssistantSnapshot };
	let featuredItems: FeaturedItem[] = [];
	$: featuredItems = favoriteRefs
		.map((ref) => ({ ref, assistant: resolveFavorite(ref, modelSnapshots, $builtinAssistants) }))
		.filter((item): item is FeaturedItem => Boolean(item.assistant))
		.slice(0, MAX_FEATURED_ASSISTANTS);
	$: featuredRefs = featuredItems.map((item) => item.ref);

	const selectSuggestionPrompt = async (p) => {
		let text = p;

		if (p.includes('{{CLIPBOARD}}')) {
			const clipboardText = await navigator.clipboard.readText().catch((err) => {
				toast.error($i18n.t('Failed to read clipboard contents'));
				return '{{CLIPBOARD}}';
			});

			text = p.replaceAll('{{CLIPBOARD}}', clipboardText);

			console.log('Clipboard text:', clipboardText, text);
		}

		prompt = text;

		console.log(prompt);
		await tick();

		const chatInputContainerElement = document.getElementById('chat-input-container');
		const chatInputElement = document.getElementById('chat-input');

		if (chatInputContainerElement) {
			chatInputContainerElement.scrollTop = chatInputContainerElement.scrollHeight;
		}

		await tick();
		if (chatInputElement) {
			chatInputElement.focus();
			chatInputElement.dispatchEvent(new Event('input'));
		}

		await tick();

		if (!($settings?.insertSuggestionPrompt ?? false)) {
			dispatch('submit', text);
		}
	};

	let selectedModelIdx = 0;

	$: if (selectedModels.length > 0) {
		selectedModelIdx = models.length - 1;
	}

	$: models = selectedModels.map((id) => findModelByIdentity($_models, id));

	const persistFavorites = async (nextRefs: string[]) => {
		dragSourceIdx = null;
		dropTargetIdx = null;
		try {
			await saveFavoriteRefs(nextRefs);
		} catch (error) {
			toast.error(
				tr('精选助手没有保存：{{error}}', 'Featured assistants not saved: {{error}}', {
					error: `${(error as any)?.message ?? error}`
				})
			);
		}
	};

	/** The shown ones in a new order; favourites past the shown ones stay behind them. */
	const persistFeaturedOrder = (nextShown: string[]) =>
		persistFavorites([...nextShown, ...favoriteRefs.filter((ref) => !nextShown.includes(ref))]);

	// Removing from the home list is unfavouriting.
	const removeFeaturedAssistant = (ref: string) => {
		persistFavorites(favoriteRefs.filter((r) => r !== ref));
	};

	const addFeaturedAssistant = (ref: string) => {
		if (favoriteRefs.includes(ref)) return;
		// Right after the shown ones, so it shows even when hidden favourites follow.
		persistFeaturedOrder([...featuredRefs, ref]);
	};

	const moveFeaturedAssistant = (index: number, direction: -1 | 1) => {
		const nextIndex = index + direction;
		if (nextIndex < 0 || nextIndex >= featuredRefs.length) {
			return;
		}

		const nextRefs = [...featuredRefs];
		[nextRefs[index], nextRefs[nextIndex]] = [nextRefs[nextIndex], nextRefs[index]];
		persistFeaturedOrder(nextRefs);
	};

	const handleDragStart = (index: number) => {
		if (isMobileSortingMode) {
			return;
		}

		dragSourceIdx = index;
	};

	const handleDrop = (index: number) => {
		if (
			isMobileSortingMode ||
			dragSourceIdx === null ||
			dragSourceIdx === index ||
			dragSourceIdx < 0 ||
			dragSourceIdx >= featuredRefs.length
		) {
			dragSourceIdx = null;
			dropTargetIdx = null;
			return;
		}

		const nextRefs = [...featuredRefs];
		const [moved] = nextRefs.splice(dragSourceIdx, 1);
		nextRefs.splice(index, 0, moved);
		persistFeaturedOrder(nextRefs);
		dragSourceIdx = null;
		dropTargetIdx = null;
	};

	// The default templates again; starred own assistants stay favourites, after them.
	const handleResetFeaturedAssistants = () => {
		persistFavorites([
			...defaultFavoriteRefs(),
			...favoriteRefs.filter((ref) => ref.startsWith('model:'))
		]);
	};

	onMount(() => {
		// Moves the old browser list to the server the first time.
		void ensureFavoriteRefs();
		// a new chat arrives with a short jump of the starfield (scifi layer; no-op without it)
		warp(650);
	});
</script>
<style>
	@media(max-width:899px){
		.halo-hero.writing{max-height:10rem;overflow:hidden}
		.halo-hero.writing :global(.halo-orbit){transform:scale(.54);transform-origin:top center}
	}
</style>
<div
	class="m-auto w-full max-w-6xl px-4 @2xl:px-20 translate-y-2 py-16 [@media(max-height:40rem)]:py-6 text-center"
>
	{#if $temporaryChatEnabled}
		<Tooltip
			content={$i18n.t('This chat won’t appear in history and your messages will not be saved.')}
			className="w-full flex justify-center mb-0.5"
			placement="top"
		>
			<div class="flex items-center gap-2 text-gray-500 font-medium text-lg my-2 w-fit">
				<EyeSlash strokeWidth="2.5" className="size-5" />{$i18n.t('Temporary Chat')}
			</div>
		</Tooltip>
	{/if}

	<div class="w-full text-gray-800 dark:text-gray-100 text-center flex items-center font-primary">
		<div class="w-full flex flex-col justify-center items-center">
			{#if $selectedAssistantScene}
				<AssistantSceneTitle
					assistant={$selectedAssistantScene}
					on:clear={() => {
						selectedAssistantScene.set(null);
					}}
				/>
			{:else}
				<!-- The assistant sits inside its halo: the ring brightens and the light runs
				     faster while the prompt box has focus (halo.css, .halo-orb). With models to
				     pick from, the halo is the core of an orbit and the models ride round it. -->
				<div class="halo-hero w-full" class:writing={!!prompt}>
					{#if hasOrbit}
					<ModelOrbit selected={models[selectedModelIdx] ?? null} onSelect={(id) => onSelectModel?.(id)} bind:shows={orbitShowsSelected}>
						<h1 class="halo-greeting halo-rise line-clamp-2 px-2" style="--i: 2">{greeting}</h1>
					</ModelOrbit>
					{:else}
					<div class="halo-orb halo-rise" style="--i: 0" data-halo-orb>
						<span class="halo-orb__orbit" style="--r: 2.1" aria-hidden="true"></span>
						<span class="halo-orb__orbit halo-orb__orbit--far" style="--r: 3.3" aria-hidden="true"></span>
						<span class="halo-orb__bloom" aria-hidden="true"></span>
						<span class="halo-orb__ring" aria-hidden="true"></span>
						<span class="halo-orb__arc" aria-hidden="true"></span>
						<HudReactor label={models[selectedModelIdx] ? getModelBaseName(models[selectedModelIdx]) : ''} />
						{#key models.map((model) => model?.id).join(',')}
						<div class="flex -space-x-4" in:scale={{ start: 0.86, duration: 420, easing: cubicOut }}>
							{#each models as model, modelIdx}
								<Tooltip
									content={(models[modelIdx]?.info?.meta?.tags ?? [])
										.map((tag) => tag.name.toUpperCase())
										.join(', ')}
									placement="top"
								>
									<button
										class="flex"
										on:click={() => {
											selectedModelIdx = modelIdx;
										}}
									>
										<ModelIcon
											src={model?.info?.meta?.profile_image_url ??
												model?.meta?.profile_image_url ??
												`${WEBUI_BASE_URL}/static/favicon.png`}
											className="size-16 @sm:size-[4.5rem] rounded-full"
											alt="logo"
										/>
									</button>
								</Tooltip>
							{/each}
						</div>
						{/key}
					</div>

					<h1 class="halo-greeting halo-rise line-clamp-2 px-4" style="--i: 1">{greeting}</h1>
					{/if}
					{#if models[selectedModelIdx]?.name && !(hasOrbit && orbitShowsSelected)}
						<div
							class="halo-rise mt-2.5 flex min-w-0 max-w-full items-center justify-center gap-2 px-4 text-xsm text-gray-500 dark:text-gray-400"
							style="--i: 2"
						>
							<span class="halo-presence" aria-hidden="true"></span>
							<span class="truncate font-medium text-gray-700 dark:text-gray-200">
								{getModelBaseName(models[selectedModelIdx])}
							</span>
							{#if getModelConnectionName(models[selectedModelIdx])}
								<span class="halo-chip shrink-0">
									{getModelConnectionName(models[selectedModelIdx])}
								</span>
							{/if}
						</div>
					{/if}
				</div>

				<!-- 模型描述 -->
				<div class="flex mt-2 mb-4">
					<div in:fade={{ duration: 100, delay: 50 }}>
						{#if models[selectedModelIdx]?.info?.meta?.description ?? null}
							<Tooltip
								className=" w-fit"
								content={marked.parse(
									sanitizeResponseContent(models[selectedModelIdx]?.info?.meta?.description ?? '')
								)}
								placement="top"
							>
								<div
									class="mt-0.5 px-3 text-sm font-normal text-gray-500 dark:text-gray-400 line-clamp-2 max-w-xl markdown"
								>
									{@html marked.parse(
										sanitizeResponseContent(models[selectedModelIdx]?.info?.meta?.description)
									)}
								</div>
							</Tooltip>

							{#if models[selectedModelIdx]?.info?.meta?.user}
								<div class="mt-0.5 text-sm font-normal text-gray-500 dark:text-gray-500">
									作者
									{#if models[selectedModelIdx]?.info?.meta?.user.community}
										<a
											href="https://openwebui.com/m/{models[selectedModelIdx]?.info?.meta?.user
												.username}"
											>{models[selectedModelIdx]?.info?.meta?.user.name
												? models[selectedModelIdx]?.info?.meta?.user.name
												: `@${models[selectedModelIdx]?.info?.meta?.user.username}`}</a
										>
									{:else}
										{models[selectedModelIdx]?.info?.meta?.user.name}
									{/if}
								</div>
							{/if}
						{/if}
					</div>
				</div>
			{/if}

			<!-- sticky: on a frame too short for the greeting plus a long prompt, the greeting
			     scrolls under the input instead of pushing the send button off screen. -->
			<div
				class="sticky bottom-0 z-10 mx-auto w-full max-w-4xl pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-base font-normal {atSelectedModel
					? 'mt-2'
					: ''}"
			>
				<MessageInput
					{history}
					{selectedModels}
					{activeAssistant}
					bind:files
					bind:prompt
					bind:autoScroll
					bind:selectedToolIds
					bind:toolSelectionTouched
					bind:selectedSkillIds
					bind:skillSelectionTouched
					bind:imageGenerationEnabled
					bind:imageGenerationOptions
					bind:codeInterpreterEnabled
					bind:webSearchMode
					{webSearchModeSource}
					bind:atSelectedModel
					bind:reasoningEffort
					bind:maxThinkingTokens
					{showHermesOptions}
					bind:hermesOptions
					{modeBlockedReason}
					{cloudDraft}
					{cloudDraftDeviceId}
					{cloudDraftHasLocal}
					{onApplyCloudDraft}
					{onDismissCloudDraft}
					{promptToInsert}
					{onPromptInserted}
					{onChange}
					{onDeactivateAssistant}
					{onActivateAssistant}
					{toolServers}
					{transparentBackground}
					centered
					{stopResponse}
					{createMessagePair}
					placeholder={$i18n.t('How can I help you today?')}
					on:upload={(e) => {
						dispatch('upload', e.detail);
					}}
					on:submitRelease
					on:submit={(e) => {
						dispatch('submit', e.detail);
					}}
				/>
			</div>
		</div>
	</div>
	{#if !$temporaryChatEnabled && !$selectedAssistantScene && !activeAssistant}
		<ContinueWork />
		{#if $playOn && $user?.id}
			{#await todayRow() then { default: TodayRow }}
				<TodayRow owner={$user.id} tasks={$user.role === 'admin'} />
			{:catch}<!-- an old page after an update -->{/await}
		{/if}
		{#if $user?.role==='user' && !prompt}
			<div class="flex flex-wrap justify-center gap-1 py-2">
				{#each ['帮我润色这段文字','帮我翻译','总结这个文件','看看这张图片'] as text}
					<button type="button" class="rounded-full px-3 py-2 bg-gray-500/10 text-xs" on:click={()=>{prompt=text+'：';document.getElementById('chat-input')?.focus()}}>{text}</button>
				{/each}
			</div>
		{/if}
	{/if}
	{#if !$selectedAssistantScene && !activeAssistant && onActivateAssistant && ($settings?.showFeaturedAssistantsOnHome ?? true)}
		<div class="mx-auto mt-1 w-full max-w-4xl px-2.5" in:fade={{ duration: 160, delay: 120 }}>
			<div class="rounded-[var(--sc-radius-card,16px)] border border-[var(--surface-border)] bg-[var(--sc-surface,#ffffff)] p-3 text-left shadow-xs dark:rounded-3xl dark:border-gray-700/30 dark:bg-white/[0.03] dark:shadow-sm dark:md:backdrop-blur-xl">
				<div class="flex items-center justify-between gap-3 px-1">
					<div class="text-xs font-medium text-[var(--sc-muted,#525e76)] dark:text-gray-400">
						{tr('精选助手', 'Featured Assistants')}
					</div>
					<button
						class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-gray-500 transition hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200"
						on:click={() => {
							editMode = !editMode;
							dragSourceIdx = null;
							dropTargetIdx = null;
						}}
					>
						{#if editMode}
							<Check className="size-3.5" strokeWidth="2.25" />
							<span>{tr('完成', 'Done')}</span>
						{:else}
							<Pencil className="size-3.5" strokeWidth="2.1" />
							<span>{tr('管理', 'Manage')}</span>
						{/if}
					</button>
				</div>
				<div class="mt-2 grid grid-cols-1 gap-2 @md:grid-cols-2 @xl:grid-cols-3">
					{#each featuredItems as { ref, assistant }, index (ref)}
						<div
							class="group relative rounded-[var(--sc-radius-control,10px)] border bg-[var(--sc-bg,#f5f6f9)]/80 px-3 py-3 text-left transition dark:rounded-2xl dark:bg-gray-900/50 {editMode
								? dropTargetIdx === index && !isMobileSortingMode
									? 'border-primary-300 bg-primary-50/60 dark:border-primary-700/60 dark:bg-primary-950/20'
									: 'border-gray-200/70 dark:border-gray-700/60'
								: 'border-transparent hover:border-primary-200/70 hover:bg-primary-50/70 dark:hover:border-primary-700/50 dark:hover:bg-primary-950/20'}"
							draggable={editMode && !isMobileSortingMode}
							on:dragstart={(e) => {
								e.dataTransfer?.setData('text/plain', ref);
								if (e.dataTransfer) {
									e.dataTransfer.effectAllowed = 'move';
								}
								handleDragStart(index);
							}}
							on:dragover|preventDefault={(e) => {
								if (editMode && !isMobileSortingMode) {
									if (e.dataTransfer) {
										e.dataTransfer.dropEffect = 'move';
									}
									dropTargetIdx = index;
								}
							}}
							on:dragleave={() => {
								if (dropTargetIdx === index) {
									dropTargetIdx = null;
								}
							}}
							on:dragend={() => {
								dragSourceIdx = null;
								dropTargetIdx = null;
							}}
							on:drop|preventDefault={() => handleDrop(index)}
						>
							{#if editMode}
								<div class="absolute right-2 top-2 z-10 flex items-center gap-1">
									{#if isMobileSortingMode}
										<button
											class="rounded-full bg-white/90 p-1 text-gray-500 shadow-sm transition hover:bg-white hover:text-gray-700 dark:bg-gray-800/90 dark:hover:bg-gray-800 dark:hover:text-gray-200"
											on:click={() => moveFeaturedAssistant(index, -1)}
											disabled={index === 0}
											aria-label={$i18n.t('Move Left')}
										>
											<ArrowLeft className="size-3.5" strokeWidth="2.2" />
										</button>
										<button
											class="rounded-full bg-white/90 p-1 text-gray-500 shadow-sm transition hover:bg-white hover:text-gray-700 dark:bg-gray-800/90 dark:hover:bg-gray-800 dark:hover:text-gray-200"
											on:click={() => moveFeaturedAssistant(index, 1)}
											disabled={index === featuredItems.length - 1}
											aria-label={$i18n.t('Move Right')}
										>
											<ArrowRight className="size-3.5" strokeWidth="2.2" />
										</button>
									{/if}
									<button
										class="rounded-full bg-white/90 p-1 text-gray-500 shadow-sm transition hover:bg-white hover:text-red-600 dark:bg-gray-800/90 dark:hover:bg-gray-800 dark:hover:text-red-400"
										on:click={() => removeFeaturedAssistant(ref)}
										aria-label={$i18n.t('Remove Assistant')}
									>
										<XMark className="size-3.5" strokeWidth="2.4" />
									</button>
								</div>
							{/if}

							<button
								class="flex w-full items-start gap-2.5 text-left"
								on:click={() => {
									if (!editMode) {
										onActivateAssistant(assistant);
									}
								}}
								disabled={editMode}
							>
								<div class="text-lg leading-none">{assistant.emoji}</div>
								<div class="min-w-0 flex-1 pr-8">
									<div class="text-sm font-medium text-gray-800 dark:text-gray-100">
										{assistant.name}
									</div>
									{#if assistant.description}
										<div class="mt-1 line-clamp-2 text-xs leading-5 text-gray-500 dark:text-gray-400">
											{assistant.description}
										</div>
									{/if}
								</div>
							</button>
						</div>
					{/each}

					{#if templatesPending}
						{#each Array(Math.max(0, Math.min(MAX_FEATURED_ASSISTANTS, favoriteRefs.length) - featuredItems.length)) as _}
							<div
								class="min-h-[76px] rounded-2xl border border-gray-200/70 bg-gray-50/90 dark:border-gray-700/60 dark:bg-gray-900/50"
								aria-hidden="true"
								data-featured-pending
							></div>
						{/each}
					{/if}
					{#if editMode && featuredItems.length < MAX_FEATURED_ASSISTANTS}
						<button
							class="flex min-h-[104px] items-center justify-center rounded-2xl border border-dashed border-gray-300/80 bg-transparent text-gray-400 transition hover:border-primary-300 hover:text-primary-500 dark:border-gray-700/80 dark:text-gray-500 dark:hover:border-primary-700 dark:hover:text-primary-400"
							on:click={() => {
								showPickerModal = true;
							}}
						>
							<div class="flex flex-col items-center gap-2">
								<div class="rounded-full border border-current p-1">
									<Plus className="size-4" />
								</div>
								<div class="text-xs font-medium">
									{tr('添加助手', 'Add Assistant')}
								</div>
							</div>
						</button>
					{/if}
				</div>

				{#if !editMode && featuredItems.length === 0 && !templatesPending}
					<div class="mt-2 rounded-2xl border border-dashed border-gray-200/80 px-4 py-8 text-center text-sm text-gray-500 dark:border-gray-700/70 dark:text-gray-500">
						{tr(
							'暂无精选助手，点击右上角“管理”即可添加',
							'No featured assistants yet. Click "Manage" in the top-right corner to add one.'
						)}
					</div>
				{/if}

				{#if editMode}
					<div class="mt-3 flex items-center justify-between px-1">
						<div class="text-xs text-gray-500 dark:text-gray-500">
							{tr('最多 {{count}} 个精选助手', 'Up to {{count}} featured assistants', {
								count: MAX_FEATURED_ASSISTANTS
							})}
						</div>
						<button
							class="text-xs font-medium text-gray-500 transition hover:text-primary-600 dark:text-gray-400 dark:hover:text-primary-400"
							on:click={handleResetFeaturedAssistants}
						>
							{tr('恢复默认', 'Restore Defaults')}
						</button>
					</div>
				{/if}
			</div>
		</div>
	{/if}
	{#if $selectedAssistantScene}
		<div
			class="mx-auto mt-4 w-full max-w-4xl px-2.5 font-primary"
			in:fade={{ duration: 200, delay: 200 }}
		>
			<AssistantScenePlaceholder assistant={$selectedAssistantScene} />
		</div>
	{:else}
		<div
			class="mx-auto w-full max-w-4xl px-2.5 font-primary {!activeAssistant && onActivateAssistant && ($settings?.showFeaturedAssistantsOnHome ?? true) ? 'mt-4' : 'mt-2'}"
			in:fade={{ duration: 200, delay: 200 }}
		>
			<div>
				<Suggestions
					suggestionPrompts={atSelectedModel?.info?.meta?.suggestion_prompts ??
						models[selectedModelIdx]?.info?.meta?.suggestion_prompts ??
						$config?.default_prompt_suggestions ??
						[]}
					inputValue={prompt}
					on:select={(e) => {
						selectSuggestionPrompt(e.detail);
					}}
				/>
			</div>
		</div>
	{/if}
</div>

{#if AssistantPicker}
<svelte:component
	this={AssistantPicker}
	bind:show={showPickerModal}
	excludeIds={favoriteRefs}
	on:select={(e) => {
		const picked = e.detail;
		if (!picked?.ref) {
			return;
		}
		if (picked.ref.startsWith('model:')) {
			const snapshot = toChatAssistantSnapshot({ ...picked, id: picked.ref });
			if (snapshot) modelSnapshots = { ...modelSnapshots, [picked.ref]: snapshot };
		}
		addFeaturedAssistant(picked.ref);
	}}
/>
{/if}
