<script lang="ts">
	import { page } from '$app/stores';
	import { user } from '$lib/stores';
	import Journal from '$lib/components/workspace/Journal.svelte';
	import Notes from '$lib/components/workspace/Notes.svelte';

	$: linkedItem = $page.url.searchParams.get('item') ?? '';
</script>

{#if $user?.role === 'admin'}
	<Journal {linkedItem} drafts={$page.url.searchParams.get('tab') === 'drafts'} />
{:else}
	<Notes {linkedItem} />
{/if}
