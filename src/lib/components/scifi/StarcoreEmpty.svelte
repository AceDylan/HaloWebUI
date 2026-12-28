<script lang="ts">
	/**
	 * "Nothing here yet" on a workspace list page. Without the sci-fi layer it is the plain
	 * empty state as before (workspace-empty-state: the unlit halo and the line). Under it, a
	 * small star core takes the halo's place and the page's own create action sits under the
	 * line, so an empty page leads somewhere. Nothing in it moves.
	 *
	 * The action is the page's existing create path: `href` for a link, otherwise the `action`
	 * event. A page with its own buttons passes them in the default slot instead (shown with
	 * or without the layer, as before).
	 */
	import { createEventDispatcher, getContext } from 'svelte';
	import type { Writable } from 'svelte/store';
	import HaloButton from '$lib/components/common/HaloButton.svelte';
	import Plus from '$lib/components/icons/Plus.svelte';

	const dispatch = createEventDispatcher<{ action: void }>();
	const i18n = getContext<Writable<{ t: (key: string) => string }> | undefined>('i18n');

	export let message: string;
	/** A heading above the line (Skills). */
	export let title = '';
	/** Offer the page's create action (not for a search with no results). */
	export let showAction = false;
	/** Its label; "Create" by default. */
	export let actionLabel = '';
	export let href = '';
	export let role: string | undefined = undefined;

	$: label = actionLabel || ($i18n?.t('Create') ?? 'Create');
</script>

<div class="workspace-empty-state sf-empty" data-halo-empty {role}>
	<svg class="sf-empty__emblem" viewBox="-40 -40 80 80" aria-hidden="true" focusable="false">
		<circle class="sf-empty__orbit" r="34" />
		<circle class="sf-empty__ring" r="23" />
		<path class="sf-empty__arc" d="M-23 0A23 23 0 0 1 0-23" />
		<path class="sf-empty__ticks" d="M0-27V-31M0 27V31M-27 0H-31M27 0H31" />
		<circle class="sf-empty__glow" r="12" />
		<circle class="sf-empty__core" r="6.5" />
	</svg>
	{#if title}
		<div class="text-sm font-medium text-gray-900 dark:text-gray-100">{title}</div>
		<div class="mt-1 text-sm text-gray-500 dark:text-gray-400">{message}</div>
	{:else}
		<p class="text-sm text-gray-500 dark:text-gray-400">{message}</p>
	{/if}
	{#if $$slots.default}
		<div class="mt-4 flex flex-wrap items-center justify-center gap-2"><slot /></div>
	{:else if showAction}
		<div class="sf-empty__action">
			{#if href}
				<a
					{href}
					class="halo-button halo-button--primary halo-button--sm"
					data-halo-button="primary"
				>
					<Plus className="size-4" />
					<span>{label}</span>
				</a>
			{:else}
				<HaloButton size="sm" on:click={() => dispatch('action')}>
					<Plus className="size-4" />
					<span>{label}</span>
				</HaloButton>
			{/if}
		</div>
	{/if}
</div>

<style>
	.sf-empty__emblem,
	.sf-empty__action {
		display: none;
	}
	:global(html.halo-scifi) .sf-empty::before {
		display: none;
	}
	:global(html.halo-scifi) .sf-empty__emblem {
		display: block;
		width: 4.5rem;
		height: 4.5rem;
		margin: 0 auto 1rem;
		overflow: visible;
		fill: none;
	}
	:global(html.halo-scifi) .sf-empty__action {
		display: flex;
		justify-content: center;
		margin-top: 1.1rem;
	}
	.sf-empty__orbit {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.28);
		stroke-dasharray: 2 4;
	}
	.sf-empty__ring {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.45);
	}
	.sf-empty__arc {
		stroke: rgb(var(--scifi-violet-rgb));
		stroke-width: 2;
		stroke-linecap: round;
	}
	.sf-empty__ticks {
		stroke: rgb(var(--halo-cyan-deep-rgb) / 0.6);
		stroke-width: 1.25;
	}
	.sf-empty__glow {
		fill: rgb(var(--halo-cyan-deep-rgb) / 0.1);
	}
	.sf-empty__core {
		fill: rgb(var(--halo-cyan-deep-rgb));
	}
	:global(.dark) .sf-empty__orbit {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.25);
	}
	:global(.dark) .sf-empty__ring {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.42);
	}
	:global(.dark) .sf-empty__arc {
		stroke: #a78bfa;
	}
	:global(.dark) .sf-empty__ticks {
		stroke: rgb(var(--halo-cyan-neon-rgb) / 0.65);
	}
	:global(.dark) .sf-empty__glow {
		fill: rgb(var(--halo-cyan-neon-rgb) / 0.12);
	}
	:global(.dark) .sf-empty__core {
		fill: rgb(var(--halo-cyan-200-rgb));
	}
</style>
