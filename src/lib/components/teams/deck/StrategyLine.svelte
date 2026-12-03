<script lang="ts">
	import './deck.css';
	import StrategyDetail from './StrategyDetail.svelte';
	import type { WorkStrategy } from './deck';

	/**
	 * 策略摘要: one quiet line — the profile, how findings get fixed, the review before release —
	 * and, a tap away, the details (StrategyDetail). Never a block of text up front.
	 */
	export let strategy: WorkStrategy;
	export let open = false;
	/** the flow line in the details (where no pipeline strip draws it) */
	export let flow = false;
	const id = `dk-strategy-${Math.random().toString(36).slice(2, 8)}`;

	$: parts = [strategy.review?.text ?? '', strategy.audit ? `独立审查 ${strategy.audit.rounds ? `最多 ${strategy.audit.rounds} 轮` : ''}`.trim() : ''].filter(Boolean);
	$: detailed = !!(strategy.roles.length || strategy.review || strategy.audit || (flow && strategy.flow));
</script>

<div class="dk-strategy-line" data-strategy-line>
	<button
		type="button"
		class="dk-strategy-toggle"
		aria-expanded={open}
		aria-controls={id}
		disabled={!detailed}
		on:click={() => (open = !open)}
		data-strategy-toggle
	>
		<span class="dk-code dk-code-dim">策略</span>
		{#if strategy.presetLabel}<b class="dk-strategy-preset">{strategy.presetLabel}</b>{/if}
		{#if parts.length}<span class="dk-strategy-sum">{parts.join(' · ')}</span>{/if}
		{#if detailed}<svg class="dk-strategy-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="m3.5 4.75 2.5 2.5 2.5-2.5" /></svg
			>{/if}
	</button>
	{#if open}
		<div {id}><StrategyDetail {strategy} {flow} /></div>
	{/if}
</div>
