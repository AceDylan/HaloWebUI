<script lang="ts">
	import EngineMark from './EngineMark.svelte';
	import type { PipeNode } from './deck';

	/** One stop of the pipeline strip: its dot (the state) and, beside the chain, its label, count,
	 *  engines and who. The strip decides whether it is a button. */
	export let node: PipeNode;
	export let engines: string[] = [];
</script>

<span class="dk-dot" aria-hidden="true">
	{#if node.state === 'done'}
		<svg viewBox="0 0 12 12" fill="none"
			><path d="m2.4 6.3 2.3 2.3 4.9-5.1" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg
		>
	{:else if node.state === 'failed'}
		<svg viewBox="0 0 12 12" fill="none"
			><path d="m3.4 3.4 5.2 5.2m0-5.2-5.2 5.2" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg
		>
	{:else if node.state === 'active'}
		<i class="dk-core" /><i class="dk-orbit" />
	{:else if node.state === 'waiting'}
		<i class="dk-core" />
	{:else if node.state === 'stopped'}
		<i class="dk-pause" />
	{:else if node.state === 'skipped'}
		<i class="dk-dash" />
	{/if}
</span>
<span class="dk-stop-text" aria-hidden="true">
	<span class="dk-stop-label"
		><span>{node.label}</span>{#if node.pause && !node.meter}<span class="dk-pause-mark" data-pipe-pause
				><svg viewBox="0 0 10 10"><path d="M3.4 2.4v5.2M6.6 2.4v5.2" /></svg></span
			>{/if}{#if node.meter}<span class="dk-stop-meter" data-pipe-meter
				>{node.meter.done}/{node.meter.total}</span
			>{/if}</span
	>
	{#if engines.length || node.sub}
		<span class="dk-stop-sub">
			{#each engines as runner (runner)}<EngineMark {runner} />{/each}
			{#if node.sub}<span class="dk-sub-text">{node.sub}</span>{/if}
		</span>
	{/if}
</span>
