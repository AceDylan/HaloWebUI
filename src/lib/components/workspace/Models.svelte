<script lang="ts">
	import LoadFailed from '$lib/components/common/LoadFailed.svelte';
	import { marked } from 'marked';

	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import Sortable from 'sortablejs';

	import fileSaver from 'file-saver';
	const { saveAs } = fileSaver;

	import { onDestroy, onMount, getContext, tick } from 'svelte';
	import { trackShiftKey } from '$lib/utils/shift-key';
	import { goto } from '$app/navigation';
	const i18n = getContext('i18n');

	import { WEBUI_NAME, user, settings } from '$lib/stores';
	import {
		createNewModel,
		deleteModelById,
		getModels as getWorkspaceModels,
		toggleModelById,
		updateModelById
	} from '$lib/apis/models';

	import { refreshModels } from '$lib/services/models';
	import { getGroups } from '$lib/apis/groups';

	import EllipsisHorizontal from '../icons/EllipsisHorizontal.svelte';
	import ModelMenu from './Models/ModelMenu.svelte';
	import ModelDeleteConfirmDialog from '../common/ConfirmDialog.svelte';
	import Tooltip from '../common/Tooltip.svelte';
	import GarbageBin from '../icons/GarbageBin.svelte';
	import Search from '../icons/Search.svelte';
	import Plus from '../icons/Plus.svelte';
	import ChevronRight from '../icons/ChevronRight.svelte';
	import Switch from '../common/Switch.svelte';
	import Spinner from '../common/Spinner.svelte';
	import StarcoreEmpty from '$lib/components/scifi/StarcoreEmpty.svelte';
	import { capitalizeFirstLetter } from '$lib/utils';
	import { getModelChatDisplayName, getModelDisplayParts } from '$lib/utils/model-display';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import Dropdown from '$lib/components/common/Dropdown.svelte';
	import { DropdownMenu } from 'bits-ui';
	import { flyAndScale } from '$lib/utils/transitions';
	import ArrowUpTray from '$lib/components/icons/ArrowUpTray.svelte';
	import ArrowDownTray from '$lib/components/icons/ArrowDownTray.svelte';
	import { cloneSettingsSnapshot } from '$lib/utils/settings-dirty';
	import {
		archiveAssistant,
		getAssistantStats,
		sourceLabel,
		type AssistantUsageStat
	} from '$lib/apis/assistant-library';
	import { playOn } from '$lib/components/orbit/on';
	import {
		dormantOf,
		matchesDexFilter,
		rankOf,
		type DexFilter
	} from '$lib/components/orbit/assistant-dex';
	import { tasteOf } from '$lib/components/orbit/blind';
	import { closeSave, openSave, save } from '$lib/components/orbit/save';
	import AssistantDexBar from '$lib/components/orbit/AssistantDexBar.svelte';
	import {
		assistantArchived,
		assistantSource,
		assistantSourceKind,
		assistantVersion,
		modelRef,
		rowMeta,
		startChatHref,
		workbenchHref,
		type WorkbenchTarget
	} from '$lib/utils/assistant-library';
	import {
		normalizeFavoriteRefs,
		sortFavoritesFirst,
		toggleFavorite
	} from '$lib/utils/assistant-favorites';
	import { translateWithDefault } from '$lib/i18n';
	import AssistantVersionsModal from './AssistantVersionsModal.svelte';
	import Star from '../icons/Star.svelte';

	const tr = (zh: string, en: string, options: Record<string, any> = {}) =>
		translateWithDefault($i18n, zh, en, options);

	let shiftKey = false;

	let importFiles;
	let showMoreMenu = false;
	let modelsImportInputElement: HTMLInputElement;
	let loaded = false;

	let models = [];

	let filteredModels = [];
	let selectedModel = null;

	let showModelDeleteConfirm = false;

	let group_ids = [];
	let visibilityFilter = 'all'; // 'all' | 'public' | 'private'
	// Who made it: all | manual | answer | team | discuss | builtin (see utils/assistant-library)
	let sourceFilter = 'all';
	// Archived assistants are inactive rows the list API still returns; kept out unless asked.
	let showArchived = false;

	let showVersions = false;
	let versionsModelId: string | null = null;
	let dexFilter: DexFilter = 'all';
	let dexStats: Record<string, AssistantUsageStat> = {};
	let dexReady = false;
	let dexAttempted = false;
	let saveOpenedOwner = '';

	$: favoriteRefs = normalizeFavoriteRefs($settings?.assistantFavorites);
	$: archivedCount = (models ?? []).filter((m) => assistantArchived(rowMeta(m))).length;

	const canWriteModel = (model) => {
		if ($user?.role === 'admin') return true;
		if (model?.user_id === $user?.id) return true;

		const writeAccess = model?.access_control?.write ?? {};
		return (
			(writeAccess?.user_ids ?? []).includes($user?.id) ||
			(writeAccess?.group_ids ?? []).some((groupId) => group_ids.includes(groupId))
		);
	};

	const getModelFormPayload = (model) => {
		const info = cloneSettingsSnapshot(model?.info ?? model ?? {});
		delete info.user;

		return {
			id: model.id,
			base_model_id: info?.base_model_id ?? model?.base_model_id ?? null,
			name: model.name,
			params: info?.params ?? model?.params ?? {},
			meta: {
				...(model?.meta ?? {}),
				...(info?.meta ?? {})
			},
			access_control:
				info?.access_control !== undefined ? info.access_control : (model?.access_control ?? null),
			is_active: info?.is_active ?? model?.is_active ?? true
		};
	};

	$: activeLibraryRows = (models ?? []).filter((m) => !assistantArchived(rowMeta(m)));
	$: if (!$playOn && dexFilter !== 'all') dexFilter = 'all';
	$: if (loaded && $playOn && !dexAttempted) loadDex();
	$: if (models) {
		const matched = models.filter((m) => {
			const meta = rowMeta(m);
			const matchesSearch =
				searchValue === '' ||
				getModelChatDisplayName(m).toLowerCase().includes(searchValue.toLowerCase());

			const matchesVisibility =
				visibilityFilter === 'all' ||
				(visibilityFilter === 'public' && m.access_control == null) ||
				(visibilityFilter === 'private' && m.access_control != null);

			const matchesSource = sourceFilter === 'all' || assistantSourceKind(meta) === sourceFilter;
			const matchesArchive = showArchived || !assistantArchived(meta);
			const matchesDex = !$playOn || !dexReady || matchesDexFilter(dexFilter, m, dexStats);

			return matchesSearch && matchesVisibility && matchesSource && matchesArchive && matchesDex;
		});
		filteredModels = sortFavoritesFirst(matched, (m) => modelRef(m.id), favoriteRefs);
	}

	let searchValue = '';

	/** the ones shown under 长期吃灰 that are still on */
	$: idleOn = dexFilter === 'dormant' ? filteredModels.filter((m) => m.is_active && canWriteModel(m)) : [];
	let stoppingIdle = false;
	async function stopIdle() {
		if (stoppingIdle || !idleOn.length) return;
		const list = [...idleOn];
		if (!window.confirm(`把这 ${list.length} 个很久没用的助手停用？\n\n${list.map((m) => getModelChatDisplayName(m)).join('、')}\n\n停用后聊天里选不到它们，随时能在这里一个个打开。`)) return;
		stoppingIdle = true;
		let stopped = 0;
		for (const m of list) {
			try {
				// what the call does is turn it over: one that was off after all is turned back
				const now = await toggleModelById(localStorage.token, m.id);
				if (now?.is_active) await toggleModelById(localStorage.token, m.id);
				stopped++;
			} catch {
				// Somebody else's: it stays as it is, and is counted below.
			}
		}
		stoppingIdle = false;
		if (stopped) toast.success(`停用了 ${stopped} 个${stopped < list.length ? `，${list.length - stopped} 个没停成` : ''}`);
		else toast.error('一个都没停成，可能没有改它们的权限');
		await refreshWorkspaceModelList();
	}

	const refreshWorkspaceModelList = async () => {
		await refreshModels(localStorage.token, { force: true, reason: 'workspace-models' });
		models = await getWorkspaceModels(localStorage.token);
	};

	const deleteModelHandler = async (model) => {
		const res = await deleteModelById(localStorage.token, model.id).catch((e) => {
			toast.error(formatError(e));
			return null;
		});

		if (res) {
			toast.success($i18n.t(`Deleted {{name}}`, { name: model.id }));
			await refreshWorkspaceModelList();
		}
	};

	const cloneModelHandler = async (model) => {
		const modelInfo = model?.info ?? model;
		sessionStorage.model = JSON.stringify({
			...modelInfo,
			id: `${model.id}-clone`,
			name: `${model.name} (Clone)`
		});
		goto('/workspace/models/create');
	};

	const shareModelHandler = async (model) => {
		toast.success($i18n.t('Redirecting you to Open WebUI Community'));

		const url = 'https://openwebui.com';

		const tab = await window.open(`${url}/models/create`, '_blank');

		const messageHandler = (event) => {
			if (event.origin !== url) return;
			if (event.data === 'loaded') {
				tab.postMessage(JSON.stringify(model), '*');
				window.removeEventListener('message', messageHandler);
			}
		};

		window.addEventListener('message', messageHandler, false);
	};

	const hideModelHandler = async (model) => {
		const info = getModelFormPayload(model);

		info.meta = {
			...info.meta,
			hidden: !(info?.meta?.hidden ?? false)
		};

		console.log(info);

		const res = await updateModelById(localStorage.token, info.id, info).catch((e) => {
			toast.error(formatError(e));
			return null;
		});

		if (res) {
			toast.success(
				info.meta.hidden
					? tr('「{{name}}」已在模型菜单中隐藏（工作台仍可选用）', '{{name}} is hidden from the model menus (workbenches can still pick it)', { name: info.name })
					: tr('「{{name}}」已在模型菜单中显示', '{{name}} is shown in the model menus', { name: info.name })
			);
			await refreshWorkspaceModelList();
		}
	};

	/** Show / hide every listed assistant in the model menus. */
	const setAllHidden = async (hidden: boolean) => {
		let count = 0;
		for (const model of filteredModels) {
			const info = getModelFormPayload(model);
			if (Boolean(info?.meta?.hidden) !== hidden) {
				info.meta = { ...info.meta, hidden };
				const res = await updateModelById(localStorage.token, info.id, info).catch(() => null);
				if (res) count++;
			}
		}
		if (count > 0) {
			toast.success(
				hidden
					? tr('已在模型菜单中隐藏 {{count}} 个助手', '{{count}} assistants hidden from the model menus', { count })
					: tr('已在模型菜单中显示 {{count}} 个助手', '{{count}} assistants shown in the model menus', { count })
			);
			await refreshWorkspaceModelList();
		}
	};

	const toggleFavoriteHandler = async (model) => {
		try {
			await toggleFavorite(modelRef(model.id));
		} catch (e) {
			toast.error(tr('收藏没有保存：{{error}}', 'Favourite not saved: {{error}}', { error: `${(e as any)?.message ?? e}` }));
		}
	};

	const archiveHandler = async (model) => {
		const archived = !assistantArchived(rowMeta(model));
		try {
			await archiveAssistant(localStorage.token, model.id, archived);
			toast.success(
				archived
					? tr('「{{name}}」已归档', '{{name}} archived', { name: model.name })
					: tr('「{{name}}」已恢复', '{{name}} restored', { name: model.name })
			);
			await refreshWorkspaceModelList();
		} catch (e) {
			toast.error(`${(e as any)?.message ?? e}`);
		}
	};

	const useInHandler = (model, target: WorkbenchTarget) => {
		goto(workbenchHref(target, modelRef(model.id)));
	};

	const downloadModels = async (models) => {
		let blob = new Blob([JSON.stringify(models)], {
			type: 'application/json'
		});
		saveAs(blob, `models-export-${Date.now()}.json`);
	};

	const exportModelHandler = async (model) => {
		let blob = new Blob([JSON.stringify([model])], {
			type: 'application/json'
		});
		saveAs(blob, `${model.id}-${Date.now()}.json`);
	};

	// A failed load says so and offers to retry instead of a spinner that never ends.
	let loadError = '';
	const loadDex = () => {
		if (!$playOn || dexAttempted) return;
		dexAttempted = true;
		const uid = $user?.id ?? '';
		if (uid && saveOpenedOwner !== uid) {
			if (saveOpenedOwner) closeSave(saveOpenedOwner);
			saveOpenedOwner = uid;
			void openSave(uid).catch(() => undefined);
		}
		void getAssistantStats(localStorage.token)
			.then((res) => {
				dexStats = res?.stats ?? {};
				dexReady = true;
			})
			.catch(() => {
				dexReady = false;
			});
	};

	const load = async () => {
		loadError = '';
		try {
			models = await getWorkspaceModels(localStorage.token);
			let groups = await getGroups(localStorage.token);
			group_ids = groups.map((group) => group.id);

			loaded = true;
			loadDex();
		} catch (error) {
			loadError = formatError(error);
		}
	};
	onMount(load);
	onDestroy(() => {
		if (saveOpenedOwner) {
			closeSave(saveOpenedOwner);
			saveOpenedOwner = '';
		}
	});

	// Shift held: delete without asking (synchronous, so the listeners go with the page)
	onMount(() => trackShiftKey((down) => (shiftKey = down)));
