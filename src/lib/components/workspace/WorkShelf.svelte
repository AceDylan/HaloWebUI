<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { selectedAssistantScene } from '$lib/stores';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { saved, saveWork, removeWork, type SavedWork } from '$lib/apis/personal';
	import WorkEditor from './WorkEditor.svelte';
	import { dispatchLabel } from '$lib/utils/hermes';
	export let category: 'chat' | 'template' | 'video' = 'chat';
	export let standalone = false;
	export let entry = '';
	let query = '';
	let templates = false;
	let editing: SavedWork | null | undefined;
	$: active = templates ? 'template' : category;
	$: term = query.trim().toLowerCase();
	$: visible = rows.filter(
		(row) =>
			(standalone || templates || row.origin === origin) &&
			(!entry || row.id === entry) &&
			(!term ||
				[
					row.title,
					row.text,
					row.directory,
					row.delivery,
					...row.attachments.map((f) => f.name)
				].some((v) => v.toLowerCase().includes(term)))
	);
	function switchList(useTemplates: boolean) {
		templates = useTemplates;
		query = '';
		rows = [];
		loaded = false;
		void load(useTemplates ? 'template' : category);
	}
	export let snapshot: () => Partial<SavedWork> = () => ({});
	export let restore: (row: SavedWork) => void = () => {};
	export let blocked = false;
	export let hasContent = false;
	export let origin = '';
	let rows: SavedWork[] = [];
	let busy = false,
		open = false,
		error = '',
		loaded = false,
		sequence = 0;
	let directory = '',
		delivery = '',
		title = '';
	$: key = origin || 'new';
	$: current = rows.find((row) => row.id === key);
	async function load(kind = active) {
		const seq = ++sequence;
		error = '';
		busy = true;
		try {
			const found = await saved(kind);
			if (seq === sequence) {
				rows = found;
				loaded = true;
			}
		} catch (e) {
			if (seq === sequence) error = formatError(e);
		} finally {
			if (seq === sequence) busy = false;
		}
	}
	onMount(() => {
		if (standalone) void load();
	});
	async function store(template = false, copy = false) {
		if (busy || blocked || !loaded || templates) return;
		const value = snapshot();
		if ((value.files?.length ?? 0) > 8) return toast.error('每份账号草稿最多带 8 个附件');
		if (!value.text?.trim() && !value.files?.length) return toast.info('写点内容或添加文件再保存');
		if ((value.files ?? []).some((id) => !id)) return toast.error('有附件还没有上传完成');
		const name = template ? title.trim() : value.title || value.text?.slice(0, 50) || '附件草稿';
		if (!name) return toast.info('请给模板起个名字');
		if (!template && current && !copy && !confirm('替换账号中这份草稿？可选择另存一份。')) return;
		busy = true;
		error = '';
		try {
			await saveWork(
				template ? 'template' : category,
				template || copy ? crypto.randomUUID() : key,
				{
					...value,
					title: name,
					origin,
					device: window.innerWidth < 900 ? '移动设备' : '电脑',
					...(template ? { directory, delivery } : {})
				},
				template || copy ? null : (current?.revision ?? null)
			);
			toast.success(template ? '已保存到任务模板' : '已保存到账号，可在其他设备继续');
			if (template) title = directory = delivery = '';
			await load();
		} catch (e) {
			error = formatError(e);
			busy = false;
		}
	}
	async function use(row: SavedWork) {
		if (blocked || busy) return;
		if (row.attachments.length !== row.files.length)
			return toast.error('附件已失效，可在「文件」里编辑，保留正文与可用附件');
		if (standalone) {
			selectedAssistantScene.set(null);
			await goto(
				(category === 'chat' && row.origin ? '/c/' + encodeURIComponent(row.origin) : '/') +
					'?resume=' +
					category +
					'&entry=' +
					encodeURIComponent(row.id)
			);
		} else if (!hasContent || confirm('替换当前输入和附件？尚未保存的输入会被替换。')) {
			restore(row);
			open = false;
		}
	}
	async function discard(row: SavedWork) {
		if (!confirm('从账号删除「' + row.title + '」？原始文件会保留。')) return;
		busy = true;
		try {
			await removeWork(active, row);
			await load();
		} catch (e) {
			error = formatError(e);
			busy = false;
		}
	}
</script>

