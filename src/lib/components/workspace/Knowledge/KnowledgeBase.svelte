<script lang="ts">
	import type { Writable } from 'svelte/store';
	import Fuse from 'fuse.js';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { v4 as uuidv4 } from 'uuid';
	import { PaneGroup, Pane, PaneResizer } from 'paneforge';

	import { onMount, getContext, onDestroy, tick } from 'svelte';
	const i18n: Writable<any> = getContext('i18n');

	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { mobile, showSidebar, knowledge as _knowledge, config, user } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';

	import { updateFileDataContentById, uploadFile, deleteFileById } from '$lib/apis/files';
	import {
		addFileToKnowledgeById,
		getKnowledgeById,
		type KnowledgeUpdateForm,
		getKnowledgeBases,
		removeFileFromKnowledgeById,
		syncKnowledgeDirectory,
		updateFileFromKnowledgeById,
		updateKnowledgeById
	} from '$lib/apis/knowledge';

	import { transcribeAudio } from '$lib/apis/audio';
	import { blobToFile } from '$lib/utils';
	import {
		getFileUploadDiagnostic,
		getLocalizedFileUploadDiagnostic,
		localizeFileUploadError
	} from '$lib/utils/file-upload-errors';
	import { processFile } from '$lib/apis/retrieval';

	import Spinner from '$lib/components/common/Spinner.svelte';
	import Files from './KnowledgeBase/Files.svelte';
	import AddFilesPlaceholder from '$lib/components/AddFilesPlaceholder.svelte';

	import AddContentMenu from './KnowledgeBase/AddContentMenu.svelte';
	import AddTextContentModal from './KnowledgeBase/AddTextContentModal.svelte';

	import { pickDirectoryFiles, replaceFromDirectory } from './directory-sync';
	import SyncConfirmDialog from '../../common/ConfirmDialog.svelte';
	import RichTextInput from '$lib/components/common/RichTextInput.svelte';
	import EllipsisVertical from '$lib/components/icons/EllipsisVertical.svelte';
	import Drawer from '$lib/components/common/Drawer.svelte';
	import ChevronLeft from '$lib/components/icons/ChevronLeft.svelte';
	import LockClosed from '$lib/components/icons/LockClosed.svelte';
	import AccessControlModal from '../common/AccessControlModal.svelte';
	import { FOLDABLE_MAX_WIDTH } from '$lib/utils/sidebar-layout';

	let largeScreen = true;

	let pane;
	let showSidepanel = true;
	let minSize = 0;

	type Knowledge = {
		id: string;
		user_id: string;
		name: string;
		description: string;
		access_control: any;
		data: {
			file_ids: string[];
		};
		files: any[];
	};

	let id = null;
	let knowledge: Knowledge | null = null;
	let query = '';

	let showAddTextContentModal = false;
	let showSyncConfirmModal = false;
	let showAccessControlModal = false;
	$: canManageAcl = !!knowledge && ($user?.role === 'admin' || knowledge.user_id === $user?.id);

	let inputFiles = null;

	let filteredItems = [];
	$: if (knowledge && knowledge.files) {
		fuse = new Fuse(knowledge.files, {
			keys: ['meta.name', 'name', 'meta.description']
		});
	}

	$: if (fuse) {
		filteredItems = query
			? fuse.search(query).map((e) => {
					return e.item;
				})
			: (knowledge?.files ?? []);
	}

	let selectedFile = null;
	let selectedFileId = null;

	$: if (selectedFileId) {
		const file = (knowledge?.files ?? []).find((file) => file.id === selectedFileId);
		if (file) {
			file.data = file.data ?? { content: '' };
			selectedFile = file;
		} else {
			selectedFile = null;
		}
	} else {
		selectedFile = null;
	}

	let fuse = null;
	let debounceTimeout = null;
	let mediaQuery;
	let dragged = false;

	const createFileFromText = (name, content) => {
		const blob = new Blob([content], { type: 'text/plain' });
		const file = blobToFile(blob, `${name}.txt`);

		console.log(file);
		return file;
	};

	const getUploadLocalizeOptions = () => ({
		isAdmin: $user?.role === 'admin'
	});

	const mergeKnowledgeWithLocalFiles = (nextKnowledge, excludeItemId: string | null = null) => {
		const transientFiles = (knowledge?.files ?? []).filter(
			(file) =>
				(file?.status === 'uploading' || file?.status === 'failed') &&
				file?.itemId !== excludeItemId
		);

		return {
			...nextKnowledge,
			files: [...(nextKnowledge?.files ?? []), ...transientFiles]
		};
	};

	const setKnowledgeUploadFailure = (tempItemId, error) => {
		const localized = getLocalizedFileUploadDiagnostic(
			error,
			$i18n.t.bind($i18n),
			getUploadLocalizeOptions()
		);
		const diagnostic = getFileUploadDiagnostic(error) ?? {
			code: localized.code,
			title: localized.title,
			message: localized.message,
			hint: localized.hint,
			blocking: localized.blocking
		};

		knowledge.files = (knowledge.files ?? []).map((item) =>
			item.itemId === tempItemId
				? {
						...item,
						status: 'failed',
						error: localized.message,
						errorTitle: localized.title,
						errorHint: localized.hint,
						diagnostic
					}
				: item
		);

		toast.error(localizeFileUploadError(error, $i18n.t.bind($i18n), getUploadLocalizeOptions()));
	};

	const uploadFileHandler = async (file) => {
		console.log(file);

		const tempItemId = uuidv4();
		const fileItem = {
			type: 'file',
			file: '',
			id: null,
			url: '',
			name: file.name,
			size: file.size,
			status: 'uploading',
			error: '',
			errorTitle: '',
			errorHint: '',
			diagnostic: null,
			itemId: tempItemId
		};

		if (fileItem.size == 0) {
			toast.error($i18n.t('You cannot upload an empty file.'));
			return null;
		}

		if (
			($config?.file?.max_size ?? null) !== null &&
			file.size > ($config?.file?.max_size ?? 0) * 1024 * 1024
		) {
			console.log('File exceeds max size limit:', {
				fileSize: file.size,
				maxSize: ($config?.file?.max_size ?? 0) * 1024 * 1024
			});
			toast.error(
				$i18n.t(`File size should not exceed {{maxSize}} MB.`, {
					maxSize: $config?.file?.max_size
				})
			);
			return;
		}

		knowledge.files = [...(knowledge.files ?? []), fileItem];

		try {
			const uploadedFile = await uploadFile(localStorage.token, file);

			if (uploadedFile) {
				if (uploadedFile.error) {
					toast.warning(
						localizeFileUploadError(
							uploadedFile.error,
							$i18n.t.bind($i18n),
							getUploadLocalizeOptions()
						)
					);
				}
				const added = await addFileHandler(uploadedFile, tempItemId);
				if (!added) {
					return;
				}
			} else {
				setKnowledgeUploadFailure(
					tempItemId,
					new Error($i18n.t('Failed to upload file.'))
				);
			}
		} catch (e) {
			setKnowledgeUploadFailure(tempItemId, e);
		}
	};

	const uploadDirectoryHandler = async () => {
		try {
			const files = await pickDirectoryFiles();
			for (const [index, file] of files.entries()) {
				await uploadFileHandler(file);
				toast.info(`Upload Progress: ${index + 1}/${files.length}`);
			}
		} catch (error) {
			if (error?.name !== 'AbortError') toast.error(formatError(error));
		}
	};

	let syncInProgress = false;
	let syncNews = '';
	const tellSync = (text: string) => {
		syncNews = text;
		toast.info(text, { id: 'knowledge-directory-sync' });
	};
	const syncDirectoryHandler = async () => {
		if (!knowledge || syncInProgress) return;
		const target = knowledge.id;
		const token = localStorage.token;
		const expected = [...(knowledge.data?.file_ids ?? [])];
		const stillCurrent = () => knowledge?.id === target && localStorage.token === token;
		let uploaded = 0;
		syncInProgress = true;
		syncNews = '';
		try {
			const result = await replaceFromDirectory({
				pick: pickDirectoryFiles,
				maxBytes: $config?.file?.max_size == null ? undefined : $config.file.max_size * 1024 * 1024,
				stillCurrent,
				upload: async file => {
					const receipt = await uploadFile(token, file);
					if (!receipt || typeof receipt !== 'object' || !('id' in receipt) || typeof receipt.id !== 'string') return null;
					tellSync(`已上传 ${++uploaded} 个文件`);
					return { id: receipt.id, error: 'error' in receipt ? receipt.error : undefined };
				},
				release: fid => deleteFileById(token, fid),
				publish: ids => {
					tellSync(`正在为 ${ids.length} 个文件建立索引…`);
					return syncKnowledgeDirectory<Knowledge>(token, target, expected, ids);
				}
			});
			if (result && stillCurrent()) {
				knowledge = result;
				selectedFileId = null;
				selectedFile = null;
				toast.success('目录同步完成');
			} else if (!result && stillCurrent()) {
				toast.info('未选择可同步的文件，知识库未更改');
			}
		} catch (error) {
			if (stillCurrent() && error?.name !== 'AbortError') toast.error(formatError(error));
		} finally {
			syncInProgress = false;
		}
	};

	const addFileHandler = async (uploadedFile, tempItemId) => {
		try {
			const updatedKnowledge = await addFileToKnowledgeById(
				localStorage.token,
				id,
				uploadedFile.id
			);
			if (updatedKnowledge) {
				knowledge = mergeKnowledgeWithLocalFiles(updatedKnowledge, tempItemId);
				if (updatedKnowledge?.warnings?.message) {
					toast.warning($i18n.t(updatedKnowledge.warnings.message));
				}
				toast.success($i18n.t('File added successfully.'));
				return true;
			}
		} catch (e) {
			if (uploadedFile?.id) {
				await deleteFileById(localStorage.token, uploadedFile.id).catch(() => null);
			}
			setKnowledgeUploadFailure(tempItemId, e);
			return false;
		}

		if (uploadedFile?.id) {
			await deleteFileById(localStorage.token, uploadedFile.id).catch(() => null);
		}
		setKnowledgeUploadFailure(tempItemId, new Error($i18n.t('Failed to add file.')));
		return false;
	};

	const deleteFileHandler = async (fileRef) => {
		if (!fileRef?.id) {
			knowledge.files = (knowledge.files ?? []).filter((file) => file.itemId !== fileRef?.itemId);
			return;
		}

		try {
			console.log('Starting file deletion process for:', fileRef.id);

			// Remove from knowledge base only
			const updatedKnowledge = await removeFileFromKnowledgeById(
				localStorage.token,
				id,
				fileRef.id
			);

			console.log('Knowledge base updated:', updatedKnowledge);

			if (updatedKnowledge) {
				knowledge = mergeKnowledgeWithLocalFiles(updatedKnowledge);
				toast.success($i18n.t('File removed successfully.'));
			}
		} catch (e) {
			console.error('Error in deleteFileHandler:', e);
			toast.error(formatError(e));
		}
	};

	const updateFileContentHandler = async () => {
		const fileId = selectedFile.id;
		const content = selectedFile.data.content;

		const res = updateFileDataContentById(localStorage.token, fileId, content).catch((e) => {
			toast.error(formatError(e));
		});

		const updatedKnowledge = await updateFileFromKnowledgeById(
			localStorage.token,
			id,
			fileId
		).catch((e) => {
			toast.error(formatError(e));
		});

		if (res && updatedKnowledge) {
			knowledge = updatedKnowledge;
			toast.success($i18n.t('File content updated successfully.'));
		}
	};

	const pendingFields = new Set<keyof KnowledgeUpdateForm>();
	const changeDebounceHandler = (field: keyof KnowledgeUpdateForm) => {
		pendingFields.add(field);
		if (debounceTimeout) {
			clearTimeout(debounceTimeout);
		}

		debounceTimeout = setTimeout(async () => {
			if (!knowledge) return;
			if (
				(pendingFields.has('name') && !knowledge.name.trim()) ||
				(pendingFields.has('description') && !knowledge.description.trim())
			) {
				toast.error($i18n.t('Please fill in all fields.'));
				return;
			}

			const changes: KnowledgeUpdateForm = {};
			if (pendingFields.has('name')) changes.name = knowledge.name;
			if (pendingFields.has('description')) changes.description = knowledge.description;
			if (pendingFields.has('access_control')) changes.access_control = knowledge.access_control;
			pendingFields.clear();
			const res = await updateKnowledgeById(localStorage.token, id, changes).catch((e) => {
				toast.error(formatError(e));
			});

			if (res) {
				toast.success($i18n.t('Knowledge updated successfully'));
				_knowledge.set(await getKnowledgeBases(localStorage.token));
			}
		}, 1000);
	};

	const handleMediaQuery = async (e) => {
		if (e.matches) {
			largeScreen = true;
		} else {
			largeScreen = false;
		}
	};

	const onDragOver = (e) => {
		e.preventDefault();

		// Check if a file is being draggedOver.
		if (e.dataTransfer?.types?.includes('Files')) {
			dragged = true;
		} else {
			dragged = false;
		}
	};

	const onDragLeave = () => {
		dragged = false;
	};

	const onDrop = async (e) => {
		e.preventDefault();
		dragged = false;

		if (e.dataTransfer?.types?.includes('Files')) {
			if (e.dataTransfer?.files) {
				const inputFiles = e.dataTransfer?.files;

				if (inputFiles && inputFiles.length > 0) {
					for (const file of inputFiles) {
						await uploadFileHandler(file);
					}
				} else {
					toast.error($i18n.t(`File not found.`));
				}
			}
		}
	};

	onMount(async () => {
		// files beside the editor from the desktop width (sidebar-layout.ts: 900)
		mediaQuery = window.matchMedia(`(min-width: ${FOLDABLE_MAX_WIDTH}px)`);

		mediaQuery.addEventListener('change', handleMediaQuery);
		handleMediaQuery(mediaQuery);

		// Select the container element you want to observe
		const container = document.getElementById('collection-container');

		// initialize the minSize based on the container width
		minSize = !largeScreen ? 100 : Math.floor((300 / container.clientWidth) * 100);

		// Create a new ResizeObserver instance
		const resizeObserver = new ResizeObserver((entries) => {
			for (let entry of entries) {
				const width = entry.contentRect.width;
				// calculate the percentage of 300
				const percentage = (300 / width) * 100;
				// set the minSize to the percentage, must be an integer
				minSize = !largeScreen ? 100 : Math.floor(percentage);

				if (showSidepanel) {
					if (pane && pane.isExpanded() && pane.getSize() < minSize) {
						pane.resize(minSize);
					}
				}
			}
		});

		// Start observing the container's size changes
		resizeObserver.observe(container);

		if (pane) {
			pane.expand();
		}

		id = $page.params.id;

		const res = await getKnowledgeById(localStorage.token, id).catch((e) => {
			toast.error(formatError(e));
			return null;
		});

		if (res) {
			knowledge = res;
		} else {
			goto('/workspace/knowledge');
		}

		const dropZone = document.querySelector('body');
		dropZone?.addEventListener('dragover', onDragOver);
		dropZone?.addEventListener('drop', onDrop);
		dropZone?.addEventListener('dragleave', onDragLeave);
	});

	onDestroy(() => {
		mediaQuery?.removeEventListener('change', handleMediaQuery);
		const dropZone = document.querySelector('body');
		dropZone?.removeEventListener('dragover', onDragOver);
		dropZone?.removeEventListener('drop', onDrop);
		dropZone?.removeEventListener('dragleave', onDragLeave);
	});

	const decodeString = (str: string) => {
		try {
			return decodeURIComponent(str);
		} catch (e) {
			return str;
		}
	};
