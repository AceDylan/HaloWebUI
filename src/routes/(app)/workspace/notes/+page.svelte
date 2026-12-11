<script>
	import { page } from '$app/stores';
	import Notes from '$lib/components/workspace/Notes.svelte';
</script>

<Notes linkedItem={$page.url.searchParams.get('item') ?? ''} />