<div class="text-xs text-gray-600 dark:text-gray-300">
	{#if !standalone}
		<button
			type="button"
			class="workspace-chip"
			aria-expanded={open}
			on:click={() => {
				open = !open;
				if (open) switchList(false);
			}}>{open ? '收起' : category === 'video' ? '账号剧本' : '草稿与模板'}</button
		>
	{/if}
	{#if standalone || open}
		<div
			class="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-overlay)] p-3 {standalone
				? ''
				: 'max-h-[40dvh] overflow-auto'}"
		>
			{#if editing !== undefined && category !== 'video'}
				<WorkEditor
					row={editing}
					{category}
					close={(changed) => {
						editing = undefined;
						if (changed) {
							query = '';
							if (entry) void goto('/workspace/files?tab=' + category);
							else void load();
						}
					}}
				/>
			{:else}
				{#if !standalone && category === 'chat'}
					<div class="flex flex-wrap gap-2">
						<button
							type="button"
							class="workspace-chip"
							disabled={busy}
							aria-pressed={!templates}
							on:click={() => switchList(false)}>当前草稿</button
						>
						<button
							type="button"
							class="workspace-chip"
							disabled={busy}
							aria-pressed={templates}
							on:click={() => switchList(true)}>使用模板</button
						>
						{#if templates}<a class="workspace-chip" href="/workspace/files?tab=template"
								>管理模板</a
							>{/if}
					</div>
				{/if}
				{#if entry}
					<a class="workspace-chip" href={'/workspace/files?tab=' + category}
						>查看全部{category === 'template' ? '模板' : '草稿'}</a
					>
				{:else if standalone || templates}
					<div class="flex gap-2 flex-wrap">
						<input
							class="workspace-field grow"
							type="search"
							aria-label="搜索已保存内容"
							placeholder="搜索名称、正文或附件"
							bind:value={query}
						/>
						{#if standalone && category === 'template'}<button
								type="button"
								class="workspace-chip"
								on:click={() => (editing = null)}>新建模板</button
							>{/if}
					</div>
				{/if}
				{#if !standalone && !templates}
					<div class="flex flex-wrap gap-2 items-center">
						<button
							class="workspace-chip"
							type="button"
							disabled={!loaded || busy || blocked}
							on:click={() => store()}>保存到账号</button
						>
						{#if current}<button
								class="workspace-chip"
								type="button"
								disabled={busy || blocked}
								on:click={() => store(false, true)}>另存一份</button
							>{/if}
					</div>
					{#if category === 'chat'}
						<details>
							<summary class="cursor-pointer py-1">存为常用任务模板</summary>
							<div class="flex flex-wrap gap-2 py-2">
								<input
									class="workspace-field"
									placeholder="模板名称"
									maxlength="160"
									bind:value={title}
								/>
								<input
									class="workspace-field"
									placeholder="工作目录（可选）"
									bind:value={directory}
								/>
								<input
									class="workspace-field"
									placeholder="交付要求（可选）"
									bind:value={delivery}
								/>
								<button
									type="button"
									class="workspace-chip"
									disabled={busy || blocked || !loaded}
									on:click={() => store(true)}>保存模板</button
								>
							</div>
						</details>
					{/if}
				{/if}
				{#if error}<button
						type="button"
						class="workspace-chip text-amber-700 dark:text-amber-300"
						on:click={() => load()}>{error} · 刷新版本</button
					>
				{:else if busy}正在读取或保存…
				{:else if !visible.length}
					<p class="py-3">
						{entry
							? '这条记录已移除或无法访问。'
							: term
								? '没有找到，试试其他关键词。'
								: active === 'template'
									? '还没有模板，可在「文件」中新建，也可从对话保存。'
									: '还没有保存的草稿。'}
					</p>
				{/if}
				{#each visible as row (row.id)}
					<div
						class="flex flex-wrap items-center gap-1 border-t border-[var(--surface-border)] pt-2"
					>
						<button
							type="button"
							class="text-left grow basis-40 min-w-0 max-w-full"
							disabled={busy || blocked}
							on:click={() => use(row)}
						>
							<strong class="block truncate">{row.title}</strong>
							<span class="block truncate"
								>{row.device} · {new Date(row.at * 1000).toLocaleString()} · {row.files.length} 个附件
								{row.dispatch ? dispatchLabel(row.dispatch) : ''}</span
							>
							<span class="block truncate"
								>{row.directory}
								{row.delivery}
								{category === 'video' ? '剧本和制作设置' : row.text.slice(0, 80)}</span
							>
						</button>
						<button
							type="button"
							class="workspace-chip"
							disabled={busy || blocked}
							on:click={() => use(row)}>带入</button
						>
						{#if standalone}<button
								type="button"
								class="workspace-chip"
								disabled={busy}
								on:click={() => (editing = row)}>编辑</button
							>{/if}
						{#if !templates}<button
								type="button"
								class="workspace-chip text-red-600 dark:text-red-400"
								disabled={busy}
								on:click={() => discard(row)}>删除</button
							>{/if}
					</div>
					{#if entry && active !== 'video'}
						<p class="whitespace-pre-wrap break-all max-h-[32dvh] overflow-auto text-sm p-2">
							{row.text}
						</p>
					{/if}
				{/each}
			{/if}
		</div>
	{/if}
</div>
