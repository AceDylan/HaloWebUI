<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';

	import { config } from '$lib/stores';
	import GroupPage from '$lib/components/teams/group/GroupPage.svelte';

	onMount(() => {
		if ($config && $config.features?.enable_agent_teams === false) goto('/');
	});
</script>

{#key $page.params.id}
	<GroupPage groupId={$page.params.id ?? ''} />
{/key}
