<script lang="ts">
	import { WEBUI_NAME, user } from '$lib/stores';
	import DiscussHome from '$lib/components/discuss/DiscussHome.svelte';
</script>

<svelte:head><title>讨论台 | {$WEBUI_NAME}</title></svelte:head>

{#key $user?.id}<DiscussHome />{/key}
