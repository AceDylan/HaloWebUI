<script lang="ts">
	/** 工具: the cards, or the one tool the address names. */
	import { onDestroy } from 'svelte';
	import LayoutGrid from 'lucide-svelte/icons/layout-grid';
	import SidebarModeIcon from '$lib/components/layout/Sidebar/SidebarModeIcon.svelte';
	import { playOn } from '$lib/components/orbit/on';
	import { user } from '$lib/stores';
	import { TOOLS, findTool, toolHref } from '$lib/utils/toolbox/tools';
	import { REGISTRY } from './registry';
	import { enterTool } from './shared';
	import '$lib/components/links/links.css';
	import './toolbox.css';

	/** the key of a tool; anything else shows the cards */
	export let tool: string | null = null;

	$: current = findTool(tool);
	const load = (key: string) => REGISTRY[key].load();
	$: loading = current ? load(current.key) : null;
	$: enterTool(current?.key ?? '');
	onDestroy(() => enterTool(''));
</script>

<div
	class="lk space-y-4 text-sm text-gray-800 dark:text-gray-100"
	data-halo-toolbox={current?.key ?? ''}
>
	<!-- laid out like workspace/shell/WorkspaceHero, with the sidebar's own icon -->
	<header class="halo-page-head @container">
		<div class="flex items-start gap-x-3.5 gap-y-3">
			<div class="halo-page-icon shrink-0">
				{#if current}
					<svelte:component this={REGISTRY[current.key].icon} strokeWidth={2} aria-hidden="true" />
				{:else}
					<SidebarModeIcon mode="toolbox" className="size-[18px]" />
				{/if}
			</div>
			<div class="min-w-0 max-w-3xl flex-1">
				<h1 class="halo-page-title">{current?.label ?? '工具'}</h1>
				<p class="halo-page-desc">
					{current?.desc ??
						'随手用的小工具。除了链接要点和阅后即焚，内容都只在浏览器里处理，不会上传。'}
				</p>
			</div>
			{#if current}
				<a class="workspace-chip ml-auto" href="/workspace/toolbox"
					><LayoutGrid class="size-3.5" aria-hidden="true" />全部工具</a
				>
			{/if}
		</div>
	</header>

	{#if $playOn && $user?.id}
		{#await import('$lib/components/orbit/ToolboxCraftBar.svelte') then { default: ToolboxCraftBar }}
			<ToolboxCraftBar tool={current?.key ?? null} owner={$user.id} />
		{:catch}<!-- optional play layer -->{/await}
	{/if}

	{#if current}
		{#key current.key}
			{#await loading}
				<p class="lk-note" role="status">正在打开…</p>
			{:then module}
				{#if module}
					<svelte:component this={module.default} />{/if}
			{:catch}
				<p class="tb-error" role="alert">
					没有打开，可能是网络断了，或者页面刚更新过。
					<button
						type="button"
						class="workspace-chip ml-2"
						on:click={() => current && (loading = load(current.key))}>重试</button
					>
				</p>
			{/await}
		{/key}
	{:else}
		<div class="lk-page">
			<ul class="tb-cards">
				{#each TOOLS as item (item.key)}
					<li class="m-0 min-w-0">
						<a class="tb-card" href={toolHref(item.key)} data-tool-card={item.key}>
							<svelte:component
								this={REGISTRY[item.key].icon}
								class="size-5"
								strokeWidth={1.75}
								aria-hidden="true"
							/>
							<span class="min-w-0">
								<strong>{item.label}</strong>
								<span class="lk-note mt-0.5 block">{item.desc}</span>
							</span>
						</a>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>
