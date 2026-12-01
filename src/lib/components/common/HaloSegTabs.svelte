<script lang="ts">
	/**
	 * A page's sub-tabs as the Halo segmented control (.halo-seg), kept in the address (?tab=,
	 * url-tab.ts): reload, Back and reopening the page keep the tab. `value` follows the address
	 * (bind it). Each tab's content (an icon before the label) can come from the slot (`let:tab`).
	 */
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { tabFromUrl, urlForTab } from '$lib/utils/url-tab';

	export let tabs: { id: string; label: string }[] = [];
	export let value = '';
	export let param = 'tab';
	export let ariaLabel = '';
	export let className = '';

	$: ids = tabs.map((tab) => tab.id);
	$: value = tabFromUrl($page.url, ids, param);

	const select = (id: string) => {
		if (id === value) return;
		value = id;
		void goto(urlForTab($page.url, id, ids, param), {
			replaceState: true,
			noScroll: true,
			keepFocus: true
		});
	};
</script>

<div class="halo-seg halo-seg-tabs inline-flex max-w-full flex-wrap items-center self-start {className}" role="tablist" aria-label={ariaLabel || undefined}>
	{#each tabs as tab (tab.id)}
		<button
			type="button"
			role="tab"
			aria-selected={value === tab.id}
			data-active={value === tab.id ? '' : undefined}
			class="flex min-w-0 items-center"
			on:click={() => select(tab.id)}
		>
			<slot {tab}><span class="min-w-0 truncate">{tab.label}</span></slot>
		</button>
	{/each}
</div>
