<script lang="ts">
	import { WEBUI_NAME, user } from '$lib/stores';
	import AnswerHome from '$lib/components/answer/AnswerHome.svelte';
</script>

<svelte:head><title>精答 | {$WEBUI_NAME}</title></svelte:head>

{#key $user?.id}<AnswerHome />{/key}
