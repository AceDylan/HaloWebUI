<script lang="ts">
	import { onDestroy } from 'svelte';
	import { library, type PersonalFile } from '$lib/apis/personal';
	import { formatError } from '$lib/utils/format-error';

	export let attachments: PersonalFile[] = [];
	let query = '';
	let favorites = false;
	let rows: PersonalFile[] = [];
	let loading = false;
	let error = '';
	let offset = 0;
	let total = 0;
	let sequence = 0;
	let timer: ReturnType<typeof setTimeout>;

	function refresh(text: string, favorite: boolean) {
		clearTimeout(timer);
		sequence++;
		rows = [];
		offset = total = 0;
		error = '';
		loading = true;
		timer = setTimeout(() => load(text, favorite), 200);
	}
	$: refresh(query.trim(), favorites);
	onDestroy(() => {
		clearTimeout(timer);
		sequence++;
	});

	async function load(text: string, favorite: boolean) {
		const seq = ++sequence;
		loading = true;
		error = '';
		try {
			const data = await library(text, {
				favorite: String(favorite),
				offset: String(offset),
				limit: '12'
			});
			if (seq !== sequence) return;
			const unique = new Map(rows.map((file) => [file.id, file]));
			for (const file of data.items) unique.set(file.id, file);
			rows = [...unique.values()];
			offset += data.items.length;
			total = data.total;
		} catch (e) {
			if (seq === sequence) error = formatError(e);
		} finally {
			if (seq === sequence) loading = false;
		}
	}

	function add(file: PersonalFile) {
		if (attachments.length < 8 && !attachments.some((f) => f.id === file.id)) {
			attachments = [...attachments, file];
		}
	}
</script>

<div class="space-y-2 rounded-xl border border-[var(--surface-border)] p-2 text-xs">
	<div class="flex flex-wrap items-center gap-2">
		<input
			type="search"
			bind:value={query}
			aria-label="搜索我的文件"
			placeholder="搜索我的文件"
			maxlength="256"
			class="workspace-field grow basis-40"
		/>
		<button
			type="button"
			class="workspace-chip"
			aria-pressed={favorites}
			on:click={() => (favorites = !favorites)}
		>
			{favorites ? '★' : '☆'} 只看收藏
		</button>
	</div>
	<div class="max-h-[28dvh] overflow-y-auto overscroll-contain">
		{#each rows as file (file.id)}
			{@const added = attachments.some((f) => f.id === file.id)}
			<button
				type="button"
				class="flex min-h-10 w-full items-center gap-2 rounded-lg px-2 text-left hover:bg-gray-500/10 disabled:opacity-60"
				disabled={added || attachments.length >= 8}
				on:click={() => add(file)}
			>
				<span class="min-w-0 grow truncate">{file.name}</span>
				<span class="shrink-0 text-primary-700 dark:text-primary-300"
					>{added ? '已添加' : '添加'}</span
				>
			</button>
		{/each}
		{#if loading}
			<p role="status" class="p-2">正在读取…</p>
		{:else if error || offset < total}
			<button
				type="button"
				class="workspace-chip mt-1"
				on:click={() => load(query.trim(), favorites)}
			>
				{error ? error + ' · 重试' : '加载更多文件'}
			</button>
		{:else if !rows.length}
			<p class="p-2">没有匹配的文件，可更换关键词或在「我的文件」上传。</p>
		{/if}
	</div>
</div>
