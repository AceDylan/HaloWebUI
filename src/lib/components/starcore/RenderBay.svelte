<script lang="ts">
	import RenderSlot from './RenderSlot.svelte';

	/**
	 * The slots of one render, laid out by how many were asked for: one alone (its own
	 * proportions once drawn), three in a row, else two per row. The image studio and an image
	 * reply in a chat both use it; each fills a drawn slot (slot cell) and its actions (slot
	 * actions), and a failed one's retry (slot retry), with `item` and `index`.
	 */
	type Item = { state: 'rendering' | 'ready' | 'failed'; error?: string; hint?: string; [key: string]: any };
	export let items: Item[] = [];
	/** width / height of the pictures asked for. */
	export let ratio = 0.8;
	export let waited: number | null = null;
	/** Fresh results: develop as they appear. */
	export let develop = false;
	/** A cap on the grid's width (a chat reply), px; none: the room it has. */
	export let maxWidth: number | null = null;
	export let label = '';

	$: count = Math.max(1, items.length);
	$: columns = count <= 1 ? 1 : count === 3 ? 3 : 2;
</script>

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
		>
			<slot name="cell" {item} index={i} />
			<svelte:fragment slot="actions"><slot name="actions" {item} index={i} /></svelte:fragment>
			<svelte:fragment slot="retry"><slot name="retry" {item} index={i} /></svelte:fragment>
		</RenderSlot>
	{/each}
</div>
