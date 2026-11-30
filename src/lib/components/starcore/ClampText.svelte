<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';

	/**
	 * A text kept to a few lines (a run's question in its console), with 「展开全文」 when it does not
	 * fit and the whole of it in the tooltip. The element carries the whole text either way, so the
	 * page's hooks (data-answer-question …) passed through still read all of it.
	 */
	export let text = '';
	export let lines = 2;
	let className = '';
	export { className as class };

	let el: HTMLElement;
	let open = false;
	let overflows = false;
	let observer: ResizeObserver | null = null;

	const measure = () => {
		if (!el || open) return;
		overflows = el.scrollHeight > el.clientHeight + 1;
	};
	$: text, tick().then(measure);

	onMount(() => {
		measure();
		if (typeof ResizeObserver !== 'undefined') {
			observer = new ResizeObserver(() => measure());
			observer.observe(el);
		}
	});
	onDestroy(() => observer?.disconnect());
</script>

<p
	bind:this={el}
	class="sc-clamp {className}"
	style="--sc-lines: {lines}"
	data-open={open ? 'true' : 'false'}
	title={overflows && !open ? text : null}
	{...$$restProps}>{text}</p
>
{#if overflows || open}
	<button type="button" class="sc-clamp-toggle" aria-expanded={open} on:click={() => (open = !open)}
		>{open ? '收起' : '展开全文'}</button
	>
{/if}
