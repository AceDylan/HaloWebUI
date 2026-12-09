<script lang="ts">
	import { elapsed } from './clock';
	import type { WorkRunRecap } from './work-run-recap';

	export let recap: WorkRunRecap;
</script>

<section aria-label="/work 运行复盘" class="tm-card-quiet mb-3 px-4 py-3 text-sm" data-work-recap>
	<h3 class="mb-2 font-semibold">/work 运行复盘</h3>
	{#if recap.additionalRounds}
		<p class="mb-2 text-xs text-gray-500">
			这是同一看板的累计记录，含 {recap.additionalRounds} 轮追加任务。
		</p>
	{/if}
	<dl class="flex flex-wrap gap-x-7 gap-y-3">
		{#if recap.wall !== null}
			<div>
				<dt class="text-xs text-gray-500">{recap.stopped ? '批准到停止派发' : '批准到看板完成'}</dt>
				<dd class="tm-num">{elapsed(recap.wall)}</dd>
			</div>
		{/if}
		{#if recap.longest}
			<div class="min-w-0 max-w-full">
				<dt class="text-xs text-gray-500">
					耗时最长的已完成任务{#if recap.measured < recap.completed}（{recap.measured}/{recap.completed}
						项有计时）{/if}
				</dt>
				<dd class="break-words">
					{recap.longest.label} · <span class="tm-num">{elapsed(recap.longest.seconds)}</span>
				</dd>
			</div>
		{/if}
		{#if recap.retries !== null}
			<div>
				<dt class="text-xs text-gray-500">已记录重跑</dt>
				<dd>{recap.retries} 次</dd>
			</div>
		{/if}
		{#if recap.switches !== null}
			<div>
				<dt class="text-xs text-gray-500">已记录改派</dt>
				<dd>{recap.switches} 次</dd>
			</div>
		{/if}
	</dl>
	{#if recap.details.length}
		<details class="mt-3 text-xs">
			<summary class="cursor-pointer">查看重跑与改派（{recap.details.length} 个任务）</summary>
			<ul class="mt-2 space-y-1">
				{#each recap.details as row}
					<li class="break-words">
						<b>{row.label}</b>{#if row.retries}
							· 重跑 {row.retries} 次{/if}{#each row.moves as move}
							· {move}{/each}
					</li>
				{/each}
			</ul>
		</details>
	{/if}
</section>
