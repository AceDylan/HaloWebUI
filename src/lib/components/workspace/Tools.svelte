<script lang="ts">
	import LoadFailed from '$lib/components/common/LoadFailed.svelte';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import fileSaver from 'file-saver';
	const { saveAs } = fileSaver;

	import { onMount, getContext } from 'svelte';
	import { trackShiftKey } from '$lib/utils/shift-key';
	import { WEBUI_NAME, config, prompts, tools as _tools, user } from '$lib/stores';

	import { goto } from '$app/navigation';
	import {
		createNewTool,
		deleteToolById,
		exportTools,
		getToolById,
		getToolList,
		getTools
	} from '$lib/apis/tools';
	import ArrowDownTray from '../icons/ArrowDownTray.svelte';
	import Tooltip from '../common/Tooltip.svelte';
	import ConfirmDialog from '../common/ConfirmDialog.svelte';
	import ToolMenu from './Tools/ToolMenu.svelte';
	import EllipsisHorizontal from '../icons/EllipsisHorizontal.svelte';
	import ValvesModal from './common/ValvesModal.svelte';
	import ManifestModal from './common/ManifestModal.svelte';
	import Heart from '../icons/Heart.svelte';
	import DeleteConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import GarbageBin from '../icons/GarbageBin.svelte';
	import Search from '../icons/Search.svelte';
	import Plus from '../icons/Plus.svelte';
	import ChevronRight from '../icons/ChevronRight.svelte';
	import Spinner from '../common/Spinner.svelte';
	import StarcoreEmpty from '$lib/components/scifi/StarcoreEmpty.svelte';
	import { capitalizeFirstLetter } from '$lib/utils';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import Dropdown from '$lib/components/common/Dropdown.svelte';
	import { DropdownMenu } from 'bits-ui';
	import { flyAndScale } from '$lib/utils/transitions';
	import ArrowUpTray from '$lib/components/icons/ArrowUpTray.svelte';

	const i18n = getContext('i18n');

	let shiftKey = false;
	let loaded = false;
	let showMoreMenu = false;

	let toolsImportInputElement: HTMLInputElement;
	let importFiles;

	let showConfirm = false;
	let query = '';

	let showManifestModal = false;
	let showValvesModal = false;
	let selectedTool = null;

	let showDeleteConfirm = false;

	let tools = [];
	let filteredItems = [];
	let sortBy = 'updated'; // 'name' | 'updated'

	const sortItems = (items: any[]) => {
		return [...items].sort((a, b) => {
			if (sortBy === 'name') return (a.name || '').localeCompare(b.name || '');
			return (b.updated_at || 0) - (a.updated_at || 0);
		});
	};

	$: filteredItems = sortItems(
		tools.filter(
			(t) =>
				query === '' ||
				t.name.toLowerCase().includes(query.toLowerCase()) ||
				t.id.toLowerCase().includes(query.toLowerCase())
		)
	);

	const shareHandler = async (tool) => {
		const item = await getToolById(localStorage.token, tool.id).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		toast.success($i18n.t('Redirecting you to Open WebUI Community'));

		const url = 'https://openwebui.com';

		const tab = await window.open(`${url}/tools/create`, '_blank');

		const messageHandler = (event) => {
			if (event.origin !== url) return;
			if (event.data === 'loaded') {
				tab.postMessage(JSON.stringify(item), '*');
				window.removeEventListener('message', messageHandler);
			}
		};

		window.addEventListener('message', messageHandler, false);
		console.log(item);
	};

	const cloneHandler = async (tool) => {
		const _tool = await getToolById(localStorage.token, tool.id).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (_tool) {
			sessionStorage.tool = JSON.stringify({
				..._tool,
				id: `${_tool.id}_clone`,
				name: `${_tool.name} (Clone)`
			});
			goto('/workspace/tools/create');
		}
	};

	const exportHandler = async (tool) => {
		const _tool = await getToolById(localStorage.token, tool.id).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (_tool) {
			let blob = new Blob([JSON.stringify([_tool])], {
				type: 'application/json'
			});
			saveAs(blob, `tool-${_tool.id}-export-${Date.now()}.json`);
		}
	};

	const deleteHandler = async (tool) => {
		const res = await deleteToolById(localStorage.token, tool.id).catch((error) => {
			toast.error(formatError(error));
			return null;
		});

		if (res) {
			toast.success($i18n.t('Tool deleted successfully'));
			await init();
		}
	};

	const init = async () => {
		tools = await getToolList(localStorage.token);
		_tools.set(await getTools(localStorage.token));
	};

	// A failed load says so and offers to retry instead of a spinner that never ends.
	let loadError = '';
	const load = async () => {
		loadError = '';
		try {
			await init();
			loaded = true;
		} catch (error) {
			loadError = formatError(error);
		}
	};
	onMount(load);

	// Shift held: delete without asking (synchronous, so the listeners go with the page)
	onMount(() => trackShiftKey((down) => (shiftKey = down)));
