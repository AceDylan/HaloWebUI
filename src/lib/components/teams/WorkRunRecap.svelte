<script lang="ts">
	import DeckPanel from './deck/DeckPanel.svelte';
	import { elapsed } from './clock';
	import type { WorkRunRecap } from './work-run-recap';

	export let recap: WorkRunRecap;
	let className = '';
	export { className as class };
</script>

<DeckPanel code="/work" title="运行复盘" label="/work 运行复盘" class={className} data-work-recap>
	<svelte:fragment slot="meta">
		{#if recap.additionalRounds}
			<span class="truncate text-2xs text-gray-500 dark:text-gray-400"
				>同一看板的累计记录，含 {recap.additionalRounds} 轮追加任务</span
			>
		{/if}
	</svelte:fragment>
	<div class="px-4 py-3 text-sm">
		<dl class="flex flex-wrap gap-x-7 gap-y-3">
			{#if recap.wall !== null}
				<div>
					<dt class="text-2xs text-gray-500 dark:text-gray-400">{recap.stopped ? '批准到停止派发' : '批准到看板完成'}</dt>
					<dd class="tm-num text-gray-900 dark:text-gray-100">{elapsed(recap.wall)}</dd>
				</div>
			{/if}
			{#if recap.longest}
				<div class="min-w-0 max-w-full">
					<dt class="text-2xs text-gray-500 dark:text-gray-400">
						耗时最长的已完成任务{#if recap.measured < recap.completed}（{recap.measured}/{recap.completed}
							项有计时）{/if}
					</dt>
					<dd class="break-words text-gray-900 dark:text-gray-100">
						{recap.longest.label} · <span class="tm-num">{elapsed(recap.longest.seconds)}</span>
					</dd>
				</div>
			{/if}
			{#if recap.retries !== null}
				<div>
					<dt class="text-2xs text-gray-500 dark:text-gray-400">已记录重跑</dt>
					<dd class="text-gray-900 dark:text-gray-100"><span class="tm-num">{recap.retries}</span> 次</dd>
				</div>
			{/if}
			{#if recap.switches !== null}
				<div>
					<dt class="text-2xs text-gray-500 dark:text-gray-400">已记录改派</dt>
					<dd class="text-gray-900 dark:text-gray-100"><span class="tm-num">{recap.switches}</span> 次</dd>
				</div>
			{/if}
		</dl>
		{#if recap.details.length}
			<details class="mt-3 text-xs text-gray-600 dark:text-gray-300">
				<summary class="cursor-pointer text-gray-500 dark:text-gray-400">查看重跑与改派（{recap.details.length} 个任务）</summary>
				<ul class="mt-2 space-y-1">
					{#each recap.details as row}
						<li class="break-words">
							<b class="font-medium text-gray-800 dark:text-gray-100">{row.label}</b>{#if row.retries}
								· 重跑 {row.retries} 次{/if}{#each row.moves as move}
								· {move}{/each}
						</li>
					{/each}
				</ul>
			</details>
		{/if}
	</div>
</DeckPanel>
