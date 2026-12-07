<script lang="ts">
	// Now a tab of the 模型 page; old links and bookmarks land there.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { modelsSettingsHref } from '$lib/components/settings/settings-nav';

	onMount(() => {
		goto(modelsSettingsHref('user-agent'), { replaceState: true });
	});
</script>
