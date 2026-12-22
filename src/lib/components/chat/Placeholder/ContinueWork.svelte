<script lang="ts">
	import { onMount } from 'svelte';
	import { showTaskInbox, user } from '$lib/stores';
	import { hermesActivityRows } from '$lib/utils/hermes-activity';
	import { saved, type SavedWork } from '$lib/apis/personal';
	let drafts: SavedWork[] = [];
	onMount(() => {
		const owner = $user?.id;
		if (owner)
			saved('chat')
				.then((rows) => {
					if ($user?.id === owner) drafts = rows.filter((row) => row.id !== 'new').slice(0, 3);
				})
				.catch(() => {});
	});
	$: waiting =
		$hermesActivityRows.runs.filter((r) => r.awaiting_approval).length +
		$hermesActivityRows.work.filter((w) => w.state === 'waiting').length;
	$: total =
		$hermesActivityRows.runs.length +
		$hermesActivityRows.background.length +
		$hermesActivityRows.work.length;
</script>

{#if drafts.length || total}
	<div
		class="mx-auto flex max-w-4xl flex-wrap items-center justify-center gap-2 text-xs text-gray-600 dark:text-gray-300"
	>
		<span>继续上次</span>
		{#if total}<button type="button" class="workspace-chip" on:click={() => showTaskInbox.set(true)}
				>进行中 {total - waiting} · 等你处理 {waiting}</button
			>{/if}
		{#each drafts.slice(0, total ? 2 : 3) as row}
			<a
				class="workspace-chip max-w-[14rem]"
				data-sveltekit-reload={!row.origin}
				href={(row.origin ? '/c/' + encodeURIComponent(row.origin) : '/') +
					'?resume=chat&entry=' +
					encodeURIComponent(row.id)}><span class="truncate">草稿 · {row.title}</span></a
			>
		{/each}
	</div>
{/if}
