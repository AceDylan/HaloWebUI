<script lang="ts">
	import type { AnswerRun, DeepQuestion, DeepResearch } from '$lib/apis/answers';
	import { domainOf } from '$lib/components/discuss/model';
	import { playOn } from '$lib/components/orbit/on';
	import { beaconsFromAnswerRun } from '$lib/components/orbit/beacon-map';
	import BeaconRadar from '$lib/components/orbit/BeaconRadar.svelte';
	import type { IntelPick } from '$lib/components/orbit/intel-officer';
	import { deepSpent, questionTitle } from './model';

	/**
	 * 深度研究 at work, and afterwards what it stands on: every question with where it is, the pages
	 * read for it and what was not found. Open while it searches; one line above the report once
	 * that is being written.
	 */
	export let run: AnswerRun;
	export let deep: DeepResearch;
	/** Something is running (not stopped, failed or cut off). */
	export let live = false;
	export let enableIntel = false;
	export let intelPicks: IntelPick[] = [];
	export let onIntelChange: ((picks: IntelPick[]) => void) | null = null;

	const noteOf = (q: DeepQuestion, busy: boolean) => {
		const pages = q.sources.length ? `${q.sources.length} 篇` : '';
		if (busy) return [q.status === 'searching' ? '在搜' : '在读', pages].filter(Boolean).join(' · ');
		if (q.status === 'done') return pages;
		if (q.status === 'thin') return ['没全查到', pages].filter(Boolean).join(' · ');
		return q.status === 'waiting' ? (live ? '排队中' : '还没查') : ['没查完', pages].filter(Boolean).join(' · ');
	};

	$: sources = run.research?.sources ?? [];
	$: byN = new Map(sources.map((s) => [s.n, s]));
	$: spent = deepSpent(deep, sources.length);
	$: round = deep.rounds[deep.rounds.length - 1];
	$: failed = deep.rounds.flatMap((r) => r.queries).filter((q) => q.status === 'error').length;
	$: searchingFor = (id: string) =>
		live && round?.status === 'running' ? round.queries.filter((q) => q.q === id && (q.status === 'running' || q.status === 'waiting')).map((q) => q.text) : [];
	$: liveBeacons = $playOn && live ? beaconsFromAnswerRun(run, live) : [];
	// follows the run until the user opens or closes it
	let open = !deep.researched;
	let touched = false;
	$: if (!touched) open = !deep.researched;
</script>

<details
	class="tm-card ad-deep"
	{open}
	on:toggle={(e) => {
		const now = e.currentTarget.open;
		if (now !== open) {
			open = now;
			touched = true;
		}
	}}
	data-deep-panel
>
	<summary class="ad-deep-head">
		<span class="tm-display text-sm font-semibold text-gray-900 dark:text-gray-50">{deep.researched ? '查了什么' : live ? '正在查' : '查到的'}</span>
		<span class="tm-num min-w-0 flex-1 text-xs text-gray-500 dark:text-gray-400" data-deep-spent>{spent || `${deep.questions.length} 个小问题`}</span>
		<svg class="ad-deep-caret size-3.5 shrink-0" viewBox="0 0 12 12" fill="none" aria-hidden="true"
			><path d="m3 4.5 3 3 3-3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg
		>
	</summary>

	{#if liveBeacons.length}
		<div class="px-3 pt-2">
			<BeaconRadar beacons={liveBeacons} live={true} {enableIntel} {intelPicks} {onIntelChange} />
		</div>
	{/if}

	<ol class="flex flex-col">
		{#each deep.questions as q, i (q.id)}
			{@const words = searchingFor(q.id)}
			{@const busy = live && (q.status === 'searching' || q.status === 'reading')}
			<li class="ad-deep-row" data-deep-row={q.id} data-status={busy ? 'busy' : q.status}>
				<details>
					<summary>
						<span class="ad-deep-mark" aria-hidden="true">
							{#if busy}
								<span class="size-3 animate-spin rounded-full border-2 border-current border-r-transparent" />
							{:else if q.status === 'done'}
								<svg class="size-3" viewBox="0 0 12 12" fill="none"
									><path d="m2.5 6.4 2.2 2.2 4.8-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg
								>
							{:else}
								<span class="tm-num text-2xs">{i + 1}</span>
							{/if}
						</span>
						<span class="min-w-0 flex-1">
							<span class="block text-xsm font-medium text-gray-900 dark:text-gray-100">{questionTitle(q)}</span>
							{#if words.length}
								<span class="mt-0.5 block truncate text-xs text-gray-500 dark:text-gray-400" data-deep-words>{words.join(' · ')}</span>
							{/if}
						</span>
						<span class="tm-num shrink-0 text-xs text-gray-500 dark:text-gray-400" data-deep-note>{noteOf(q, busy)}</span>
					</summary>
					<div class="flex flex-col gap-1.5 pb-3 pl-8 pr-1 text-xs leading-relaxed">
						{#if q.title}<p class="text-gray-600 dark:text-gray-300">{q.text}</p>{/if}
						{#if q.missing.length && !busy}
							<p class="text-amber-700 dark:text-amber-300" data-deep-missing>没查到：{q.missing.join('；')}</p>
						{/if}
						{#each q.sources as n (n)}
							{@const source = byN.get(n)}
							{#if source}
								<a href={source.url} target="_blank" rel="noopener noreferrer" class="ad-deep-source" title={source.title}
									><span class="tm-num text-gray-400">[{n}]</span><span class="min-w-0 truncate text-gray-800 dark:text-gray-100">{source.title}</span><span
										class="shrink-0 text-gray-400">{domainOf(source.url)}</span
									></a
								>
							{/if}
						{:else}
							<p class="text-gray-500 dark:text-gray-400">还没有读到网页</p>
						{/each}
					</div>
				</details>
			</li>
		{/each}
	</ol>
	{#if deep.notes.length || failed}
		<ul class="flex flex-col gap-0.5 px-4 pb-3 text-xs leading-relaxed text-gray-500 dark:text-gray-400" data-deep-notes>
			{#if failed}<li>{failed} 个搜索词没搜成，用的是其他搜到的资料</li>{/if}
			{#each deep.notes as note}<li>{note}</li>{/each}
		</ul>
	{/if}
</details>
