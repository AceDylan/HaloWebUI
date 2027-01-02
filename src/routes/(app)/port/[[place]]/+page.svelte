<script lang="ts">
	// The port by its address (/port, /port/city…): it lies over the chat page.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { launchPath } from '$lib/components/orbit/launch';

	onMount(async () => {
		const path = $page.url.pathname + $page.url.search;
		await goto('/', { replaceState: true });
		launchPath(path);
	});
</script>
