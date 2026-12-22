<script lang="ts">
	import { guardUnsavedChanges } from '$lib/utils/unsaved-guard';
	import { onMount, tick, getContext } from 'svelte';

	import Textarea from '$lib/components/common/Textarea.svelte';
	import { toast } from 'svelte-sonner';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import InlineDirtyActions from '$lib/components/admin/Settings/InlineDirtyActions.svelte';
	import { cloneSettingsSnapshot, isSettingsSnapshotEqual } from '$lib/utils/settings-dirty';
	import AccessControl from '../common/AccessControl.svelte';
	import LockClosed from '$lib/components/icons/LockClosed.svelte';
	import AccessControlModal from '../common/AccessControlModal.svelte';
	import AttachmentPicker from '../AttachmentPicker.svelte';
	import type { PersonalFile } from '$lib/apis/personal';
	import type { PromptAttachment, PromptRecord } from '$lib/apis/prompts';
	import { user } from '$lib/stores';

	export let onSubmit: Function;
	export let edit = false;
	export let prompt: PromptRecord | null = null;

	const i18n = getContext('i18n');

	const BASE_DISPATCH_OPTIONS = [
		{ value: '', label: '跟随对话' },
		{ value: 'hermes', label: 'Hermes 自己' },
		{ value: 'codex', label: 'codex' },
		{ value: 'officlaude', label: '官方 Claude' },
		{ value: 'offiagy', label: 'offiagy' },
		{ value: 'answer', label: '精答' },
		{ value: 'discuss', label: '讨论' },
		{ value: 'team', label: '协作' }
	];

	const toPersonalFile = (file: PromptAttachment): PersonalFile => ({
		id: file.id,
		name: file.name || file.original || file.id,
		original: file.original || file.name || file.id,
		size: file.size ?? null,
		mime: file.mime ?? '',
		favorite: false,
		generated: false,
		chat: null,
		created: 0
	});

	let loading = false;

	let name = '';
	let command = '';
	let generatedCommand = '';
	let content = '';
	let tags: string[] = [];
	let tagInput = '';
	let attachments: PersonalFile[] = [];
	let initialAttachments: PersonalFile[] = [];
	let missingFileCount = 0;
	let dispatch = '';
	let pickingFiles = false;
	let advancedOpen = false;

	const normalizeAccessControl = (value) =>
		value === null
			? null
			: {
					read: {
						group_ids: value?.read?.group_ids ?? [],
						user_ids: value?.read?.user_ids ?? []
					},
					write: {
						group_ids: value?.write?.group_ids ?? [],
						user_ids: value?.write?.user_ids ?? []
					}
				};

	let accessControl = normalizeAccessControl({});
	let loaded = false;
	let initialSnapshot = null;
	let snapshot = null;
	let dirty = false;
	// leaving with unsaved changes asks first (not while a save is navigating away)
	guardUnsavedChanges(() => dirty && !loading);
	let syncCommandWithName = true;
	$: canManageAcl = !edit || $user?.role === 'admin' || prompt?.user_id === $user?.id;
	$: isOwner = !edit || !prompt?.user_id || prompt.user_id === $user?.id;
	$: dispatchOptions =
		dispatch && !BASE_DISPATCH_OPTIONS.some((option) => option.value === dispatch)
			? [...BASE_DISPATCH_OPTIONS, { value: dispatch, label: dispatch }]
			: BASE_DISPATCH_OPTIONS;

	let showAccessControlModal = false;

	const generateCommandFromName = (inputString: string) =>
		(inputString || '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.replace(/-{2,}/g, '-');

	$: generatedCommand = generateCommandFromName(name);

	$: if (!edit && syncCommandWithName) {
		command = generatedCommand;
	}

	const buildSnapshot = () => ({
		name,
		command,
		content,
		tags: cloneSettingsSnapshot(tags),
		accessControl: cloneSettingsSnapshot(accessControl),
		attachmentIds: attachments.map((file) => file.id),
		dispatch
	});

	$: {
		name;
		command;
		content;
		tags;
		accessControl;
		attachments;
		dispatch;
		snapshot = buildSnapshot();
	}
	$: dirty =
		loaded &&
		!!snapshot &&
		!!initialSnapshot &&
		!isSettingsSnapshotEqual(snapshot, initialSnapshot);

	const submitHandler = async () => {
		loading = true;
		const trimmedCommand = command.trim();

		if (validateCommandString(trimmedCommand)) {
			const nextData: Record<string, unknown> =
				prompt?.data && typeof prompt.data === 'object' ? { ...prompt.data } : {};
			if (isOwner) {
				if (attachments.length > 0) {
					nextData.files = attachments.map((file) => file.id);
				} else {
					delete nextData.files;
				}
			} else {
				delete nextData.files;
				delete nextData.source;
				delete nextData.migrated_from;
			}
			const trimmedDispatch = dispatch.trim();
			if (trimmedDispatch) {
				nextData.dispatch = trimmedDispatch;
			} else {
				delete nextData.dispatch;
			}
			const dataPayload =
				Object.keys(nextData).length > 0 ? nextData : edit ? {} : null;

			await onSubmit({
				name,
				command: trimmedCommand,
				content,
				tags: tags.length > 0 ? tags : null,
				access_control: accessControl,
				data: dataPayload
			});
		} else {
			toast.error(
				$i18n.t('Only alphanumeric characters and hyphens are allowed in the command string.')
			);
		}

		loading = false;
	};

	const validateCommandString = (inputString: string) => {
		if (!edit && inputString === '') return true;
		const regex = /^[a-zA-Z0-9-]+$/;
		return regex.test(inputString);
	};

	const updateCommandSyncState = () => {
		if (edit) return;
		syncCommandWithName = command === generatedCommand;
	};

	const addTag = () => {
		const val = tagInput.trim();
		if (val && !tags.includes(val)) {
			tags = [...tags, val];
		}
		tagInput = '';
	};

	const removeTag = (tag: string) => {
		tags = tags.filter((t) => t !== tag);
	};

	const handleTagKeydown = (e: KeyboardEvent) => {
		if (e.key === 'Enter' || e.key === ',') {
			e.preventDefault();
			addTag();
		} else if (e.key === 'Backspace' && tagInput === '' && tags.length > 0) {
			tags = tags.slice(0, -1);
		}
	};

	const handleReset = () => {
		if (!initialSnapshot) return;
		const next = cloneSettingsSnapshot(initialSnapshot);
		name = next.name;
		command = next.command;
		syncCommandWithName = !edit && next.command === generateCommandFromName(next.name);
		content = next.content;
		tags = next.tags;
		accessControl = next.accessControl;
		attachments = cloneSettingsSnapshot(initialAttachments);
		dispatch = next.dispatch ?? '';
		tagInput = '';
	};

	onMount(async () => {
		if (prompt) {
			name = prompt.name || prompt.title || '';
			await tick();

			const rawCommand = typeof prompt.command === 'string' ? prompt.command : '';
			command = rawCommand.startsWith('/') ? rawCommand.slice(1) : rawCommand;
			syncCommandWithName = !edit && command === generateCommandFromName(name);
			content = prompt.content ?? '';
			tags = prompt.tags ?? [];

			accessControl = normalizeAccessControl(prompt?.access_control ?? null);
			attachments = Array.isArray(prompt.attachments)
				? prompt.attachments.map(toPersonalFile)
				: [];
			initialAttachments = cloneSettingsSnapshot(attachments);
			missingFileCount = Number(prompt.missing_file_count ?? 0) || 0;
			dispatch = typeof prompt.data?.dispatch === 'string' ? prompt.data.dispatch.trim() : '';
			advancedOpen = attachments.length > 0 || missingFileCount > 0 || dispatch !== '';
		}

		loaded = true;
		await tick();
		initialSnapshot = cloneSettingsSnapshot(buildSnapshot());
	});
</script>

<AccessControlModal
	bind:show={showAccessControlModal}
	bind:accessControl
	accessRoles={['read', 'write']}
	allowPublic={$user?.permissions?.sharing?.public_prompts || $user?.role === 'admin'}
	allowUserSelection={$user?.role === 'admin'}
	readOnly={!canManageAcl}
/>

<div class="workspace-section w-full max-h-full flex justify-center">
	<form
		class="flex flex-col w-full mb-10"
		on:submit|preventDefault={() => {
			submitHandler();
		}}
	>
		<div class="my-2">
			<div class="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
				<Tooltip
					content={`${$i18n.t('Only alphanumeric characters and hyphens are allowed')} - ${
						command !== ''
							? $i18n.t('Activate this command by typing "/{{COMMAND}}" to chat input.', {
									COMMAND: command
								})
							: $i18n.t(
									'Title can be in any language. If the command is blank, enter an English command manually.'
								)
					}`}
					placement="bottom-start"
				>
					<div class="flex flex-col w-full">
						<div class="flex items-center">
							<input
								class="text-2xl font-semibold w-full bg-transparent outline-hidden"
								placeholder={$i18n.t('Title')}
								bind:value={name}
								required
							/>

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

						<div class="flex gap-0.5 items-center text-xs text-gray-500">
							<div class="">/</div>
							<input
								class=" w-full bg-transparent outline-hidden"
								placeholder={edit ? $i18n.t('Command') : '留空将自动生成命令，或输入英文/数字/连字符'}
								bind:value={command}
								required={edit}
								disabled={edit}
								on:input={updateCommandSyncState}
							/>
						</div>
						{#if !edit && name.trim() !== '' && command === ''}
							<div class="mt-1 text-xs text-gray-500 dark:text-gray-500">
								命令留空时会自动生成，也可手动填写英文、数字或连字符便于用 / 调出。
							</div>
						{/if}
					</div>
				</Tooltip>

				<InlineDirtyActions
					dirty={dirty}
					saving={loading}
					saveAsSubmit={true}
					align="start"
					forceShow={!edit || (isOwner && missingFileCount > 0)}
					on:reset={handleReset}
				/>
			</div>
		</div>

		<div class="my-2">
			<div class="flex w-full justify-between">
				<div class=" self-center text-sm font-semibold">{$i18n.t('Prompt Content')}</div>
			</div>

			<div class="mt-2">
				<div>
					<Textarea
						className="text-sm w-full bg-transparent outline-hidden overflow-y-hidden resize-none"
						placeholder={$i18n.t('Write a summary in 50 words that summarizes [topic or keyword].')}
						bind:value={content}
						rows={6}
						required
					/>
				</div>

				<div class="text-xs text-gray-500 dark:text-gray-500">
					ⓘ {$i18n.t('Format your variables using brackets like this:')}&nbsp;<span
						class=" text-gray-600 dark:text-gray-300 font-medium"
						>{'{{'}{$i18n.t('variable')}{'}}'}</span
					>.
					{$i18n.t('Make sure to enclose them with')}
					<span class=" text-gray-600 dark:text-gray-300 font-medium">{'{{'}</span>
					{$i18n.t('and')}
					<span class=" text-gray-600 dark:text-gray-300 font-medium">{'}}'}</span>.
				</div>

				<div class="text-xs text-gray-500 dark:text-gray-500">
					{$i18n.t('Utilize')}<span class=" text-gray-600 dark:text-gray-300 font-medium">
						{` {{CLIPBOARD}}`}</span
					>
					{$i18n.t('variable to have them replaced with clipboard content.')}
				</div>
			</div>
		</div>

		<div class="my-2">
			<div class="text-sm font-semibold mb-1">{$i18n.t('Tags')}</div>
			<div
				class="flex flex-wrap gap-1.5 items-center p-2 rounded-lg border border-gray-200 dark:border-gray-700 bg-transparent"
			>
				{#each tags as tag}
					<span
						class="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300"
					>
						{tag}
						<button
							type="button"
							class="hover:text-red-500 transition"
							on:click={() => removeTag(tag)}
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								viewBox="0 0 16 16"
								fill="currentColor"
								class="size-3"
							>
								<path
									d="M5.28 4.22a.75.75 0 0 0-1.06 1.06L6.94 8l-2.72 2.72a.75.75 0 1 0 1.06 1.06L8 9.06l2.72 2.72a.75.75 0 1 0 1.06-1.06L9.06 8l2.72-2.72a.75.75 0 0 0-1.06-1.06L8 6.94 5.28 4.22Z"
								/>
							</svg>
						</button>
					</span>
				{/each}
				<input
					class="flex-1 min-w-[80px] text-sm bg-transparent outline-hidden"
					placeholder={tags.length === 0 ? $i18n.t('Add tags...') : ''}
					bind:value={tagInput}
					on:keydown={handleTagKeydown}
					on:blur={addTag}
				/>
			</div>
		</div>

		<details
			class="my-2 rounded-xl border border-gray-200 p-3 dark:border-gray-700"
			bind:open={advancedOpen}
		>
			<summary class="cursor-pointer text-sm font-semibold select-none">
				高级选项（预设附件与执行器，可选）
			</summary>
			<div class="mt-3 space-y-4 text-sm">
				<div class="space-y-1.5">
					<label class="block text-xs font-medium text-gray-600 dark:text-gray-300" for="prompt-dispatch-select">
						默认执行器
					</label>
					<select
						id="prompt-dispatch-select"
						class="workspace-field w-full max-w-xs"
						bind:value={dispatch}
					>
						{#each dispatchOptions as option (option.value)}
							<option value={option.value}>{option.label}</option>
						{/each}
					</select>
					<p class="text-xs text-gray-500 dark:text-gray-400">
						插入该提示词时自动切换执行方式；当前模型不支持时会保留原有方式并提示。
					</p>
				</div>

				{#if isOwner}
					<div class="space-y-2">
						<div class="flex flex-wrap items-center gap-2 text-xs">
							<span class="font-medium text-gray-600 dark:text-gray-300">预设附件（仅本人可见）</span>
							<button
								type="button"
								class="workspace-chip"
								aria-expanded={pickingFiles}
								on:click={() => (pickingFiles = !pickingFiles)}
							>
								{pickingFiles ? '收起文件列表' : '从我的文件添加'}
							</button>
							<span class="text-gray-500 dark:text-gray-400">
								{attachments.length} / 8 个附件{attachments.length >= 8 ? '，移除后可继续添加' : ''}
							</span>
						</div>

						{#if missingFileCount > 0}
							<p role="status" class="text-xs text-amber-700 dark:text-amber-300">
								有 {missingFileCount} 个预设附件已失效，保存后会自动清理失效记录。
							</p>
						{/if}

						{#if pickingFiles}
							<AttachmentPicker bind:attachments />
						{/if}

						{#if attachments.length > 0}
							<div class="space-y-1.5">
								{#each attachments as file, i (file.id)}
									<div class="flex items-center gap-2 text-xs">
										<span class="min-w-0 flex-1 truncate">{file.name}</span>
										<button
											type="button"
											class="workspace-chip"
											on:click={() => {
												attachments = attachments.filter((_, idx) => idx !== i);
											}}
										>
											移除附件
										</button>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				{:else}
					<p class="text-xs text-gray-500 dark:text-gray-400">
						预设附件属于创建者私有，仅创建者本人可查看与修改。
					</p>
				{/if}
			</div>
		</details>
	</form>
</div>
