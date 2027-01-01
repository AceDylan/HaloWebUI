<script lang="ts">
	// A pilot saying something: the portrait, the name with the level real work has brought, and the
	// words in a balloon. What is said goes in the slot, what belongs beside the name in "side".
	import { onMount } from 'svelte';
	import { user } from '$lib/stores';
	import { artUrl } from './art';
	import { crew, fleetOf, pilotLevel } from './orbit';
	import { loadVoyages, recallVoyages, voyages } from './voyages';

	export let who: number;

	onMount(() => {
		if ($user?.role !== 'admin') return;
		recallVoyages($user.id);
		void loadVoyages(10 * 60_000);
	});
	$: tasks = fleetOf($voyages).tasks[who];
</script>

<div class="speaker" style:--c={crew[who].color} style:--tint={crew[who].tint} data-halo-speaker={who}>
	<span class="bust" aria-hidden="true"><img src={artUrl(`pilot-${who}`)} alt="" /></span>
	<div class="says">
		<div class="name">
			<b>{crew[who].name}</b>
			<span class="role">{crew[who].role}</span>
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
	@media (max-width: 599px) {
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