</script>

<svelte:head>
	<title>
		{$i18n.t('Assistants')} | {$WEBUI_NAME}
	</title>
</svelte:head>

{#if loaded}
	<AssistantVersionsModal
		bind:show={showVersions}
		modelId={versionsModelId}
		onRestored={refreshWorkspaceModelList}
	/>

	<ModelDeleteConfirmDialog
		bind:show={showModelDeleteConfirm}
		on:confirm={() => {
			deleteModelHandler(selectedModel);
		}}
	/>

	<div class="space-y-4">
		{#if $playOn && dexReady && activeLibraryRows.length > 0}
			<AssistantDexBar
				rows={activeLibraryRows}
				stats={dexStats}
				bind:filter={dexFilter}
				ready={Boolean(saveOpenedOwner)}
			/>
		{/if}
		<div class="workspace-toolbar-row">
			<div class="workspace-count-pill">
				{filteredModels.length} {$i18n.t('Assistants')}
			</div>
			{#if idleOn.length}
				<button type="button" class="workspace-chip" disabled={stoppingIdle} on:click={stopIdle} data-halo-dex-stop-idle>
					{stoppingIdle ? '正在停用…' : `把这 ${idleOn.length} 个一起停用`}
				</button>
			{/if}

			<div class="workspace-toolbar">
					<div class="workspace-search workspace-toolbar-search">
						<Search className="size-4 text-gray-400" />
						<input
							class="w-full bg-transparent text-sm outline-hidden"
							bind:value={searchValue}
							placeholder={$i18n.t('Search Assistants')}
						/>
					</div>

					<div class="workspace-toolbar-actions">
						<HaloSelect
							bind:value={visibilityFilter}
							options={[
								{ value: 'all', label: $i18n.t('All') },
								{ value: 'public', label: $i18n.t('Public') },
								{ value: 'private', label: $i18n.t('Private') }
							]}
							className="w-fit max-w-full text-xs"
						/>

						<HaloSelect
							bind:value={sourceFilter}
							options={[
								{ value: 'all', label: tr('全部来源', 'All sources') },
								{ value: 'manual', label: sourceLabel('manual') },
								{ value: 'answer', label: sourceLabel('answer') },
								{ value: 'team', label: sourceLabel('team') },
								{ value: 'discuss', label: sourceLabel('discuss') },
								{ value: 'builtin', label: sourceLabel('builtin:') }
							]}
							className="w-fit max-w-full text-xs"
						/>

						{#if archivedCount > 0 || showArchived}
							<button
								type="button"
								class="workspace-icon-button px-3 py-2 text-xs {showArchived
									? '!bg-gray-900/[0.06] dark:!bg-white/[0.1]'
									: ''}"
								aria-pressed={showArchived}
								data-show-archived
								on:click={() => (showArchived = !showArchived)}
							>
								{tr('显示已归档', 'Show archived')}
								<span class="tabular-nums text-gray-400">{archivedCount}</span>
							</button>
						{/if}

						{#if $user?.role === 'admin' && filteredModels.length > 0}
							<Tooltip content={tr('全部在模型菜单中显示', 'Show all in the model menus')}>
								<button
									class="workspace-icon-button px-3 py-2"
									aria-label={tr('全部在模型菜单中显示', 'Show all in the model menus')}
									data-show-all
									on:click={() => setAllHidden(false)}
								>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										fill="none"
										viewBox="0 0 24 24"
										stroke-width="1.5"
										stroke="currentColor"
										class="size-4"
									>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"
										/>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
										/>
									</svg>
								</button>
							</Tooltip>

							<Tooltip content={tr('全部在模型菜单中隐藏（工作台仍可选用）', 'Hide all from the model menus (workbenches can still pick them)')}>
								<button
									class="workspace-icon-button px-3 py-2"
									aria-label={tr('全部在模型菜单中隐藏', 'Hide all from the model menus')}
									data-hide-all
									on:click={() => setAllHidden(true)}
								>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										fill="none"
										viewBox="0 0 24 24"
										stroke-width="1.5"
										stroke="currentColor"
										class="size-4"
									>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"
										/>
									</svg>
								</button>
							</Tooltip>
						{/if}

						{#if $user?.role === 'admin'}
							<Dropdown bind:show={showMoreMenu} side="bottom" align="end">
								<Tooltip content={$i18n.t('More')}>
									<button
										type="button"
										class="workspace-icon-button px-3 py-2"
										aria-label={$i18n.t('More')}
										aria-haspopup="menu"
										aria-expanded={showMoreMenu}
									>
										<EllipsisHorizontal className="size-4" strokeWidth="2" />
									</button>
								</Tooltip>

								<div slot="content">
									<DropdownMenu.Content
										class="workspace-menu-content"
										sideOffset={8}
										side="bottom"
										align="end"
										transition={flyAndScale}
									>
										<DropdownMenu.Item
											class="workspace-menu-item"
											on:click={() => {
												showMoreMenu = false;
												modelsImportInputElement.click();
											}}
										>
											<ArrowUpTray className="size-4 shrink-0" strokeWidth="2" />
											<span>{$i18n.t('Import Assistants')}</span>
										</DropdownMenu.Item>
										{#if models.length}
											<DropdownMenu.Item
												class="workspace-menu-item"
												on:click={async () => {
													showMoreMenu = false;
													downloadModels(models);
												}}
											>
												<ArrowDownTray className="size-4 shrink-0" strokeWidth="2" />
												<span>{$i18n.t('Export Assistants')}</span>
											</DropdownMenu.Item>
										{/if}
									</DropdownMenu.Content>
								</div>
							</Dropdown>
						{/if}

						<a class="workspace-primary-button" href="/workspace/models/create">
							<Plus className="size-4" />
							<span>{$i18n.t('Create')}</span>
						</a>
					</div>
				</div>
			</div>

			{#if filteredModels.length > 0}
			<div class="grid gap-3 lg:grid-cols-2 xl:grid-cols-3" id="model-list">
		{#each filteredModels as model (model.id)}
			{@const meta = rowMeta(model)}
			{@const archived = assistantArchived(meta)}
			{@const favorite = favoriteRefs.includes(modelRef(model.id))}
			{@const stat = dexStats[model.id]}
			{@const rank = $playOn && dexReady ? rankOf(stat?.total_uses ?? 0) : null}
			{@const dormant = $playOn && dexReady ? dormantOf(stat, model.created_at) : null}
			{@const blindTaste = $playOn && dexReady ? tasteOf($save, 'd', model.id) : null}
			<div
				class="glass-item flex flex-col cursor-pointer w-full px-4 py-3 transition {rank?.key === 'unlit'
					? 'opacity-85'
					: ''}"
				data-halo-card
				id="model-item-{model.id}"
			>
				<div class="flex gap-4 mt-0.5 mb-0.5">
					<div class=" w-[44px]">
						<div
							class=" rounded-xl object-cover {model.is_active
								? ''
								: 'opacity-50 dark:opacity-50'} "
						>
							<img
								src={model?.meta?.profile_image_url ?? '/static/favicon.png'}
								alt="modelfile profile"
								class=" rounded-xl w-full h-auto object-cover {model?.meta?.profile_image_url
									? ''
									: 'dark:invert'}"
							/>
						</div>
					</div>

					<a
						class=" flex flex-1 cursor-pointer w-full"
						href={`/?models=${encodeURIComponent(model.id)}`}
					>
						<div class=" flex-1 self-center {model.is_active ? '' : 'text-gray-500'}">
							<Tooltip
								content={marked.parse(
									model?.meta?.description ?? model?.originalId ?? model?.original_id ?? model.id
								)}
								className=" w-fit"
								placement="top-start"
							>
								<div class="flex min-w-0 items-baseline gap-1.5">
									<div class="min-w-0 font-semibold line-clamp-1">{getModelDisplayParts(model).base}</div>
									{#if getModelDisplayParts(model).connection}
										<span class="shrink-0 text-2xs font-medium text-gray-500 dark:text-gray-400">
											{getModelDisplayParts(model).connection}
										</span>
									{/if}
								</div>
							</Tooltip>

								<div class="flex gap-1 text-xs overflow-hidden">
									<div class="line-clamp-1">
										{#if (model?.meta?.description ?? '').trim()}
											{model?.meta?.description}
										{:else}
											{model?.originalId ?? model?.original_id ?? model.id}
										{/if}
									</div>
								</div>

								<div class="mt-1.5 flex flex-wrap items-center gap-1" data-assistant-badges>
									<span class="halo-chip" data-source={assistantSourceKind(meta)}>{sourceLabel(assistantSource(meta))}</span>
									<span class="halo-chip tabular-nums">v{assistantVersion(meta)}</span>
									{#if meta.hidden}
										<span
											class="halo-chip"
											data-hidden-badge
											title={tr('不出现在模型菜单里；精答、协作台、讨论台仍可选用', 'Not in the model menus; the workbenches can still pick it')}
										>{tr('菜单中隐藏', 'Hidden in menus')}</span>
									{/if}
									{#if archived}
										<span class="halo-chip" data-archived-badge>{tr('已归档', 'Archived')}</span>
									{/if}
									{#if rank}
										<span
											class="halo-chip tabular-nums {rank.key === 'ace'
												? '!bg-amber-100 !text-amber-900 dark:!bg-amber-900/40 dark:!text-amber-200'
												: rank.key === 'vet'
													? '!bg-violet-100 !text-violet-900 dark:!bg-violet-900/40 dark:!text-violet-200'
													: rank.key === 'unlit'
														? 'opacity-70'
														: ''}"
											data-dex-rank={rank.key}
											title={stat?.total_uses
												? `聊天 ${stat.chat_uses} · 精答 ${stat.answer_uses} · 讨论 ${stat.discuss_uses}`
												: '还没派过活，用一次即可点亮'}
										>
											{rank.level > 0 ? `Lv.${rank.level} ${rank.title} · ${stat?.total_uses ?? 0}次` : rank.title}
										</span>
									{/if}
									{#if blindTaste && blindTaste.shown > 0}
										<span class="halo-chip tabular-nums" data-dex-taste>
											盲选 {blindTaste.won}/{blindTaste.shown}
										</span>
									{/if}
									{#if dormant?.dormant}
										<span
											class="halo-chip tabular-nums !bg-gray-100 !text-gray-600 dark:!bg-gray-800 dark:!text-gray-300"
											data-dex-dormant
										>
											吃灰 {dormant.days} 天
										</span>
									{/if}
								</div>
							</div>
						</a>
					</div>

				<div class="flex justify-between items-center -mb-0.5 px-0.5">
					<div class=" text-xs mt-0.5">
						<Tooltip
							content={model?.user?.email ?? (model?.user_id === $user?.id ? $user?.email : $i18n.t('Deleted User'))}
							className="flex shrink-0"
							placement="top-start"
						>
							<div class="shrink-0 text-gray-500">
								{$i18n.t('By {{name}}', {
									name: capitalizeFirstLetter(
										model?.user?.name ??
											model?.user?.email ??
											(model?.user_id === $user?.id
												? ($user?.name ?? $user?.email)
												: $i18n.t('Deleted User'))
									)
								})}
							</div>
						</Tooltip>
					</div>

					<div class="flex flex-row gap-0.5 items-center">
						<Tooltip content={favorite ? tr('取消收藏', 'Unfavourite') : tr('收藏（显示在首页精选助手）', 'Favourite (shown on the home page)')}>
							<button
								class="self-center w-fit text-sm p-2 rounded-xl hover:bg-black/5 dark:hover:bg-white/5 {favorite
									? 'text-amber-600 dark:text-amber-400'
									: 'text-gray-400 dark:text-gray-500 hover:text-gray-700 dark:hover:text-gray-200'}"
								type="button"
								aria-pressed={favorite}
								aria-label={favorite ? tr('取消收藏', 'Unfavourite') : tr('收藏', 'Favourite')}
								data-favorite={model.id}
								on:click={() => toggleFavoriteHandler(model)}
							>
								<Star className="size-4 {favorite ? 'fill-current' : ''}" strokeWidth="1.8" />
							</button>
						</Tooltip>
						{#if shiftKey}
							<Tooltip content={$i18n.t('Delete')}>
								<button
									class="self-center w-fit text-sm px-2 py-2 dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-xl"
									type="button"
									on:click={() => {
										deleteModelHandler(model);
									}}
								>
									<GarbageBin />
								</button>
							</Tooltip>
							{:else}
								{#if canWriteModel(model)}
									<a
										class="self-center w-fit text-sm px-2 py-2 dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-xl"
									type="button"
									href={`/workspace/models/edit?id=${encodeURIComponent(model.id)}`}
								>
									<svg
										xmlns="http://www.w3.org/2000/svg"
										fill="none"
										viewBox="0 0 24 24"
										stroke-width="1.5"
										stroke="currentColor"
										class="w-4 h-4"
									>
										<path
											stroke-linecap="round"
											stroke-linejoin="round"
											d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L6.832 19.82a4.5 4.5 0 0 1-1.897 1.13l-2.685.8.8-2.685a4.5 4.5 0 0 1 1.13-1.897L16.863 4.487Zm0 0L19.5 7.125"
										/>
									</svg>
								</a>
							{/if}

							<ModelMenu
								user={$user}
								{model}
								shareHandler={() => {
									shareModelHandler(model);
								}}
								cloneHandler={() => {
									cloneModelHandler(model);
								}}
								exportHandler={() => {
									exportModelHandler(model);
								}}
								hideHandler={() => {
									hideModelHandler(model);
								}}
								hidden={Boolean(meta.hidden)}
								{archived}
								canWrite={canWriteModel(model)}
								startChatHandler={() => goto(startChatHref(model.id))}
								useInHandler={(target) => useInHandler(model, target)}
								versionsHandler={() => {
									versionsModelId = model.id;
									showVersions = true;
								}}
								archiveHandler={() => archiveHandler(model)}
								deleteHandler={() => {
									selectedModel = model;
									showModelDeleteConfirm = true;
								}}
								onClose={() => {}}
							>
								<button
									class="self-center w-fit text-sm p-1.5 dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-xl"
									type="button"
								>
									<EllipsisHorizontal className="size-5" />
								</button>
							</ModelMenu>

							<div class="ml-1 {archived ? 'hidden' : ''}">
								<Tooltip content={model.is_active ? $i18n.t('Enabled') : $i18n.t('Disabled')}>
									<Switch
										bind:state={model.is_active}
										on:change={async (e) => {
											await toggleModelById(localStorage.token, model.id);
											await refreshWorkspaceModelList();
										}}
									/>
								</Tooltip>
							</div>
						{/if}
					</div>
				</div>
			</div>
		{/each}
			</div>
			{:else}
			<StarcoreEmpty
				message={searchValue
					? $i18n.t('No assistants found matching your search')
					: $i18n.t('No assistants yet. Create your first assistant to get started.')}
				showAction={!searchValue}
				href="/workspace/models/create"
			/>
			{/if}
	</div>

	{#if $user?.role === 'admin'}
		<input
			id="models-import-input"
			bind:this={modelsImportInputElement}
			bind:files={importFiles}
			type="file"
			accept=".json"
			hidden
			on:change={() => {
				console.log(importFiles);

				let reader = new FileReader();
				reader.onload = async (event) => {
					let savedModels = JSON.parse(event.target.result);
					const existingModelIds = new Set((models ?? []).map((model) => model.id));
					console.log(savedModels);

					for (const model of savedModels) {
						if (model?.info ?? false) {
							if (existingModelIds.has(model.id)) {
								await updateModelById(localStorage.token, model.id, model.info).catch(
									(error) => {
										return null;
									}
								);
							} else {
								await createNewModel(localStorage.token, model.info).catch((error) => {
									return null;
								});
								existingModelIds.add(model.id);
							}
						} else {
							if (model?.id && model?.name) {
								await createNewModel(localStorage.token, model).catch((error) => {
									return null;
								});
							}
						}
					}

					await refreshWorkspaceModelList();
				};

				reader.readAsText(importFiles[0]);
			}}
		/>
	{/if}
{:else if loadError}
	<LoadFailed message={loadError} onRetry={load} />
{:else}
	<div class="w-full h-full flex justify-center items-center">
		<Spinner />
	</div>
{/if}
