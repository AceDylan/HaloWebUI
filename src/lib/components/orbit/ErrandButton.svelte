<script lang="ts">
	// The way to a 真事卡 between two rounds: a button that is only there when something waits.
	import { artUrl } from './art';
	import { errandsFor, stock } from './errands';
	import { offPlays } from './off';
	import { save } from './save';

	/** what this game gives for one */
	export let boon = '';
	export let onOpen: () => void;
	$: count = $offPlays.has('errand') ? 0 : errandsFor($save, $stock).length;
</script>

{#if count}
	<button type="button" class="g-btn is-sky" on:click={onOpen} data-halo-errand-button>
		<img src={artUrl('icon-ticket')} alt="" />顺手办件真事{boon ? `，${boon}` : ''}
	</button>
{/if}