</script>

{#if dragged}
	<div
		class="fixed {$showSidebar
			? 'left-0 md:left-[260px] md:w-[calc(100%-260px)]'
			: 'left-0'}  w-full h-full flex z-50 touch-none pointer-events-none"
		id="dropzone"
		role="region"
		aria-label={$i18n.t('Drag and Drop Container')}
	>
		<div class="absolute w-full h-full backdrop-blur-sm bg-gray-800/40 flex justify-center">
			<div class="m-auto pt-64 flex flex-col justify-center">
				<div class="max-w-md">
					<AddFilesPlaceholder>
						<div class=" mt-2 text-center text-sm dark:text-gray-200 w-full">
							Drop any files here to add to my documents
						</div>
					</AddFilesPlaceholder>
				</div>
			</div>
		</div>
	</div>
{/if}

<SyncConfirmDialog
	bind:show={showSyncConfirmModal}
	message={$i18n.t(
		'选择目录后，只有全部文件成功建立索引才会替换原有文件列表。继续吗？'
	)}
	on:confirm={() => {
		syncDirectoryHandler();
	}}
/>

<AddTextContentModal
	bind:show={showAddTextContentModal}
	on:submit={(e) => {
		const file = createFileFromText(e.detail.name, e.detail.content);
		uploadFileHandler(file);
	}}
