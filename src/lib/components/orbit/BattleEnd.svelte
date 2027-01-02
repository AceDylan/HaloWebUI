<script lang="ts">
	// How a fight ended that one was looking at: the chest drops in the scene, and then it lies in a
	// narrow strip until it is opened or the report is read, for the report is what one wants to see.
	import { createEventDispatcher, onMount } from 'svelte';
	import { backgroundRunnerLabel } from '$lib/utils/runner-stop';
	import { artUrl } from './art';
	import { runView, tally } from './battle';
	import Battle from './Battle.svelte';
	import { planetAt } from './flight-log';
	import { pilotArt } from './heroes';
	import { openCrate } from './open-crate';
	import { crateOfRun, crateOpened, lootOf, pilotOf } from './orbit';
	import { closeSave, openSave, save } from './save';
	import { play, setMuted } from './sfx';
	import { foeIn, styleFor } from './styles';
	import { calm } from './ui';
	import { loadVoyages, voyages } from './voyages';
	import { wornOf } from './wear';
	import type { TakeoutSettlement } from './takeout-data';

	export let runId: string;
	export let agent: string;
	export let steps = 0;
	export let seconds = 0;
	export let won = true;
	/** when its report came, seconds */
	export let at: number;
	export let owner: string;
	/** whether this report brings a crate */
	export let crated = false;
	/** start with the scene (it was shown big) */
	export let scene = true;
	export let onReport: () => void;

	const SCENE_MS = 3200;
	// the chat left above it while the scene is there: the report's suggestions may have taken the rest
	const CHAT_MIN = 110;
	const dispatch = createEventDispatcher<{ close: void }>();
	let big = false;
	let ready = false;
	let busy = false;
	let takeoutSettled: TakeoutSettlement | null = null;

	$: who = pilotOf(agent);
	$: last = runView(runId, steps, (level) => planetAt(runId, level));
	$: view = { ...last, title: '打完了', left: tally(steps, seconds) };
	$: crate = crateOfRun($voyages, { id: runId, agent, at });
	$: opened = crateOpened($save, crate.id);
	$: loot = lootOf(crate);

	onMount(() => {
		void openSave(owner).finally(() => {
			ready = true;
			setMuted($save.pref.mute === true);
			if (won) play('win');
		});
		if (crated) void loadVoyages(crate.parcel ? 60_000 : 10 * 60_000);
		const stop = scene && won && !calm() ? showScene() : undefined;
		return () => {
			stop?.();
			closeSave(owner);
		};
	});

	/** The scene for a moment, where the chat keeps its room; what opens beside it later ends it. */
	function showScene() {
		const chat = document.getElementById('messages-container');
		const end = () => {
			big = false;
			clearTimeout(timer);
			watch?.disconnect();
		};
		big = true;
		const timer = setTimeout(end, SCENE_MS);
		const watch = chat && 'ResizeObserver' in window ? new ResizeObserver(() => chat.clientHeight < CHAT_MIN && end()) : null;
		if (chat) watch?.observe(chat);
		return end;
	}

	async function open() {
		if (busy || opened) return;
		big = false;
		busy = true;
		const done = await openCrate({ id: runId, agent, at });
		if (done.opened && done.takeout) takeoutSettled = done.takeout;
		busy = false;
	}
</script>

{#if big}
	<Battle
		mini
		module="task"
		{view}
		mood="won"
		hero={{ pilot: pilotArt(who), craft: wornOf($save, 'ship', who)?.art ?? `craft-${Math.max(0, who)}`, pet: wornOf($save, 'pet')?.art }}
		say="打完了，报告在上面"
		label={`${backgroundRunnerLabel(agent)} 的任务打完了：${view.left}`}
	/>
{:else}
	<div class="end not-prose halo-own-size" class:is-lost={!won} role="status" data-halo-battle-end={won ? 'won' : 'lost'}>
		<img class="pic" src={artUrl(won ? (crated && opened ? 'icon-chest-open' : 'icon-chest') : foeIn(styleFor($save, 'task'), view.foe).art)} alt="" />
		<div class="what">
			<b>{backgroundRunnerLabel(agent)} {won ? '打完了' : '没打完'}</b>
			<small>
				{#if won && crated && opened}
					开出 {loot.coins} 星币{loot.shrimp ? `、蓝虾饵 ×${loot.shrimp}` : ''}{loot.shards ? `、星牌碎片 ×${loot.shards}` : ''}{loot.candy ? `、星糖 ×${loot.candy}` : ''}{#if takeoutSettled} · 便当带回「{takeoutSettled.specialty.name}」+{takeoutSettled.coins} 星币{/if}
				{:else}
					{tally(steps, seconds) || '原因写在报告里'}
				{/if}
			</small>
		</div>
		{#if won && crated && ready && !opened}
			<button type="button" class="go" disabled={busy} data-halo-battle-open on:click={open}>{busy ? '打开中…' : '开箱'}</button>
		{/if}
		<button type="button" class="read" data-halo-battle-report on:click={onReport}>看报告</button>
		<button type="button" class="shut" aria-label="收起" on:click={() => dispatch('close')}>×</button>
	</div>
{/if}

<style>
	.end {
		display: flex;
		width: 100%;
		min-width: 0;
		align-items: center;
		gap: 9px;
		padding: 7px 8px 7px 11px;
		border: 3px solid #2a1440;
		border-radius: 18px;
		background: linear-gradient(100deg, #2a1a5e, #4a2d86 55%, #1f5a80);
		box-shadow: 0 3px 0 #2a1440;
		color: #fff;
	}
	:global(.dark) .end {
		border-color: #6a4f96;
		box-shadow: 0 3px 0 #12082a;
	}
	.end.is-lost {
		background: linear-gradient(100deg, #3a1530, #5d1f38);
	}
	.pic {
		width: 42px;
		height: 42px;
		flex: none;
		margin: 0;
		object-fit: contain;
	}
	.what {
		min-width: 0;
		flex: 1;
		line-height: 1.35;
	}
	.what b,
	.what small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.what b {
		font-size: 13.5px;
		font-weight: 800;
	}
	.what small {
		color: #ddd0f5;
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
	}
	button {
		flex: none;
		min-height: 38px;
		border-radius: 12px;
		color: #2a1440;
		font-size: 12.5px;
		font-weight: 800;
		white-space: nowrap;
	}
	.go,
	.read {
		padding: 0 13px;
		background: #fff8e6;
		box-shadow:
			inset 0 0 0 2px #2a1440,
			0 2px 0 #2a1440;
	}
	.go {
		background: #ffc83d;
	}
	.go:disabled {
		opacity: 0.7;
	}
	.shut {
		width: 32px;
		color: #ddd0f5;
		font-size: 18px;
		font-weight: 600;
	}
	button:focus-visible {
		outline: 3px solid #7fd4ff;
		outline-offset: 1px;
	}
	@media (max-width: 420px) {
		.pic {
			width: 34px;
			height: 34px;
		}
		.what small {
			font-size: 11px;
			white-space: normal;
		}
		.go,
		.read {
			padding: 0 10px;
		}
	}
</style>
