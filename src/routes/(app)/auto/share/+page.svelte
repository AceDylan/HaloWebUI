<script lang="ts">
	import { WEBUI_NAME } from '$lib/stores';
	import AutoHome from '$lib/components/auto/AutoHome.svelte';
</script>

<svelte:head><title>系统分享草稿 | {$WEBUI_NAME}</title></svelte:head>
<AutoHome systemShare />
