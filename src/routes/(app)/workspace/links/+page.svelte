<script lang="ts">
	import { page } from '$app/stores';
	import BurnComposer from '$lib/components/links/BurnComposer.svelte';
	import LinkDigest from '$lib/components/links/LinkDigest.svelte';

	// Two boxes on two tabs, never one that guesses: what goes into 阅后即焚 must not reach a model.
	const TABS = [
		{ key: 'digest', label: '链接要点' },
		{ key: 'burn', label: '阅后即焚' }
	];
	$: tab = $page.url.searchParams.get('tab') === 'burn' ? 'burn' : 'digest';
</script>

<div class="mx-auto w-full max-w-3xl space-y-4 text-sm text-gray-800 dark:text-gray-100">
	<header class="halo-page-head">
		<div class="min-w-0">
			<h1 class="halo-page-title">链接工具</h1>
			<p class="halo-page-desc">
				{tab === 'burn' ? '把密码、密钥发给别人，看一次就销毁。' : '贴一个链接，读出文章或视频的要点。'}
			</p>
		</div>
	</header>
	<nav
		class="halo-seg halo-seg-tabs inline-flex max-w-full flex-wrap items-center"
		aria-label="链接工具"
	>
		{#each TABS as item (item.key)}
			<a
				class="flex min-w-0 items-center"
				data-active={tab === item.key ? '' : undefined}
				aria-current={tab === item.key ? 'page' : undefined}
				href={'/workspace/links?tab=' + item.key}>{item.label}</a
			>
		{/each}
	</nav>
	{#if tab === 'burn'}<BurnComposer />{:else}<LinkDigest />{/if}
</div>
