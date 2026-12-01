<script context="module" lang="ts">
	import { lazy } from '$lib/utils/lazy-load';

	// Markdown brings the reply renderer (marked, KaTeX and CodeMirror hooks); Collapsible only
	// needs it for a tool call's or an error's details, and Collapsible is also the sidebar's
	// folder row. One load for every instance; once here it renders at once.
	const markdown = lazy(() => import('$lib/components/chat/Messages/Markdown.svelte'));
</script>

<script lang="ts">
	let Markdown: any = markdown.loaded;
	if (!Markdown) void markdown.load().then((component) => (Markdown = component));
</script>

{#if Markdown}
	<svelte:component this={Markdown} {...$$props} />
{/if}
