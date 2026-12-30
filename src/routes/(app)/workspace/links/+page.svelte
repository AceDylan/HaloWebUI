<script lang="ts">
	import { page } from '$app/stores';
	import BurnComposer from '$lib/components/links/BurnComposer.svelte';
	import LinkDigest from '$lib/components/links/LinkDigest.svelte';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import '$lib/components/links/links.css';

	// Two boxes on two tabs, never one that guesses: what goes into 阅后即焚 must not reach a model.
	const TABS = [
		{ key: 'digest', label: '链接要点' },
		{ key: 'burn', label: '阅后即焚' }
	];
	$: tab = $page.url.searchParams.get('tab') === 'burn' ? 'burn' : 'digest';
</script>

<div class="lk space-y-4 text-sm text-gray-800 dark:text-gray-100">
	<!-- laid out like workspace/shell/WorkspaceHero, with the sidebar's own icon -->
	<header class="halo-page-head @container">
		<div class="flex flex-wrap items-start gap-x-3.5 gap-y-3">
			<div class="halo-page-icon shrink-0"><SidebarModeIcon mode="links" className="size-[18px]" /></div>
			<div class="min-w-0 max-w-3xl flex-1 basis-60">
				<h1 class="halo-page-title">链接工具</h1>
				<p class="halo-page-desc">
					{tab === 'burn' ? '把密码、密钥发给别人，看一次就销毁。' : '贴一个链接，读出文章、视频或 GitHub 仓库的要点。'}
				</p>
			</div>
			<nav
				class="lk-tabs halo-seg halo-seg-tabs inline-flex max-w-full items-center self-center"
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
		</div>
	</header>
	{#if tab === 'burn'}<BurnComposer />{:else}<LinkDigest />{/if}
</div>
