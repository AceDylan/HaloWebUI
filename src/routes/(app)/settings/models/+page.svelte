<script lang="ts">
	import ModelsSettingsPage from '$lib/components/settings/ModelsSettingsPage.svelte';
	import { user } from '$lib/stores';
</script>

{#if $user?.role === 'admin'}
	<ModelsSettingsPage />
{/if}
