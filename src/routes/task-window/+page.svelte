<script lang="ts">
	import { onMount } from 'svelte';

	import TaskWindow from '$lib/components/layout/TaskWindow.svelte';
	import { askHubOpen, followHubTheme, HUB_THEME_MESSAGE_TYPE, isFramed } from '$lib/utils/hub-embed';

	/**
	 * What the Bookmark Hub shows in the 置顶小窗 it opens for us (see hub-embed.ts). Our parent is
	 * that window: the Hub's origin, but not the window its messages come from.
	 */
	const framed = isFramed();
	// Chrome and Edge only, as is the window itself
	const hubOrigin = framed ? window.location.ancestorOrigins?.[0] : undefined;

	const onMessage = ({ origin, data }: MessageEvent) => {
		if (!hubOrigin || origin !== hubOrigin) return;
		if (data?.source !== 'hub' || data.type !== HUB_THEME_MESSAGE_TYPE) return;
		if (data.theme === 'dark' || data.theme === 'light')
			followHubTheme(data.theme, localStorage.theme ?? 'system');
	};

	onMount(() => {
		if (!framed) window.location.replace('/');
	});
</script>

<svelte:window on:message={onMessage} />
<svelte:head><title>Halo 任务</title></svelte:head>

{#if framed}
	<TaskWindow onOpen={(href) => void askHubOpen(href, hubOrigin)} />
{/if}
