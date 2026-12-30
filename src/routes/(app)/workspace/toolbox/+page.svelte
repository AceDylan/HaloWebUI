<script lang="ts">
	import { page } from '$app/stores';
	import Toolbox from '$lib/components/toolbox/Toolbox.svelte';
</script>

<Toolbox tool={$page.url.searchParams.get('tool')} />
