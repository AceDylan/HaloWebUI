<script lang="ts">
	// A pilot saying something: the portrait, the name with the level real work has brought, and the
	// words in a balloon. What is said goes in the slot, what belongs beside the name in "side".
	import { onMount } from 'svelte';
	import { user } from '$lib/stores';
	import { artUrl } from './art';
	import { crew, fleetOf, pilotLevel } from './orbit';
	import { closeSave, openSave, save } from './save';
	import { foeIn, styleFor } from './styles';
	import { loadVoyages, recallVoyages, voyages } from './voyages';

	export let who: number;
	/** the foe of the fight it stopped (static/port/<name>): it is asked in front of it */
	export let foe: string | null = null;

	onMount(() => {
		const owner = $user?.id;
		if (!owner) return;
		if ($user?.role === 'admin') {
			recallVoyages(owner);
			void loadVoyages(10 * 60_000);
		}
		void openSave(owner);
		return () => closeSave(owner);
	});
	$: world = styleFor($save, 'task');
	$: tasks = fleetOf($voyages).tasks[who];
</script>

<div class="speaker" style:--c={crew[who].color} style:--tint={crew[who].tint} class:is-fight={foe} data-halo-speaker={who}>
	{#if foe}
		<span class="arena" class:is-ground={world.id !== 'space'} aria-hidden="true">{#each [0, 1, 2] as i (i)}<img src={artUrl(world.id === 'space' ? 'space-3' : `bg-${world.id}`)} alt="" />{/each}<img class="foe" src={artUrl(foeIn(world, { art: foe, name: '', boss: foe.startsWith('boss') }).art)} alt="" /></span>
	{/if}
	<span class="bust" aria-hidden="true"><img src={artUrl(`pilot-${who}`)} alt="" /></span>
	<div class="says">
		<div class="name">
			<b>{crew[who].name}</b>
			<span class="role">{crew[who].role}</span>
			{#if foe}<span class="halt">战斗暂停</span>{/if}
			{#if tasks}<span class="level" title={`做完 ${tasks} 件任务`}>Lv.{pilotLevel(tasks)}</span>{/if}
			<span class="side"><slot name="side" /></span>
		</div>
		<div class="balloon"><slot /></div>
	</div>
</div>

<style>
	.speaker {
		display: flex;
		width: 100%;
		min-width: 0;
		align-items: flex-end;
		gap: 12px;
	}
	.bust {
		position: relative;
		flex: none;
		width: 78px;
		height: 84px;
		overflow: hidden;
		border-radius: 16px;
		background: linear-gradient(160deg, var(--tint), color-mix(in srgb, var(--c) 42%, var(--tint)));
	}
	.bust img {
		position: absolute;
		top: 5px;
		left: 50%;
		width: 94px;
		max-width: none;
		transform: translateX(-50%);
	}
	.says {
		flex: 1;
		min-width: 0;
	}
	.name {
		display: flex;
		align-items: center;
		gap: 6px;
		min-height: 30px;
		padding: 0 2px 3px;
		font-size: 13.5px;
		line-height: 1.3;
	}
	.name b {
		font-weight: 700;
	}
	.role {
		color: var(--color-gray-500);
		font-size: 11.5px;
	}
	.level {
		padding: 1px 7px;
		border-radius: 99px;
		background: color-mix(in srgb, var(--c) 16%, transparent);
		color: color-mix(in srgb, var(--c) 72%, #1a1024);
		font-size: 11px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	:global(.dark) .level {
		color: color-mix(in srgb, var(--c) 52%, #fff);
	}
	.side {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.balloon {
		position: relative;
		min-height: 46px;
		padding: 9px 13px;
		border: 1px solid var(--surface-border-strong);
		border-radius: 15px;
		background: var(--surface-base);
		font-size: 14px;
		font-weight: 550;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	:global(.dark) .balloon {
		background: var(--surface-raised);
	}
	.balloon::before {
		position: absolute;
		top: 17px;
		left: -6px;
		width: 10px;
		height: 10px;
		border: solid var(--surface-border-strong);
		border-width: 0 0 1px 1px;
		background: inherit;
		transform: rotate(45deg);
		content: '';
	}
	/* asked in the middle of the fight: dark whatever the page is, the words on cream, in full */
	.is-fight {
		position: relative;
		isolation: isolate;
		align-items: flex-start;
		padding: 10px 12px 12px;
		overflow: hidden;
		border: 3px solid #2a1440;
		border-radius: 20px;
		background: #1d1146;
		color: #fff;
	}
	:global(.dark) .is-fight {
		border-color: #6a4f96;
	}
	.arena {
		position: absolute;
		z-index: -1;
		inset: 0;
		display: flex;
		opacity: 0.8;
	}
	.arena img {
		width: 420px;
		height: 420px;
		max-width: none;
		flex: none;
	}
	.arena.is-ground img:not(.foe) {
		width: auto;
		height: max(100%, 190px);
	}
	.arena img:nth-child(2):not(.foe) {
		transform: scaleX(-1);
	}
	.arena .foe {
		position: absolute;
		top: 26px;
		right: -14px;
		width: 124px;
		height: 124px;
		filter: brightness(0.7);
		object-fit: contain;
	}
	.is-fight .bust {
		overflow: visible;
		background: none;
	}
	.is-fight .bust img {
		top: 0;
		width: 104px;
	}
	.is-fight .name {
		flex-wrap: wrap;
		text-shadow: 0 1px 3px #1d1146;
	}
	.is-fight .role {
		color: #ddd0f5;
	}
	.is-fight .level {
		background: #ffc83d;
		color: #2a1440;
		text-shadow: none;
	}
	.halt {
		padding: 1px 8px;
		border-radius: 99px;
		background: #d9c9ff;
		color: #2a1440;
		font-size: 11px;
		font-weight: 800;
		text-shadow: none;
	}
	.is-fight .side {
		text-shadow: none;
	}
	.is-fight .side :global(.workspace-chip) {
		border-color: transparent;
		background: rgba(255, 248, 230, 0.94);
		color: #2a1440;
	}
	.is-fight .side :global(span) {
		color: #fff;
	}
	.is-fight .side :global(.risk-stamp) {
		background: #fff8e6;
		color: #2a1440;
	}
	.is-fight .balloon {
		width: fit-content;
		max-width: calc(100% - 92px);
		border: 2.5px solid #2a1440;
		background: #fff8e6;
		box-shadow: 0 2.5px 0 #2a1440;
		color: #2a1440;
	}
	.is-fight .balloon :global(*) {
		color: inherit;
	}
	.is-fight .balloon::before {
		left: -8px;
		width: 12px;
		height: 12px;
		border-color: #2a1440;
		border-width: 0 0 2.5px 2.5px;
	}
	@media (max-width: 599px) {
		.is-fight .balloon {
			max-width: 100%;
		}
		.arena .foe {
			top: 4px;
			width: 92px;
			height: 92px;
		}
		.is-fight .bust img {
			width: 84px;
		}
		.speaker {
			gap: 10px;
		}
		.bust {
			width: 60px;
			height: 70px;
		}
		.bust img {
			width: 76px;
		}
	}
</style>
