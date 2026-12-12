<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { selectedAssistantScene } from '$lib/stores';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import { saved, saveWork, removeWork, type SavedWork } from '$lib/apis/personal';
	import { dispatchLabel } from '$lib/utils/hermes';
	export let category: 'chat' | 'template' | 'video' = 'chat';
	export let standalone = false;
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
	async function load() {
		const seq = ++sequence;
		error = '';
		busy = true;
		try {
			const found = await saved(category);
			if (seq === sequence) {
				rows = found;
				loaded = true;
			}
		} catch (e) {
			error = formatError(e);
		} finally {
			if (seq === sequence) busy = false;
		}
	}
	onMount(() => {
		if (standalone) void load();
	});
	async function store(template = false, copy = false) {
		if (busy || blocked || !loaded) return;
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
			if (template) title = '';
			await load();
		} catch (e) {
			error = formatError(e);
			busy = false;
		}
	}
	async function use(row: SavedWork) {
		if (blocked || busy) return;
		if (row.attachments.length !== row.files.length)
			return toast.error('部分附件已失效，请从原任务恢复后再用');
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
			await removeWork(category, row);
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
			class="px-2 py-1.5 rounded-lg hover:bg-gray-500/10"
			aria-expanded={open}
			on:click={() => {
				open = !open;
				if (open) void load();
			}}>{open ? '收起' : category === 'video' ? '账号剧本' : '草稿与模板'}</button
		>
	{/if}
	{#if standalone || open}
		<div class="space-y-2 rounded-xl bg-gray-500/5 p-3 max-h-[40dvh] overflow-auto">
			{#if !standalone}
				<div class="flex flex-wrap gap-2 items-center">
					<button
						class="action"
						type="button"
						disabled={!loaded || busy || blocked}
						on:click={() => store()}>保存到账号</button
					>
					{#if current}<button
							class="action"
							type="button"
							disabled={busy || blocked}
							on:click={() => store(false, true)}>另存一份</button
						>{/if}
					{#if category === 'chat'}<a href="/workspace/files?tab=template">使用模板</a>{/if}
				</div>
				{#if category === 'chat'}
					<details>
						<summary class="cursor-pointer py-1">存为常用任务模板</summary>
						<div class="flex flex-wrap gap-2 py-2">
							<input placeholder="模板名称" maxlength="160" bind:value={title} />
							<input placeholder="工作目录（可选）" bind:value={directory} />
							<input placeholder="交付要求（可选）" bind:value={delivery} />
							<button
								type="button"
								class="action"
								disabled={busy || blocked || !loaded}
								on:click={() => store(true)}>保存模板</button
							>
						</div>
					</details>
				{/if}
			{/if}
			{#if error}<button type="button" class="text-amber-600" on:click={load}
					>{error} · 刷新版本</button
				>
			{:else if busy}正在读取或保存…
			{:else if !rows.length}还没有{category === 'template'
					? '模板，在对话输入后点「草稿与模板」保存'
					: '账号草稿'}。{/if}
			{#each rows.filter((row) => standalone || row.origin === origin) as row (row.id)}
				<div class="flex items-center gap-2 border-t border-gray-400/20 pt-2">
					<button
						type="button"
						class="text-left flex-1 min-w-0"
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
					<button type="button" class="action" disabled={busy || blocked} on:click={() => use(row)}
						>带入</button
					>
					<button type="button" class="p-2" disabled={busy} on:click={() => discard(row)}
						>删除</button
					>
				</div>
			{/each}
		</div>
	{/if}
</div>

<style>
	input,
	.action {
		background: rgb(120 135 160 / 0.12);
		border-radius: 10px;
		padding: 9px;
		min-width: 0;
		max-width: 100%;
	}
	button:disabled {
		opacity: 0.5;
	}
</style>
