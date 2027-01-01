<script lang="ts">
	import { playOn } from '$lib/components/orbit/on';
	import { readFlipPref, writeFlipPref } from '$lib/components/orbit/darkroom';
	import RenderSlot from './RenderSlot.svelte';

	/**
	 * The slots of one render, laid out by how many were asked for: one alone (its own
	 * proportions once drawn), three in a row, else two per row. The image studio and an image
	 * reply in a chat both use it; each fills a drawn slot (slot cell) and its actions (slot
	 * actions), and a failed one's retry (slot retry), with `item` and `index`.
	 */
	type Item = { state: 'rendering' | 'ready' | 'failed'; error?: string; hint?: string; [key: string]: unknown };
	export let items: Item[] = [];
	/** width / height of the pictures asked for. */
	export let ratio = 0.8;
	export let waited: number | null = null;
	/** Fresh results: develop as they appear. */
	export let develop = false;
	/** A cap on the grid's width (a chat reply), px; none: the room it has. */
	export let maxWidth: number | null = null;
	export let label = '';
	/** Show the opt-in darkroom manual-flip toggle while rendering. */
	export let allowFlip = true;

	let flipCover = readFlipPref();
	let revealNonce = 0;
	let coveredSlots: Record<number, boolean> = {};

	$: count = Math.max(1, items.length);
	$: columns = count <= 1 ? 1 : count === 3 ? 3 : 2;
	$: hasRendering = items.some((i) => i.state === 'rendering');
	$: coveredCount = Object.values(coveredSlots).filter(Boolean).length;
	$: showDarkroomBar = $playOn && allowFlip && (hasRendering || coveredCount > 0);

	function toggleFlip() {
		flipCover = !flipCover;
		writeFlipPref(flipCover);
	}
	function revealAll() {
		revealNonce += 1;
	}
</script>

{#if showDarkroomBar}
	<div class="darkroom-bar" data-halo-darkroom-bar>
		<label class="darkroom-toggle">
			<input type="checkbox" checked={flipCover} data-halo-darkroom-flip-toggle on:change={toggleFlip} />
			<span>冲印完先盖卡背，逐张翻开</span>
		</label>
		{#if coveredCount > 0}
			<button type="button" class="darkroom-reveal-all" data-halo-darkroom-reveal-all on:click={revealAll}>
				全部翻开（{coveredCount}）
			</button>
		{/if}
	</div>
{/if}

<div
	class="sc-bay"
	data-count={count}
	style="--sc-cols: {columns}; --sc-ratio: {ratio};{maxWidth ? ` max-width: ${count === 3 ? Math.round(maxWidth * 1.18) : maxWidth}px;` : ''}"
	aria-label={label || null}
	data-render-bay
>
	{#each items as item, i (i)}
		<RenderSlot
			state={item.state}
			index={i + 1}
			{ratio}
			natural={count === 1}
			{waited}
			error={item.error ?? ''}
			hint={item.hint ?? ''}
			{develop}
			flipCover={allowFlip && flipCover}
			{revealNonce}
			on:coverChange={(e) => {
				coveredSlots = { ...coveredSlots, [i]: e.detail };
			}}
		>
			<slot name="cell" {item} index={i} />
			<svelte:fragment slot="actions"><slot name="actions" {item} index={i} /></svelte:fragment>
			<svelte:fragment slot="retry"><slot name="retry" {item} index={i} /></svelte:fragment>
		</RenderSlot>
	{/each}
</div>

<style>
	.darkroom-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
		padding: 6px 10px;
		border-radius: 12px;
		background: rgba(45, 27, 84, 0.08);
		font-size: 12px;
	}
	:global(.dark) .darkroom-bar {
		background: rgba(255, 200, 61, 0.08);
	}
	.darkroom-toggle {
		display: inline-flex;
		min-height: 32px;
		align-items: center;
		gap: 6px;
		cursor: pointer;
		user-select: none;
	}
	.darkroom-toggle input {
		width: 16px;
		height: 16px;
		accent-color: #2a1440;
	}
	.darkroom-reveal-all {
		min-height: 32px;
		padding: 0 11px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
		font-size: 12px;
		font-weight: 700;
	}
</style>
