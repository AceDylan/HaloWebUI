<script lang="ts">
	import './deck.css';
	import '$lib/components/starcore/starcore.css';

	/**
	 * 面板框: the one frame every part of the command deck sits in — a hairline, the hue's light
	 * along the top, viewfinder corners (sci-fi layer only), a head with a mono HUD code, a title,
	 * read-outs (slot meta) and controls (slot actions). `tone` lights the edge of the panel whose
	 * run is at work or waits for you; a list never uses it.
	 */
	export let code = '';
	export let title = '';
	export let tone: 'run' | 'user' | 'fail' | null = null;
	/** The element: a landmark (section, aside) or a plain box. */
	export let as: 'section' | 'div' | 'aside' | 'article' | 'header' = 'section';
	export let label: string | null = null;
	/** Whose hue lights it (data-sc-kind): the 协作台 by default; 视频工作台 borrows the frame. */
	export let kind = 'team';
	let className = '';
	export { className as class };
</script>

<svelte:element
	this={as}
	class="dk-panel {className}"
	data-tone={tone || undefined}
	data-sc-kind={kind}
	aria-label={label ?? (title || null)}
	{...$$restProps}
>
	{#if code || title || $$slots.meta || $$slots.actions}
		<div class="dk-panel-head">
			{#if code}<span class="dk-code">{code}</span>{/if}
			{#if title}<span class="dk-panel-title">{title}</span>{/if}
			{#if $$slots.meta}<span class="flex min-w-0 flex-1 items-center"><slot name="meta" /></span>{:else}<span class="flex-1" />{/if}
			{#if $$slots.actions}<span class="flex shrink-0 items-center gap-1.5"><slot name="actions" /></span>{/if}
		</div>
	{/if}
	<slot />
</svelte:element>
