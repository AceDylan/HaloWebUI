<script lang="ts">
	import { page } from '$app/stores';
	import { user } from '$lib/stores';
	import Videos from '$lib/components/workspace/Videos.svelte';
</script>

{#if $user?.id}
	{#key $user.id}<Videos linkedItem={$page.url.searchParams.get('item') ?? ''} />{/key}
{/if}
