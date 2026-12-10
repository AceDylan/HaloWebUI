<script lang="ts">
	import { createEventDispatcher, getContext, onMount, onDestroy } from 'svelte';
	import type { Readable } from 'svelte/store';
	import Modal from '$lib/components/common/Modal.svelte';
	import { translateWithDefault } from '$lib/i18n';
	import { formatError } from '$lib/utils/format-error';
	import { deleteReviewedFolder, getFolderDeletePreview, type FolderDeletePreview } from '$lib/apis/folders/contents';

	export let folderId: string;
	export let download: (revision: string) => Promise<void>;

	const dispatch = createEventDispatcher();
	const i18n = getContext<Readable<{ t: (key: string, options?: Record<string, unknown>) => string; language?: string; resolvedLanguage?: string }>>('i18n');
	const tr = (key: string, en: string, vars = {}) => translateWithDefault($i18n, key, en, vars);
	let show = true;
	let alive = true;
	let token: string;
	let preview: FolderDeletePreview | null = null;
	let busy: 'preview' | 'delete' | 'export' | null = null;
	let error = '';
	let notice = '';
	const current = () => alive && token === localStorage.token;
	const reload = async () => {
		if (!current() || busy) return;
		preview = null;
		error = '';
		busy = 'preview';
		try {
			const next = await getFolderDeletePreview(token, folderId);
			if (current()) preview = next;
		} catch (e) {
			if (current()) error = formatError(e);
		} finally {
			if (current()) busy = null;
		}
	};

	const act = async (kind: 'export' | 'delete') => {
		if (!current() || !preview || busy) return;
		busy = kind;
		error = notice = '';
		try {
			if (kind === 'export') {
				await download(preview.revision);
				if (current()) notice = tr('已开始下载。删除前先确认文件已经存好。', 'Download started. Check the backup file first.');
			} else {
				await deleteReviewedFolder(token, folderId, preview.revision);
				if (current()) dispatch('deleted');
			}
		} catch (e) {
			if (!current()) return;
			if ((e as { status?: number })?.status === 409) {
				busy = null;
				notice = tr('分组内容刚刚变了，请看过新的数量再操作。', 'Folder contents changed. Review the updated scope before continuing.');
				await reload();
			} else {
				error = formatError(e);
				// A failed delete response may have been lost after commit. Never blindly retry.
				if (kind === 'delete') preview = null;
			}
		} finally {
			if (current()) busy = null;
		}
	};
	onMount(() => { token = localStorage.token; void reload(); });
	onDestroy(() => { alive = false; });
	$: if (!show) dispatch('close');

	// Same look as ConfirmDialog, which has no room for a third action.
	const button = 'w-full rounded-xl py-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-50';
	const quiet = `${button} bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-850 dark:text-white dark:hover:bg-gray-800`;
	const solid = `${button} bg-gray-900 text-gray-100 hover:bg-gray-850 dark:bg-gray-100 dark:text-gray-800 dark:hover:bg-white`;
	const link = 'font-medium text-gray-700 underline decoration-gray-300 underline-offset-4 hover:text-gray-900 disabled:opacity-50 dark:text-gray-200 dark:decoration-gray-600 dark:hover:text-white';
</script>

<Modal bind:show size="sm" dismissible={busy !== 'delete' && busy !== 'export'}>
	<div class="flex flex-col px-[1.75rem] py-6">
		<h2 class="mb-2.5 text-lg font-medium dark:text-gray-200">{$i18n.t('Delete folder?')}</h2>
		<div class="space-y-2 text-sm text-gray-500 dark:text-gray-400">
			{#if preview}
				<p class="break-words">
					{preview.subfolders
						? tr('会永久删除「{{name}}」、{{folders}} 个子分组和里面的 {{total}} 个对话。', 'This permanently deletes “{{name}}”, {{folders}} subfolders and the {{total}} chats in them.', { name: preview.name, folders: preview.subfolders, total: preview.chats })
						: tr('会永久删除「{{name}}」和里面的 {{total}} 个对话。', 'This permanently deletes “{{name}}” and the {{total}} chats in it.', { name: preview.name, total: preview.chats })}
				</p>
				{#if preview.hidden}
					<p>
						{tr('其中 {{hidden}} 个不在分组列表里显示：置顶、已归档的，以及从其他对话派发的任务。', '{{hidden}} of them are not shown in the folder list: pinned or archived chats, and tasks sent from other chats.', { hidden: preview.hidden })}
					</p>
				{/if}
				{#if preview.chats}
					<p>
						<button type="button" class={link} disabled={!!busy} on:click={() => act('export')}>{tr('先导出这些对话', 'Export these chats first')}</button>
						<span class="text-xs">{tr('不含分组设置和附件文件', 'Without folder settings or attachment files')}</span>
					</p>
				{/if}
			{:else if busy === 'preview'}
				<p role="status">{tr('正在统计要删除的内容…', 'Checking what will be deleted…')}</p>
			{/if}
			{#if notice}<p role="status" class="text-gray-700 dark:text-gray-200">{notice}</p>{/if}
			{#if error}<p role="alert" class="break-words text-red-600 dark:text-red-400">{error}</p>{/if}
			{#if !preview && !busy}
				<p><button type="button" class={link} on:click={reload}>{tr('重新统计', 'Check again')}</button></p>
			{/if}
		</div>
		<div class="mt-6 flex justify-between gap-1.5">
			<button type="button" class={quiet} disabled={busy === 'delete' || busy === 'export'} on:click={() => (show = false)}>{$i18n.t('Cancel')}</button>
			<button type="button" class={solid} disabled={!preview || !!busy} on:click={() => act('delete')}>{tr('永久删除', 'Delete permanently')}</button>
		</div>
	</div>
</Modal>
