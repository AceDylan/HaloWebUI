<script lang="ts">
	import { user } from '$lib/stores';
	import Videos from '$lib/components/workspace/Videos.svelte';
</script>

{#if $user?.id}
	{#key $user.id}<Videos />{/key}
{/if}
