<script lang="ts">
	import Modal from '$lib/components/common/Modal.svelte';
	import CitationDetail from './CitationDetail.svelte';

	export let show = false;
	export let citation;
	export let showPercentage = false;
	export let showRelevance = true;
	export let claim = '';
</script>

<Modal size="lg" bind:show>
	<CitationDetail
		{citation}
		{showPercentage}
		{showRelevance}
		{claim}
		onClose={() => {
			show = false;
		}}
	/>
</Modal>
