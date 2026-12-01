<script lang="ts">
	/**
	 * The app's action button: primary (ink; the energy gradient under the sci-fi layer,
	 * scifi-modes.css), secondary, danger, ghost; md or sm; loading shows a spinner and blocks
	 * clicks. Styles: halo.css "Halo buttons" (the same classes serve plain <button>s).
	 */
	import Spinner from './Spinner.svelte';

	export let variant: 'primary' | 'secondary' | 'danger' | 'ghost' = 'primary';
	export let size: 'sm' | 'md' = 'md';
	export let type: 'button' | 'submit' | 'reset' = 'button';
	export let loading = false;
	export let disabled = false;
	export let className = '';
</script>

<button
	{type}
	class="halo-button halo-button--{variant} halo-button--{size} {className}"
	disabled={disabled || loading}
	aria-busy={loading || undefined}
	data-halo-button={variant}
	{...$$restProps}
	on:click
>
	{#if loading}
		<Spinner className="size-4" />
	{/if}
	<slot />
</button>
