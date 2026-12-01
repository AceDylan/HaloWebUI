<script lang="ts">
	// LazyModal.mount-test.ts: a dialog stand-in with a `show` it can close itself.
	import { createEventDispatcher } from 'svelte';
	export let show = false;
	export let title = '';
	const dispatch = createEventDispatcher();
</script>

{#if show}
	<div data-dialog>
		{title}
		<button data-close on:click={() => ((show = false), dispatch('change'))}>x</button>
	</div>
{/if}