/>

<input
	id="files-input"
	bind:files={inputFiles}
	type="file"
	multiple
	hidden
	on:change={async () => {
		if (inputFiles && inputFiles.length > 0) {
			for (const file of inputFiles) {
				await uploadFileHandler(file);
			}

			inputFiles = null;
			const fileInputElement = document.getElementById('files-input');

			if (fileInputElement) {
				fileInputElement.value = '';
			}
		} else {
			toast.error($i18n.t(`File not found.`));
		}
	}}
/>

	<div class="flex flex-col w-full translate-y-1" id="collection-container">
		{#if id && knowledge}
			<AccessControlModal
				bind:show={showAccessControlModal}
				bind:accessControl={knowledge.access_control}
				allowPublic={$user?.permissions?.sharing?.public_knowledge || $user?.role === 'admin'}
				allowUserSelection={$user?.role === 'admin'}
				readOnly={!canManageAcl}
				onChange={() => {
					changeDebounceHandler('access_control');
				}}
				accessRoles={['read', 'write']}
			/>
			{#if syncInProgress && $playOn && $user?.id}
				<div class="mb-3">
					{#await import('$lib/components/orbit/WorkScene.svelte') then { default: WorkScene }}
						<WorkScene module="files" seed={`${id}:sync`} label="在同步目录" who={{ model: 'halo', name: '小环' }} say={syncNews || '在看有哪些文件'} news={syncNews} />
					{:catch}<!-- an old page after an update -->{/await}
				</div>
			{/if}
		<div class="w-full mb-2.5">
			<div class=" flex w-full">
				<div class="flex-1">
					<div class="flex items-center justify-between w-full px-0.5 mb-1">
						<div class="w-full">
							<input
								type="text"
								class="text-left w-full font-semibold text-2xl font-display tracking-tight bg-transparent outline-hidden"
								bind:value={knowledge.name}
								placeholder="Knowledge Name"
								on:input={() => {
									changeDebounceHandler('name');
								}}
							/>
						</div>

							<div class="self-center shrink-0">
								<button
									class="halo-button halo-button--secondary halo-button--sm"
									type="button"
									disabled={!canManageAcl}
									on:click={() => {
										if (!canManageAcl) return;
										showAccessControlModal = true;
									}}
								>
									<LockClosed strokeWidth="2.5" className="size-3.5" />
									<span>{$i18n.t('Access')}</span>
								</button>
							</div>
					</div>

					<div class="flex w-full px-1">
						<input
							type="text"
							class="text-left text-xs w-full text-gray-500 bg-transparent outline-hidden"
							bind:value={knowledge.description}
							placeholder="Knowledge Description"
							on:input={() => {
								changeDebounceHandler('description');
							}}
						/>
					</div>
				</div>
			</div>
		</div>

		{#if $user?.id && knowledge.files?.length}
			<div class="mb-2.5 shrink-0">
				{#await import('$lib/components/orbit/KnowledgeDrill.svelte') then { default: KnowledgeDrill }}
					<KnowledgeDrill owner={$user.id} base={id} game={$playOn} files={knowledge.files.filter((file) => file?.id).map((file) => ({ id: file.id, name: decodeString(file?.meta?.name ?? file?.name ?? '') }))} />
				{:catch}<!-- an old page after an update -->{/await}
			</div>
		{/if}
		<div class="flex flex-row flex-1 h-full max-h-full pb-2.5 gap-3">
			{#if largeScreen}
				<div class="flex-1 flex justify-start w-full h-full max-h-full">
					{#if selectedFile}
						<div class=" flex flex-col w-full h-full max-h-full">
							<div class="shrink-0 mb-2 flex items-center">
								{#if !showSidepanel}
									<div class="-translate-x-2">
										<button
											class="w-full text-left text-sm p-1.5 rounded-lg dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-gray-850"
											on:click={() => {
												pane.expand();
											}}
										>
											<ChevronLeft strokeWidth="2.5" />
										</button>
									</div>
								{/if}

								<div class=" flex-1 text-xl font-medium">
									<a
										class="hover:text-gray-500 dark:hover:text-gray-100 hover:underline grow line-clamp-1"
										href={selectedFile.id ? `/api/v1/files/${selectedFile.id}/content` : '#'}
										target="_blank"
									>
										{decodeString(selectedFile?.meta?.name)}
									</a>
								</div>

								<div>
									<button
										class="halo-button halo-button--primary halo-button--sm"
										on:click={() => {
											updateFileContentHandler();
										}}
									>
										{$i18n.t('Save')}
									</button>
								</div>
							</div>

							<div
								class=" flex-1 w-full h-full max-h-full text-sm bg-transparent outline-hidden overflow-y-auto scrollbar-hidden"
							>
								{#key selectedFile.id}
									<RichTextInput
										className="input-prose-sm"
										bind:value={selectedFile.data.content}
										placeholder={$i18n.t('Add content here')}
										preserveBreaks={true}
									/>
								{/key}
							</div>
						</div>
					{:else}
						<div class="h-full flex w-full">
							<div class="m-auto text-xs text-center text-gray-500 dark:text-gray-500">
								{$i18n.t('Drag and drop a file to upload or select a file to view')}
							</div>
						</div>
					{/if}
				</div>
			{:else if !largeScreen && selectedFileId !== null}
				<Drawer
					className="h-full"
					show={selectedFileId !== null}
					on:close={() => {
						selectedFileId = null;
					}}
				>
					<div class="flex flex-col justify-start h-full max-h-full p-2">
						<div class=" flex flex-col w-full h-full max-h-full">
							<div class="shrink-0 mt-1 mb-2 flex items-center">
								<div class="mr-2">
									<button
										class="w-full text-left text-sm p-1.5 rounded-lg dark:text-gray-300 dark:hover:text-white hover:bg-black/5 dark:hover:bg-gray-850"
										on:click={() => {
											selectedFileId = null;
										}}
									>
										<ChevronLeft strokeWidth="2.5" />
									</button>
								</div>
								<div class=" flex-1 text-xl line-clamp-1">
									{selectedFile?.meta?.name}
								</div>

								<div>
									<button
										class="halo-button halo-button--primary halo-button--sm"
										on:click={() => {
											updateFileContentHandler();
										}}
									>
										{$i18n.t('Save')}
									</button>
								</div>
							</div>

							<div
								class=" flex-1 w-full h-full max-h-full py-2.5 px-3.5 rounded-lg text-sm bg-transparent overflow-y-auto scrollbar-hidden"
							>
								{#key selectedFile.id}
									<RichTextInput
										className="input-prose-sm"
										bind:value={selectedFile.data.content}
										placeholder={$i18n.t('Add content here')}
										preserveBreaks={true}
									/>
								{/key}
							</div>
						</div>
					</div>
				</Drawer>
			{/if}

			<div
				class="{largeScreen ? 'shrink-0 w-72 max-w-72' : 'flex-1'}
			flex
			py-2
			glass-item
			h-full"
			>
				<div class=" flex flex-col w-full space-x-2 rounded-lg h-full">
					<div class="w-full h-full flex flex-col">
						<div class=" px-3">
							<div class="flex mb-0.5">
								<div class=" self-center ml-1 mr-3">
									<svg
										xmlns="http://www.w3.org/2000/svg"
										viewBox="0 0 20 20"
										fill="currentColor"
										class="w-4 h-4"
									>
										<path
											fill-rule="evenodd"
											d="M9 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM2 9a7 7 0 1112.452 4.391l3.328 3.329a.75.75 0 11-1.06 1.06l-3.329-3.328A7 7 0 012 9z"
											clip-rule="evenodd"
										/>
									</svg>
								</div>
								<input
									class=" w-full text-sm pr-4 py-1 rounded-r-xl outline-hidden bg-transparent"
									bind:value={query}
									placeholder={$i18n.t('Search Collection')}
									on:focus={() => {
										selectedFileId = null;
									}}
								/>

								<div>
									<AddContentMenu
										on:upload={(e) => {
											if (e.detail.type === 'directory') {
												uploadDirectoryHandler();
											} else if (e.detail.type === 'text') {
												showAddTextContentModal = true;
											} else {
												document.getElementById('files-input').click();
											}
										}}
										on:sync={(e) => {
											showSyncConfirmModal = true;
										}}
									/>
								</div>
							</div>
						</div>

						{#if filteredItems.length > 0}
							<div class=" flex overflow-y-auto h-full w-full scrollbar-hidden text-xs">
								<Files
									small
									files={filteredItems}
									{selectedFileId}
									on:click={(e) => {
										selectedFileId = selectedFileId === e.detail ? null : e.detail;
									}}
									on:delete={(e) => {
										console.log(e.detail);

										selectedFileId = null;
										deleteFileHandler(e.detail);
									}}
								/>
							</div>
						{:else}
							<div class="my-3 flex flex-col justify-center text-center text-gray-500 text-xs">
								<div>
									{$i18n.t('No content found')}
								</div>
							</div>
						{/if}
					</div>
				</div>
			</div>
		</div>
	{:else}
		<Spinner />
	{/if}
</div>
