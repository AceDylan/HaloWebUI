<script lang="ts">
	// What a finished report still waits for, as one strip that opens: the crate it brought, a word
	// on the cross-review, and what was asked for, point by point. A single one of them stands for
	// itself. Each part keeps its own component and its own coins.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import { buildBingoCards, getPickedSuggestions, summarizeBingo } from './bingo';
	import { offPlays } from './off';
	import { crateOfRun, crateOpened } from './orbit';
	import ReportCrate from './ReportCrate.svelte';
	import { reviewRated, type CrossReviewInfo } from './review-score';
	import ReviewVerdictBar from './ReviewVerdictBar.svelte';
	import { closeSave, openSave, save } from './save';
	import TaskBingo from './TaskBingo.svelte';
	import { loadVoyages, recallVoyages, voyages } from './voyages';

	export let runId: string;
	export let agent: string;
	export let owner: string;
	/** when the report came, seconds; null: it brought no crate */
	export let crateAt: number | null = null;
	export let review: CrossReviewInfo | null = null;
	/** the request it answers; null: nothing to hold against it */
	export let asked: string | null = null;
	export let chatId = '';
	export let reportText = '';
	export let messageElementId = '';

	let open = false;
	let ready = false;

	onMount(() => {
		if (crateAt !== null) {
			recallVoyages(owner);
			void loadVoyages(10 * 60_000);
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	/** How many of the points are looked at; what the report says of them is the grid's to find. */
	const points = (prompt: string) => {
		const draft = getPickedSuggestions(chatId, { prompt });
		return summarizeBingo(buildBingoCards({ runId, prompt, pickedTitles: draft?.titles, release: draft?.release }));
	};

	$: crate = crateAt === null ? null : crateOfRun($voyages, { id: runId, agent, at: crateAt });
	$: judged = review && !$offPlays.has('xrev') ? review : null;
	// the save first: what was ticked on another device comes with it
	$: list = asked !== null && $save && ready && !$offPlays.has('bingo') ? points(asked) : null;
	$: listed = list && list.total >= 2 ? list : null;
	$: parts = [
		crate && { open: !crateOpened($save, crate.id), word: '补给箱没开' },
		judged && { open: !reviewRated($save, runId), word: '复核还没评' },
		listed && { open: !listed.allChecked, word: `要求核对了 ${listed.checked}/${listed.total}` }
	].filter((part): part is { open: boolean; word: string } => !!part);
	$: waiting = parts.filter((part) => part.open);
</script>

{#if ready && parts.length}
	{#if parts.length > 1}
		<button type="button" class="check not-prose halo-own-size" aria-expanded={open} on:click={() => (open = !open)} data-halo-report-check={runId}>
			<img src={artUrl(waiting.length ? 'icon-blueprint' : 'icon-trophy')} alt="" />
			<b>验收</b>
			<small>{waiting.length ? waiting.map((part) => part.word).join(' · ') : '都看过了'}</small>
			<span>{open ? '收起' : '打开'}</span>
		</button>
	{/if}
	{#if open || parts.length === 1}
		{#if crateAt !== null}<ReportCrate {runId} {agent} at={crateAt} {owner} />{/if}
		{#if judged}<ReviewVerdictBar {runId} info={judged} {owner} />{/if}
		{#if listed && asked !== null}
			<TaskBingo {runId} {agent} {chatId} {owner} prompt={asked} {reportText} {messageElementId} open={parts.length > 1} />
		{/if}
	{/if}
{/if}

<style>
	.check {
		display: flex;
		align-items: center;
		gap: 7px;
		width: fit-content;
		max-width: 100%;
		min-height: 36px;
		margin: 8px 0 4px;
		padding: 4px 12px 4px 8px;
		border-radius: 999px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 12px;
		text-align: left;
	}
	:global(.dark) .check {
		background: var(--surface-raised);
	}
	.check img {
		flex: none;
		width: 20px;
		height: 20px;
		object-fit: contain;
	}
	.check b,
	.check span {
		flex: none;
		font-weight: 700;
	}
	.check small {
		min-width: 0;
		overflow: hidden;
		color: var(--color-gray-500);
		font-size: 11.5px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.check span {
		color: var(--color-primary-600, #2563eb);
	}
	:global(.dark) .check span {
		color: #93c5fd;
	}
</style>
