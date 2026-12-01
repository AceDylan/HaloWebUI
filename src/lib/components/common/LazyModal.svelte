<script lang="ts">
	/**
	 * A dialog that loads when it is first opened (lib/utils/lazy-load.ts): until then the page
	 * does not carry its code. `show` binds through; other props go to the dialog as they are,
	 * and its `change` / `close` events come back out. A load that fails closes it again (and
	 * says why) instead of leaving a click that did nothing.
	 */
	import type { Lazy } from '$lib/utils/lazy-load';

	export let modal: Lazy<any>;
	export let show = false;

	let Component: any = modal.loaded;
	$: if (show && !Component) {
		void modal.load().then((component) => {
			if (component) Component = component;
			else show = false;
		});
	}
</script>

{#if Component}
	<svelte:component this={Component} bind:show {...$$restProps} on:change on:close />
{/if}
