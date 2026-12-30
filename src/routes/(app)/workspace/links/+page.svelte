<script lang="ts">
	// 链接工具 is part of 工具 now: old bookmarks land on the same tab there.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { toolHref } from '$lib/utils/toolbox/tools';

	onMount(() =>
		goto(toolHref($page.url.searchParams.get('tab') === 'burn' ? 'burn' : 'digest'), {
			replaceState: true
		})
	);
</script>
