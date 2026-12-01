<script lang="ts">
	/**
	 * The conversation map (Overview) with the flow context it needs. ChatControls loads this
	 * when the map is opened: @xyflow/svelte and its stylesheet are not part of the chat page.
	 */
	import { SvelteFlowProvider } from '@xyflow/svelte';
	import Overview from './Overview.svelte';

	export let history;
</script>

<SvelteFlowProvider>
	<Overview {history} on:nodeclick on:close />
</SvelteFlowProvider>
