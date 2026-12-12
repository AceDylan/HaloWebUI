<script lang="ts">
	import AttachmentPicker from './AttachmentPicker.svelte';
	import { toast } from 'svelte-sonner';
	import { saveWork, type SavedWork } from '$lib/apis/personal';
	import { guardUnsavedChanges, UNSAVED_MESSAGE } from '$lib/utils/unsaved-guard';
	import { formatError } from '$lib/utils/format-error';

	export let row: SavedWork | null;
	export let category: 'template' | 'chat';
	export let close: (saved: boolean) => void;

	let title = row?.title ?? '';
	let text = row?.text ?? '';
	let directory = row?.directory ?? '';
	let delivery = row?.delivery ?? '';
	let attachments = row?.attachments ?? [];
	let picking = false;
	let busy = false;
	let committed = false;
	let error = '';
	const initial = JSON.stringify([title, text, directory, delivery, attachments]);
	$: dirty = JSON.stringify([title, text, directory, delivery, attachments]) !== initial;
	guardUnsavedChanges(() => !committed && (dirty || busy));

	async function save(copy = false) {
		if (busy) return;
		if (!title.trim()) return toast.info('请填写名称');
		if (!text.trim() && !attachments.length) return toast.info('请填写正文或保留附件');
		if (
			row &&
			row.files.length !== row.attachments.length &&
			!confirm('保存时会移除失效的附件，继续吗？')
		)
			return;
		busy = true;
		error = '';
		try {
			const existing = copy ? null : row;
			await saveWork(
				category,
				existing?.id ?? crypto.randomUUID(),
				{
					title: title.trim(),
					text,
					directory,
					delivery,
					files: attachments.map((f) => f.id),
					models: row?.models ?? [],
					dispatch: row?.dispatch ?? '',
					origin: row?.origin ?? '',
					device: window.innerWidth < 900 ? '移动设备' : '电脑'
				},
				existing?.revision ?? null
			);
			committed = true;
			toast.success(copy ? '已另存一份' : '已保存到账号');
			close(true);
		} catch (e) {
			error = formatError(e);
		} finally {
			busy = false;
		}
	}
</script>

<fieldset disabled={busy} class="space-y-3 min-w-0 text-sm">
	<legend class="font-medium"
		>{!row ? '新建任务模板' : category === 'chat' ? '编辑对话草稿' : '编辑任务模板'}</legend
	>
	<label
		>名称<input
			class="workspace-field"
			bind:value={title}
			maxlength="160"
			placeholder="如：整理周报"
		/></label
	>
	<label
		>正文<textarea
			class="workspace-field"
			rows="6"
			bind:value={text}
			maxlength="64000"
			placeholder="写下任务要求，带入对话后仍可调整"
		></textarea></label
	>
	{#if category === 'template'}
		<label
			>工作目录（可选）<input
				class="workspace-field"
				bind:value={directory}
				maxlength="500"
			/></label
		>
		<label
			>交付要求（可选）<input
				class="workspace-field"
				bind:value={delivery}
				maxlength="500"
			/></label
		>
	{/if}
	{#if row && row.files.length !== row.attachments.length}
		<p role="status">
			有 {row.files.length - row.attachments.length} 个附件已失效。可从「我的文件」重新选择，保存后移除失效附件。
		</p>
	{/if}
	<div class="flex flex-wrap items-center gap-2 text-xs">
		<button
			type="button"
			class="workspace-chip"
			aria-expanded={picking}
			on:click={() => (picking = !picking)}
		>
			{picking ? '收起文件列表' : '从我的文件添加'}
		</button>
		<span>{attachments.length} / 8 个附件{attachments.length >= 8 ? '，移除后可继续添加' : ''}</span
		>
	</div>
	{#if picking}<AttachmentPicker bind:attachments />{/if}
	{#each attachments as file, i}
		<div class="flex gap-2 items-center">
			<span class="truncate">{file.name}</span>
			<button
				class="workspace-chip"
				type="button"
				on:click={() => (attachments = attachments.filter((_, j) => i !== j))}>移除附件</button
			>
		</div>
	{/each}
	{#if error}<p role="alert" class="text-amber-700 dark:text-amber-400">
			{error}
			{row ? '可另存一份保留编辑内容。' : ''}
		</p>{/if}
	<div class="flex flex-wrap gap-2">
		<button type="button" class="workspace-primary-button" on:click={() => save()}
			>{busy ? '保存中…' : '保存'}</button
		>
		{#if row}<button type="button" class="workspace-secondary-button" on:click={() => save(true)}
				>另存一份</button
			>{/if}
		<button
			type="button"
			class="workspace-secondary-button"
			on:click={() => {
				if (!dirty || confirm(UNSAVED_MESSAGE)) close(false);
			}}>取消</button
		>
	</div>
</fieldset>

<style>
	label,
	input,
	textarea {
		display: block;
		width: 100%;
	}
	input,
	textarea {
		margin-top: 4px;
	}
</style>
