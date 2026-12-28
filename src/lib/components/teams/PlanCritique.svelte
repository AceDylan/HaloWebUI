<script lang="ts">
	import { createEventDispatcher } from 'svelte';

	import type { PlanCritique } from '$lib/apis/teams';
	import { CRITIQUE_KIND, critiqueFeedback } from './model';

	/**
	 * 「挑一遍」 on the approval page: what one or two models of other companies found in the lead's plan
	 * (漏了 / 多余 / 要改). Nothing changes by itself: the lead plans again with what is ticked.
	 */
	export let look: PlanCritique;
	/** The user can still change this plan. */
	export let editable = false;
	export let busy = false;

	const dispatch = createEventDispatcher<{ apply: string; again: void }>();
	let ticked: Record<string, boolean> = {};

	$: items = look.items ?? [];
	$: chosen = items.filter((item) => ticked[item.id]);
	$: who = (look.reviewers ?? []).join('、');
</script>

<section class="dk-panel flex flex-col gap-2.5 px-4 py-3" aria-label="挑一遍" aria-busy={look.status === 'running'} data-plan-critique={look.status}>
	<div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
		<h3 class="text-sm font-semibold text-gray-900 dark:text-gray-50">挑一遍</h3>
		<span class="min-w-0 text-xs text-gray-500">
			{#if look.status === 'running'}
				{who || '别家的模型'} 正在对着目标看这份计划，不耽误你先批准
			{:else if look.status === 'failed'}
				没挑成：{look.error ?? '请稍后再试'}
			{:else if items.length}
				{who} 看过，列了 {items.length} 条
			{:else}
				{who} 看过，没发现要改的
			{/if}
		</span>
		{#if look.status === 'failed' && editable}
			<button type="button" class="tm-btn-ghost ml-auto !py-1 !text-xs" disabled={busy} on:click={() => dispatch('again')} data-plan-critique-again>再试一次</button>
		{/if}
	</div>
	{#if items.length}
		<ul class="flex flex-col gap-1.5">
			{#each items as item (item.id)}
				<li>
					<label class="critique-item flex min-h-10 items-start gap-2.5 px-3 py-2 text-xsm" data-plan-critique-item={item.kind}>
						{#if editable}
							<input type="checkbox" class="mt-0.5 size-4 shrink-0" bind:checked={ticked[item.id]} disabled={busy} />
						{/if}
						<span class="min-w-0 flex-1 leading-relaxed">
							<span
								class="mr-1 rounded-md px-1.5 py-0.5 text-2xs font-semibold {item.kind === 'extra'
									? 'bg-gray-500/10 text-gray-600 dark:text-gray-300'
									: 'bg-amber-500/10 text-amber-800 dark:text-amber-200'}">{CRITIQUE_KIND[item.kind]}{item.task ? ` #${item.task}` : ''}</span>
							<span class="break-words text-gray-900 dark:text-gray-100">{item.problem}</span>
							{#if item.fix}<span class="block break-words text-xs text-gray-600 dark:text-gray-400">改法：{item.fix}</span>{/if}
							{#if item.by.length > 1}<span class="block text-2xs text-gray-500">{item.by.join('、')} 都提到</span>{/if}
						</span>
					</label>
				</li>
			{/each}
		</ul>
		{#if editable}
			<button
				type="button"
				class="tm-btn-ghost self-start"
				disabled={busy || !chosen.length}
				on:click={() => dispatch('apply', critiqueFeedback(chosen))}
				data-plan-critique-apply>{chosen.length ? `按勾选的 ${chosen.length} 条重做计划` : '勾选要改的，再重做计划'}</button
			>
		{/if}
	{/if}
</section>

<style>
	.critique-item {
		border: 1px solid hsl(var(--tm-line));
		border-radius: 10px;
		background: hsl(var(--tm-surface));
		cursor: pointer;
	}
</style>
