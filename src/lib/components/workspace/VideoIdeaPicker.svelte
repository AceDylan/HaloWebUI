<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { searchVaultNotes, type VaultNoteHit } from '$lib/apis/vault';
	import { IDEA_FOLDER, validIdeaPath } from './video-idea';

	export let selected = '';
	export let disabled = false;
	let open = false, query = '', busy = false, error = '';
	let rows: VaultNoteHit[] = [];
	const dispatch = createEventDispatcher<{ choose: {path: string; title: string} }>();
	const search = async () => {
		if (busy) return;
		busy = true;
		error = '';
		rows = [];
		try {
			const result = await searchVaultNotes(localStorage.token, query.trim() || IDEA_FOLDER, 50);
			if (!result.enabled) error = '未接入只读笔记库。';
			else rows = result.notes.filter(n => validIdeaPath(n.path));
		} catch { error = '暂时无法读取选题，请重试。'; }
		finally { busy = false; }
	};
	const pick = (path: string, title: string) => { dispatch('choose', {path, title}); open = false; };
</script>

<div class="space-y-1 px-4 pt-3 text-xs" data-video-idea-picker>
	<button type="button" class="sc-opt" {disabled} aria-expanded={open}
		on:click={() => { open = !open; if (open) void search(); }}>关联已有选题</button>
	{#if selected}
		<span class="break-all" data-video-idea-selected>{selected}</span>
		<button type="button" class="sc-opt" {disabled} on:click={() => pick('', '')}>解除关联</button>
	{/if}
	{#if open}
		<p>选择后，空白草稿会填入标题；已有剧本不会覆盖。不会导入笔记正文。</p>
		<label>选题关键词 <input class="vs-well p-1" bind:value={query} maxlength="200"
			on:keydown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search(); } }} /></label>
		<button type="button" disabled={disabled || busy} on:click={search}>搜索</button>
		{#if busy}<span>查找中…</span>{:else if error}<span>{error}</span>
		{:else if !rows.length}<span>没有找到匹配的选题笔记。</span>{/if}
		<div class="max-h-40 overflow-y-auto">
			{#each rows as row (row.path)}
				<button type="button" class="block p-1 text-left hover:underline" {disabled} data-video-idea-pick={row.path}
					title={row.path} on:click={() => pick(row.path, row.title)}>{row.title}</button>
			{/each}
		</div>
	{/if}
</div>