</script>

<svelte:head>
	<title>
		{$i18n.t('Tools')} | {$WEBUI_NAME}
	</title>
</svelte:head>

{#if loaded}
	<div class="space-y-4">
		<div class="workspace-toolbar-row">
			<div class="workspace-count-pill">
						{filteredItems.length} {$i18n.t('Tools')}
			</div>

				<div class="workspace-toolbar">
					<div class="workspace-search workspace-toolbar-search">
						<Search className="size-4 text-gray-400" />
						<input
							class="w-full bg-transparent text-sm outline-hidden"
							bind:value={query}
							placeholder={$i18n.t('Search Tools')}
						/>
					</div>

					<div class="workspace-toolbar-actions">
						<HaloSelect
							bind:value={sortBy}
							options={[
								{ value: 'updated', label: $i18n.t('Recently Updated') },
								{ value: 'name', label: $i18n.t('Name') }
							]}
							className="w-fit max-w-full text-xs"
						/>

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
												toolsImportInputElement.click();
											}}
										>
											<ArrowUpTray className="size-4 shrink-0" strokeWidth="2" />
											<span>{$i18n.t('Import Tools')}</span>
										</DropdownMenu.Item>
										{#if tools.length}
											<DropdownMenu.Item
												class="workspace-menu-item"
												on:click={async () => {
													showMoreMenu = false;
													const _tools = await exportTools(localStorage.token).catch((error) => {
														toast.error(formatError(error));
														return null;
													});

													if (_tools) {
														let blob = new Blob([JSON.stringify(_tools)], {
															type: 'application/json'
														});
														saveAs(blob, `tools-export-${Date.now()}.json`);
													}
												}}
											>
												<ArrowDownTray className="size-4 shrink-0" strokeWidth="2" />
												<span>{$i18n.t('Export Tools')}</span>
											</DropdownMenu.Item>
										{/if}
									</DropdownMenu.Content>
								</div>
							</Dropdown>
						{/if}

						<a class="workspace-primary-button" href="/workspace/tools/create">
							<Plus className="size-4" />
							<span>{$i18n.t('Create')}</span>
						</a>
					</div>
				</div>
		</div>

		<section class="min-w-0">
			{#if filteredItems.length > 0}
			<div class="grid gap-3 lg:grid-cols-2 xl:grid-cols-3">
				{#each filteredItems as tool}
					<div class="glass-item flex space-x-4 cursor-pointer w-full px-4 py-3 transition" data-halo-card>
				<a
					class=" flex flex-1 space-x-3.5 cursor-pointer w-full"
					href={`/workspace/tools/edit?id=${encodeURIComponent(tool.id)}`}
				>
					<div class="flex items-center text-left">
						<div class=" flex-1 self-center">
							<Tooltip content={tool?.meta?.description ?? ''} placement="top-start">
								<div class=" font-semibold flex items-center gap-1.5">
									<div
										class=" shrink-0 whitespace-nowrap text-xs font-bold px-1 rounded-sm uppercase bg-gray-500/20 text-gray-700 dark:text-gray-200"
									>
										TOOL
									</div>

									{#if tool?.meta?.manifest?.version}
										<div
											class="shrink-0 whitespace-nowrap text-xs font-bold px-1 rounded-sm bg-gray-500/20 text-gray-700 dark:text-gray-200"
										>
											v{tool?.meta?.manifest?.version ?? ''}
										</div>
									{/if}

									<div class="line-clamp-1">
										{tool.name}

										<span class=" text-gray-500 text-xs font-medium shrink-0">{tool.id}</span>
									</div>
								</div>
							</Tooltip>

							<div class="px-0.5">
								<div class="flex gap-1.5 mt-0.5 mb-0.5">
									<div class=" text-xs overflow-hidden text-ellipsis line-clamp-1">
										{tool.meta.description}
									</div>
								</div>

								<div class="text-xs text-gray-500 shrink-0">
									<Tooltip
										content={tool?.user?.email ?? $i18n.t('Deleted User')}
										className="flex shrink-0"
										placement="top-start"
									>
										{$i18n.t('By {{name}}', {
											name: capitalizeFirstLetter(
												tool?.user?.name ?? tool?.user?.email ?? $i18n.t('Deleted User')
											)
										})}
									</Tooltip>
								</div>
							</div>
						</div>
					</div>
				</a>
				<div class="flex flex-row gap-0.5 self-center">
					{#if shiftKey}
						<Tooltip content={$i18n.t('Delete')}>
							<button
								class="self-center w-fit text-sm px-2 py-2 dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-xl"
								type="button"
								on:click={() => {
									deleteHandler(tool);
								}}
							>
								<GarbageBin />
							</button>
						</Tooltip>
					{:else}
						{#if tool?.meta?.manifest?.funding_url ?? false}
							<Tooltip content="Support">
								<button
									class="self-center w-fit text-sm px-2 py-2 dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-xl"
									type="button"
									on:click={() => {
										selectedTool = tool;
										showManifestModal = true;
									}}
								>
									<Heart />
								</button>
							</Tooltip>
						{/if}

						<Tooltip content={$i18n.t('Valves')}>
							<button
								class="self-center w-fit text-sm px-2 py-2 dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-xl"
								type="button"
								on:click={() => {
									selectedTool = tool;
									showValvesModal = true;
								}}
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
										d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z"
									/>
									<path
										stroke-linecap="round"
										stroke-linejoin="round"
										d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
									/>
								</svg>
							</button>
						</Tooltip>

						<ToolMenu
							editHandler={() => {
								goto(`/workspace/tools/edit?id=${encodeURIComponent(tool.id)}`);
							}}
							shareHandler={() => {
								shareHandler(tool);
							}}
							cloneHandler={() => {
								cloneHandler(tool);
							}}
							exportHandler={() => {
								exportHandler(tool);
							}}
							deleteHandler={async () => {
								selectedTool = tool;
								showDeleteConfirm = true;
							}}
							onClose={() => {}}
						>
							<button
								class="self-center w-fit text-sm p-1.5 dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/5 rounded-xl"
								type="button"
							>
								<EllipsisHorizontal className="size-5" />
							</button>
						</ToolMenu>
					{/if}
				</div>
			</div>
				{/each}
			</div>
			{:else}
			<StarcoreEmpty
				message={query
					? $i18n.t('No tools found matching your search')
					: $i18n.t('No tools yet. Create your first tool to get started.')}
				actionLabel={query ? '' : $i18n.t('Create')}
				href="/workspace/tools/create"
			/>
			{/if}
		</section>

		{#if $user?.role === 'admin'}
			<input
				id="documents-import-input"
				bind:this={toolsImportInputElement}
				bind:files={importFiles}
				type="file"
				accept=".json"
				hidden
				on:change={() => {
					console.log(importFiles);
					showConfirm = true;
				}}
			/>
		{/if}

		{#if $config?.features.enable_community_sharing}
			<section class="space-y-3 pt-2">
				<div class="text-base font-semibold text-gray-900 dark:text-gray-100">
					{$i18n.t('Made by Open WebUI Community')}
				</div>

				<a
					class="glass-item flex cursor-pointer items-center justify-between w-full px-4 py-3 transition"
					href="https://openwebui.com/#open-webui-community"
					target="_blank"
				>
					<div class=" self-center">
						<div class=" font-semibold line-clamp-1">{$i18n.t('Discover a tool')}</div>
						<div class=" text-sm line-clamp-1 text-gray-500 dark:text-gray-400">
							{$i18n.t('Discover, download, and explore custom tools')}
						</div>
					</div>

					<div>
						<div>
							<ChevronRight />
						</div>
					</div>
				</a>
			</section>
		{/if}
	</div>

	<DeleteConfirmDialog
		bind:show={showDeleteConfirm}
		title={$i18n.t('Delete tool?')}
		on:confirm={() => {
			deleteHandler(selectedTool);
		}}
	>
		<div class=" text-sm text-gray-500">
			{$i18n.t('This will delete')} <span class="  font-semibold">{selectedTool.name}</span>.
		</div>
	</DeleteConfirmDialog>

	<ValvesModal bind:show={showValvesModal} type="tool" id={selectedTool?.id ?? null} />
	<ManifestModal bind:show={showManifestModal} manifest={selectedTool?.meta?.manifest ?? {}} />

	<ConfirmDialog
		bind:show={showConfirm}
		on:confirm={() => {
			const reader = new FileReader();
			reader.onload = async (event) => {
				const _tools = JSON.parse(event.target.result);
				console.log(_tools);

				for (const tool of _tools) {
					const res = await createNewTool(localStorage.token, tool).catch((error) => {
						toast.error(formatError(error));
						return null;
					});
				}

				toast.success($i18n.t('Tool imported successfully'));
				tools.set(await getTools(localStorage.token));
			};

			reader.readAsText(importFiles[0]);
		}}
	>
		<div class="text-sm text-gray-500">
			<div class=" bg-yellow-500/20 text-yellow-700 dark:text-yellow-200 rounded-lg px-4 py-3">
				<div>{$i18n.t('Please carefully review the following warnings:')}</div>

				<ul class=" mt-1 list-disc pl-4 text-xs">
					<li>
						{$i18n.t('Tools have a function calling system that allows arbitrary code execution')}.
					</li>
					<li>{$i18n.t('Do not install tools from sources you do not fully trust.')}</li>
				</ul>
			</div>

			<div class="my-3">
				{$i18n.t(
					'I acknowledge that I have read and I understand the implications of my action. I am aware of the risks associated with executing arbitrary code and I have verified the trustworthiness of the source.'
				)}
			</div>
		</div>
	</ConfirmDialog>
{:else if loadError}
	<LoadFailed message={loadError} onRetry={load} />
{:else}
	<div class="w-full h-full flex justify-center items-center">
		<Spinner />
	</div>
{/if}
