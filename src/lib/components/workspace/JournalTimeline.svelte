<script lang="ts">
	/** One day of the 日志: its entries on a time rail. A long one (a saved answer) starts folded. */
	import ChevronRight from 'lucide-svelte/icons/chevron-right';
	import { journalEntries } from '$lib/utils/journal';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';

	export let id: string;
	export let content: string;

	const LONG = 600;
	$: entries = journalEntries(content);
</script>

<ol class="jt">
	{#each entries as entry, i (i)}
		<li>
			<span class="jt-time">{entry.time}</span>
			{#if entry.title}
				<details open={entry.text.length <= LONG}>
					<summary>
						<span class="min-w-0 flex-1">{entry.title}</span>
						<ChevronRight class="jt-chevron size-3.5" strokeWidth={2} aria-hidden="true" />
					</summary>
					<ReportMarkdown id={`${id}-${i}`} content={entry.text} />
				</details>
			{:else}
				<ReportMarkdown id={`${id}-${i}`} content={entry.text} />
			{/if}
		</li>
	{/each}
</ol>

<style>
	.jt {
		--jt-accent: var(--halo-ion);
		display: flex;
		flex-direction: column;
	}
	:global(html.halo-scifi) .jt {
		--jt-accent: var(--scifi-cyan);
	}
	.jt > li {
		position: relative;
		display: grid;
		grid-template-columns: 2.5rem minmax(0, 1fr);
		column-gap: 1.5rem;
		padding-bottom: 1rem;
	}
	.jt > li:last-child {
		padding-bottom: 0;
	}
	/* the rail, and a node on it at each entry */
	.jt > li::before {
		content: '';
		position: absolute;
		top: 0.875rem;
		bottom: -0.5rem;
		left: 3.25rem;
		width: 1px;
		margin-left: -0.5px;
		background: color-mix(in oklab, var(--jt-accent) 28%, var(--surface-border));
	}
	.jt > li:last-child::before {
		bottom: 0.25rem;
	}
	.jt > li::after {
		content: '';
		position: absolute;
		top: 0.4375rem;
		left: 3.25rem;
		width: 0.4375rem;
		height: 0.4375rem;
		margin-left: -0.21875rem;
		border-radius: 9999px;
		background: var(--jt-accent);
		box-shadow: 0 0 0 3px color-mix(in oklab, var(--jt-accent) 16%, transparent);
	}
	.jt-time {
		font-size: 0.75rem;
		line-height: 1.375rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		text-align: right;
		white-space: nowrap;
		color: var(--color-gray-500);
	}
	:global(.dark) .jt-time {
		color: var(--color-gray-400);
	}
	summary {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-size: 0.875rem;
		line-height: 1.375rem;
		font-weight: 600;
		color: var(--color-gray-900);
		overflow-wrap: anywhere;
		list-style: none;
		cursor: pointer;
	}
	:global(.dark) summary {
		color: var(--color-gray-100);
	}
	summary::-webkit-details-marker {
		display: none;
	}
	summary:hover,
	summary:focus-visible {
		color: var(--jt-accent);
	}
	summary :global(.jt-chevron) {
		flex: none;
		margin-top: 0.25rem;
		opacity: 0.55;
		transition: transform 0.15s;
	}
	details[open] > summary :global(.jt-chevron) {
		transform: rotate(90deg);
	}
	@media (pointer: coarse) {
		summary {
			padding: 0.375rem 0;
			margin: -0.375rem 0;
		}
	}
</style>
