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
					if ($user?.id === owner) drafts = rows.slice(0, 3);
				})
				.catch(() => {});
	});
	$: waiting =
		$hermesActivityRows.runs.filter((r) => r.awaiting_approval).length +
		$hermesActivityRows.work.filter((w) => w.state === 'waiting').length;
	$: total = $hermesActivityRows.runs.length + $hermesActivityRows.background.length + $hermesActivityRows.work.length;
</script>

{#if drafts.length || total}
	<div
		class="mx-auto flex max-w-4xl flex-wrap items-center justify-center gap-2 text-xs text-gray-600 dark:text-gray-300"
	>
		<span>继续上次</span>
		{#if total}<button
				type="button"
				class="bg-sky-500/10 rounded-xl px-3 py-2"
				on:click={() => showTaskInbox.set(true)}>进行中 {total-waiting} · 等你处理 {waiting}</button
			>{/if}
		{#each drafts.slice(0, total ? 2 : 3) as row}
			<a
				class="max-w-[14rem] truncate rounded-xl px-3 py-2 bg-gray-500/10"
				data-sveltekit-reload={!row.origin}
				href={(row.origin ? '/c/' + encodeURIComponent(row.origin) : '/') +
					'?resume=chat&entry=' +
					encodeURIComponent(row.id)}>草稿 · {row.title}</a
			>
		{/each}
	</div>
{/if}
