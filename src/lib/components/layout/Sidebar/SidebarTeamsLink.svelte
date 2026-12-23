<script lang="ts">
	import { page } from '$app/stores';
	import { config, models, modelsStatus, user } from '$lib/stores';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import TeamsBadge from '$lib/components/teams/TeamsBadge.svelte';
	import SidebarModeIcon from './SidebarModeIcon.svelte';
	import { isAt, knownModels, teamsDestination } from '$lib/utils/destinations';

	/**
	 * 协作 (协作台) next to 新对话: teams work for a while and wait for your approval, so their page
	 * keeps an entry, with the live count of teams at work. Asking for one is the composer's 方式.
	 * A pill beside 新对话 in the open sidebar, an icon in the rail; nothing when teams are off or
	 * this account has no Hermes model to run them.
	 */
	export let compact = false;
	export let buttonClass = '';
	export let onNavigate: () => void = () => {};

	$: teams = teamsDestination($config, $user, knownModels($models, $modelsStatus));
	$: active = !!teams && isAt(teams, $page?.url?.pathname ?? '');
</script>

{#if teams}
	{#if compact}
		<Tooltip content={teams.title}>
			<a
				class="{buttonClass} relative"
				href={teams.href}
				aria-label={teams.title}
				aria-current={active ? 'page' : undefined}
				draggable="false"
				on:click={onNavigate}
				data-sidebar-teams
			>
				<SidebarModeIcon mode="teams" />
				<TeamsBadge compact />
			</a>
		</Tooltip>
	{:else}
		<a
			class="halo-teams-inline inline-flex shrink-0 items-center justify-center gap-1 rounded-[0.625rem] border border-sky-500/20 bg-sky-500/[0.06] px-2.5 py-[7px] text-xs font-medium whitespace-nowrap text-sky-700 transition hover:border-sky-500/35 hover:bg-sky-500/[0.11] dark:border-sky-400/20 dark:bg-sky-400/[0.08] dark:text-sky-300 dark:hover:border-sky-400/35 dark:hover:bg-sky-400/[0.14] {buttonClass}"
			class:halo-teams-active={active}
			href={teams.href}
			title={teams.title}
			aria-label={teams.title}
			aria-current={active ? 'page' : undefined}
			draggable="false"
			on:click={onNavigate}
			data-sidebar-teams
			data-sidebar-teams-inline
		>
			<span class="shrink-0 text-sky-600 dark:text-sky-400">
				<SidebarModeIcon mode="teams" className="size-4" />
			</span>
			<span>{teams.label}</span>
			<TeamsBadge />
		</a>
	{/if}
{/if}

<style>
	.halo-teams-active {
		background: rgb(14 165 233 / 0.14);
		border-color: rgb(14 165 233 / 0.35);
	}
	:global(html:not(.dark)) .halo-teams-inline {
		border-radius: var(--sc-radius-control, 10px);
		border-color: var(--surface-border);
		background-color: var(--sc-surface, #ffffff);
		color: var(--sc-text, #18233a);
		box-shadow: 0 1px 2px oklch(0.2 0.03 268 / 0.03);
	}
	:global(html:not(.dark)) .halo-teams-inline > span:first-child {
		color: var(--sc-muted, #52627a);
	}
	:global(html:not(.dark)) .halo-teams-inline:hover {
		border-color: var(--surface-border-strong);
		background-color: var(--sc-bg, #f5f7fc);
		color: var(--sc-text, #18233a);
	}
	:global(html:not(.dark)) .halo-teams-inline.halo-teams-active,
	:global(html:not(.dark)) .halo-teams-inline[aria-current='page'] {
		border-color: color-mix(in oklab, var(--halo-action) 45%, var(--surface-border));
		background-color: color-mix(in oklab, var(--halo-action) 10%, var(--sc-surface, #ffffff));
		color: var(--halo-action);
		font-weight: 600;
	}
	:global(html:not(.dark)) .halo-teams-inline.halo-teams-active > span:first-child,
	:global(html:not(.dark)) .halo-teams-inline[aria-current='page'] > span:first-child {
		color: var(--halo-action);
	}
</style>
