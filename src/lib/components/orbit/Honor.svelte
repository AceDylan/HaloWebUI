<script lang="ts">
	// What real use has brought: the medals, the stamp book and the week's awards.
	import { onMount } from 'svelte';
	import { user } from '$lib/stores';
	import Awards from './Awards.svelte';
	import { artUrl } from './art';
	import { featRows, freshFeats, noteFeats, waitingCoins } from './feats';
	import FeatWall from './FeatWall.svelte';
	import { portLevel } from './base-data';
	import { book, deeds, loadTotals, totals, weeks } from './records';
	import { change, save } from './save';
	import StampBook from './StampBook.svelte';
	import { stampsWaiting } from './stamps';
	import type { Place } from './ui';
	import { loadVoyages } from './voyages';
	import { weeksWaiting } from './weeks';

	export let place: Place;
	export let go: (place: Place) => void;

	const crew = $user?.role === 'admin';
	let ready = false;
	onMount(() => {
		// an old or partial answer would show too little, and a prize is taken by what is shown
		void Promise.all([loadTotals(30_000), crew ? loadVoyages(30_000) : null]).finally(() => (ready = true));
	});

	$: rows = featRows({ deeds: $deeds, totals: $totals, save: $save, stamps: $book.size, portLevel: portLevel($save) }, crew);
	$: if (ready) note(rows);
	/** seen here, they need no message any more */
	function note(all: typeof rows) {
		const news = freshFeats($save, all);
		if (news.length) change((s) => noteFeats(s, news));
	}
	$: tabs = [
		{ id: 'feats', name: '成就墙', waits: waitingCoins(rows) > 0 },
		{ id: 'stamps', name: '集邮册', waits: stampsWaiting($save, $book).coins > 0 },
		{ id: 'awards', name: '每周颁奖', waits: weeksWaiting($save, $weeks).length > 0 }
	] satisfies Array<{ id: Place; name: string; waits: boolean }>;
</script>

{#if !ready}
	<div class="g-wait"><img src={artUrl('icon-trophy')} alt="" /><span>正在翻记录…</span></div>
{:else}
	{#if crew}
		<div class="g-tabs">
			{#each tabs as tab (tab.id)}
				<button type="button" aria-pressed={place === tab.id} on:click={() => go(tab.id)}>{tab.name}{#if tab.waits}<i aria-label="有奖可领"></i>{/if}</button>
			{/each}
		</div>
	{/if}
	<div class="g-roll">
		{#if place === 'stamps' && crew}
			<StampBook />
		{:else if place === 'awards' && crew}
			<Awards />
		{:else}
			<FeatWall {rows} {go} />
		{/if}
	</div>
{/if}
