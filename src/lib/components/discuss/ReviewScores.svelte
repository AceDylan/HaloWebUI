<script lang="ts">
	// 独立评审: the scores the reviewers gave, by whose answer it was. Each saw the others under
	// letters of its own, so without this nobody could put them together.
	import type { DiscussAsk } from '$lib/apis/discussions';
	import { scoreRows, shownScore } from './review-table';

	export let ask: DiscussAsk;

	$: rows = scoreRows(ask);
</script>

{#if rows.length}
	<section class="scores" aria-label="评审打的分" data-discuss-scores>
		<h4>评审打的分<small>满分 10，互评时看不到是谁写的</small></h4>
		<ol>
			{#each rows as row (row.seat.id)}
				<li>
					<b>{row.seat.label}</b>
					<span class="bar" aria-hidden="true"><i style:width={`${row.average * 10}%`}></i></span>
					<strong>{shownScore(row.average)}</strong>
					<small>{row.by.map((one) => `${one.label} 给 ${shownScore(one.score)}`).join(' · ')}</small>
				</li>
			{/each}
		</ol>
	</section>
{/if}

<style>
	.scores {
		padding: 12px 16px 14px;
		border-radius: 16px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	:global(.dark) .scores {
		background: var(--surface-raised);
	}
	h4 {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 8px;
		margin: 0 0 8px;
		font-size: 13.5px;
		font-weight: 650;
	}
	small {
		color: var(--color-gray-500);
		font-size: 12px;
		font-weight: 400;
		line-height: 1.5;
	}
	ol {
		display: grid;
		gap: 10px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 1px 10px;
	}
	b {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
		font-size: 13px;
		font-weight: 600;
		line-height: 1.4;
	}
	.bar {
		flex: 0 1 9rem;
		min-width: 56px;
		height: 6px;
		overflow: hidden;
		border-radius: 999px;
		background: hsl(var(--tm-line));
	}
	.bar i {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: hsl(var(--tm-accent));
	}
	strong {
		flex: 0 0 2.2rem;
		font-size: 15px;
		font-variant-numeric: tabular-nums;
		text-align: right;
	}
	li small {
		flex: 0 0 100%;
		overflow-wrap: anywhere;
		font-variant-numeric: tabular-nums;
	}
</style>
