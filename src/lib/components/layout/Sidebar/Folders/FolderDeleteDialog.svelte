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
				if (current()) notice = tr('已发起下载，请先检查备份文件。', 'Download started. Check the backup file first.');
			} else {
				await deleteReviewedFolder(token, folderId, preview.revision);
				if (current()) dispatch('deleted');
			}
		} catch (e) {
			if (!current()) return;
			if ((e as { status?: number })?.status === 409) {
				busy = null;
				notice = tr('分组内容已变化，请核对新的范围后再操作。', 'Folder contents changed. Review the updated scope before continuing.');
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
</script>

<Modal bind:show size="sm" dismissible={busy !== 'delete' && busy !== 'export'}>
	<div class="space-y-3 p-5 text-sm">
		<h2 class="text-lg font-semibold">{$i18n.t('Delete folder?')}</h2>
		{#if preview}
			<p class="break-words">{tr('将永久删除「{{name}}」和 {{folders}} 个子分组。', 'Permanently delete “{{name}}” and {{folders}} subfolders.', { name: preview.name, folders: preview.subfolders })}</p>
			<p>{tr('共 {{total}} 个对话，其中 {{nested}} 个在子分组中。', '{{total}} chats in total, including {{nested}} in subfolders.', { total: preview.chats, nested: preview.nested_chats })}</p>
			<p>{tr('分组列表可见 {{visible}} 个，未显示 {{hidden}} 个（含置顶 {{pinned}} 个、归档 {{archived}} 个，两项可能重叠）。', '{{visible}} visible in folder lists; {{hidden}} hidden (including {{pinned}} pinned and {{archived}} archived; these may overlap).', preview)}</p>
			<p class="text-gray-500">{tr('可先导出这些对话。对话备份不包含分组设置或附件文件。', 'You can export these chats first. Chat backups do not include folder settings or attachment files.')}</p>
		{:else if busy === 'preview'}
			<p role="status">{tr('正在核对删除范围…', 'Checking what will be deleted…')}</p>
		{/if}
		{#if notice}<p role="status">{notice}</p>{/if}
		{#if error}<p role="alert" class="break-words text-red-600">{error}</p>{/if}
		<div class="flex flex-wrap justify-end gap-2">
			<button type="button" class="rounded-lg px-3 py-2" disabled={busy === 'delete' || busy === 'export'} on:click={() => show = false}>{$i18n.t('Cancel')}</button>
			{#if preview}
				<button type="button" class="rounded-lg border px-3 py-2" disabled={!!busy} on:click={() => act('export')}>{tr('先导出对话', 'Export chats first')}</button>
			{:else if !busy}
				<button type="button" class="rounded-lg border px-3 py-2" on:click={reload}>{tr('重新核对范围', 'Reload preview')}</button>
			{/if}
			<button type="button" class="rounded-lg bg-red-700 px-3 py-2 font-medium text-white disabled:opacity-45" disabled={!preview || !!busy} on:click={() => act('delete')}>{tr('永久删除', 'Delete permanently')}</button>
		</div>
	</div>
</Modal>
