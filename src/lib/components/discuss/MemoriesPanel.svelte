<script lang="ts">
	import { slide } from 'svelte/transition';

	import type { DiscussAsk } from '$lib/apis/discussions';

	/** The user's own saved memories (设置 → 记忆) that everyone at the table was given with the question. */
	export let memories: DiscussAsk['memories'] = [];

	let open = false;
</script>

{#if memories?.length}
	<div class="dc-research flex flex-col gap-2" data-discuss-memories={memories.length}>
		<button
			type="button"
			class="dc-chip w-fit !text-gray-700 dark:!text-gray-200"
			aria-expanded={open}
			on:click={() => (open = !open)}
			data-discuss-memories-toggle
		>
			<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
				><path d="M4 2.5h8v11L8 10.8 4 13.5z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" /></svg
			>
			参考了你的 {memories.length} 条记忆
			<svg class="size-3 transition-transform {open ? 'rotate-180' : ''}" viewBox="0 0 12 12" fill="none" aria-hidden="true"
				><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg
			>
		</button>
		{#if open}
			<div class="flex flex-col gap-1.5 rounded-xl bg-gray-500/5 p-3 text-xs leading-relaxed" transition:slide={{ duration: 180 }}>
				<ul class="flex flex-col gap-1">
					{#each memories as item (item.id)}
						<li class="text-gray-700 dark:text-gray-200">
							{item.text}{#if item.pinned}<span class="ml-1.5 text-gray-400">置顶</span>{/if}
						</li>
					{/each}
				</ul>
				<p class="text-gray-500 dark:text-gray-400">
					参加讨论的每个模型都看到了。不想带：新建讨论时关掉「参考我的记忆」，或在 设置 → 记忆 里整个关掉。
				</p>
			</div>
		{/if}
	</div>
{/if}
