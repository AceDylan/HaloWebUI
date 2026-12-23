<script lang="ts">
	import './deck.css';
	import '$lib/components/starcore/starcore.css';
	import StatusChip from '../StatusChip.svelte';
	import { workflowBadgeClass } from '../model';
	import { fitRow } from './fit';

	/**
	 * 任务舱头: the head of a team on every 协作台 page — the way back, the HUD code and the
	 * title, the workflow · preset chip and the status, the key read-outs (mono figures) and the
	 * main actions, then (slot now) the one line of what is happening, and under it the rows the
	 * page adds (the pipeline, the crew). Its edge lights while the team works, violet while it
	 * waits for you.
	 */
	export let title = '';
	/** The team's short id (#afe4d0). */
	export let code = '';
	export let status: string | null = null;
	export let statusLabel = '';
	export let workflow: string | null = null;
	export let workflowText = '';
	export let telegram = false;
	export let tone: 'run' | 'user' | 'fail' | null = null;
	export let backHref = '/teams';
	export let backLabel = '协作台';
	/** The page's h1 (a page) or a plain heading. */
	export let heading: 'h1' | 'h2' = 'h1';
</script>

<header
	class="dk-panel dk-mission"
	data-tone={tone || undefined}
	data-sc-kind="team"
	aria-label="任务舱头"
	data-mission-header
>
	<div class="dk-mission-top">
		{#if $$slots.lead}<span class="dk-mission-lead"><slot name="lead" /></span>{/if}
		<a href={backHref} class="dk-back" aria-label="回到{backLabel}"
			><svg class="size-4" viewBox="0 0 16 16" fill="none" aria-hidden="true"
				><path d="M10 3.5 5.5 8l4.5 4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg
			><span class="max-sm:hidden">{backLabel}</span></a
		>
		<div class="dk-mission-title">
			{#if code}<span class="flex shrink-0 items-center max-xl:hidden" aria-hidden="true"><span class="dk-code">TEAM {code}</span></span>{/if}
			<svelte:element this={heading} class="dk-mission-name tm-display" title={title}>{title || '…'}</svelte:element>
			{#if workflowText}
				<span
					class="shrink-0 rounded-full px-2 py-[2px] text-2xs font-medium leading-none max-sm:hidden {workflowBadgeClass(workflow)}"
					data-mission-workflow={workflow}>{workflowText}</span
				>
			{/if}
			{#if status}
				<span class="inline-flex shrink-0" data-mission-status><StatusChip {status} label={statusLabel || null} size="sm" /></span>
			{/if}
			{#if telegram}
				<span
					class="dk-chip max-sm:hidden"
					title="在 Telegram 用 /team 发起：成员提问、失败和完成会推送到 Telegram（你正在看这个页面时不推）"
					data-team-origin="telegram">Telegram</span
				>
			{/if}
		</div>
		{#if $$slots.actions}<div class="dk-mission-actions"><slot name="actions" /></div>{/if}
	</div>
	{#if $$slots.now || $$slots.readouts}
		<div class="dk-mission-now">
			{#if $$slots.now}<div class="dk-now-line"><slot name="now" /></div>{/if}
			{#if $$slots.readouts}<div class="dk-readouts dk-mission-readouts" use:fitRow data-mission-readouts><slot name="readouts" /></div>{/if}
		</div>
	{/if}
	<slot />
</header>

<style>
	.dk-back {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 0.15rem;
		border-radius: 8px;
		padding: 0.2rem 0.35rem 0.2rem 0.15rem;
		font-size: 12.5px;
		color: hsl(var(--tm-muted));
		transition: color 0.15s ease;
	}
	.dk-back:hover {
		color: hsl(var(--tm-ink));
	}
	.dk-mission-name {
		min-width: min(7rem, 40%);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 15.5px;
		font-weight: 650;
		line-height: 1.3;
		color: hsl(var(--tm-ink));
	}
	.dk-mission-lead {
		display: inline-flex;
		flex: none;
	}
	.dk-mission-now {
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 1rem;
		row-gap: 0.35rem;
		padding: 0 0.9rem 0.6rem;
	}
	.dk-now-line {
		display: flex;
		min-width: 0;
		flex: 1 1 18rem;
		align-items: center;
		gap: 0.45rem;
		font-size: 12.5px;
		color: hsl(var(--tm-ink) / 0.82);
	}
	.dk-mission-readouts {
		flex: 0 1 auto;
		min-width: 0;
		margin-left: auto;
	}
	.dk-now-line:not(:has(*)) {
		display: none;
	}
	/* a phone: the title on one line, then the read-outs with the actions (icons) beside them — the
	   head stays about 96px tall, whatever the page adds below it */
	@media (max-width: 639px) {
		.dk-mission {
			display: grid;
			grid-template-columns: auto auto minmax(0, 1fr) auto;
			align-items: center;
			column-gap: 0.3rem;
			row-gap: 0.15rem;
			padding: 0.3rem 0.5rem 0.4rem 0.4rem;
		}
		.dk-mission > :global(.dk-mission-top),
		.dk-mission > :global(.dk-mission-now) {
			display: contents;
		}
		.dk-mission-lead {
			grid-row: 1;
			grid-column: 1;
		}
		.dk-back {
			grid-row: 1;
			grid-column: 2;
			min-height: 36px;
			padding-inline: 0.25rem;
		}
		.dk-mission :global(.dk-mission-title) {
			grid-row: 1;
			grid-column: 3 / -1;
			gap: 0.4rem;
		}
		.dk-mission-name {
			font-size: 14.5px;
		}
		.dk-mission :global(.dk-mission-readouts) {
			grid-row: 2;
			grid-column: 1 / 4;
			margin-left: 0.3rem;
			flex-wrap: nowrap;
			overflow: hidden;
		}
		.dk-mission :global(.dk-mission-actions) {
			grid-row: 2;
			grid-column: 4;
			flex-wrap: nowrap;
			gap: 0.15rem;
		}
		.dk-now-line {
			grid-row: 3;
			grid-column: 1 / -1;
			padding: 0 0.3rem;
		}
		.dk-mission > :global(:not(.dk-mission-top, .dk-mission-now)) {
			grid-column: 1 / -1;
		}
		.dk-mission :global(.dk-mission-actions .tm-btn-ghost) {
			min-width: 40px;
			min-height: 40px;
			justify-content: center;
			padding-inline: 0.5rem;
			border-color: transparent;
			background: transparent;
		}
	}
	@media (hover: none) and (pointer: coarse) {
		.dk-mission :global(.dk-mission-actions .tm-btn-ghost) {
			min-height: 40px;
		}
	}
	/* a folding / small tablet screen: the actions keep their icons (names on hover / for readers),
	   so they fit beside the title instead of taking a row of their own */
	@media (min-width: 640px) and (max-width: 899px) {
		.dk-mission :global(.dk-mission-actions .tm-btn-ghost > span:not([class*='size-'])) {
			position: absolute;
			width: 1px;
			height: 1px;
			overflow: hidden;
			clip: rect(0 0 0 0);
			white-space: nowrap;
		}
		.dk-mission :global(.dk-mission-actions .tm-btn-ghost) {
			min-width: 40px;
			min-height: 36px;
			justify-content: center;
		}
		.dk-mission :global(.dk-mission-title) {
			flex-basis: 16rem;
		}
	}
</style>
