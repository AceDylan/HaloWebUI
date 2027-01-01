<script lang="ts">
	import './play-bar.css';

	export let open: boolean;
	/** what unfolding shows */
	export let label: string;
	export let toggle: () => void;
</script>

<button type="button" class="plb-btn is-link" aria-expanded={open} data-halo-play-fold on:click={toggle}>
	{open ? '收起' : label}
	<svg class:up={open} viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
		<path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
	</svg>
</button>

<style>
	svg {
		transition: transform 0.15s;
	}
	.up {
		transform: rotate(180deg);
	}
</style>
