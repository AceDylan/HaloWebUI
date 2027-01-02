<script lang="ts">
	// Anything of HaloWebUI at work, as one low scene: whoever does it, a foe, and a blow for each
	// piece of news. `news` is a line that changes when something really happened; who knows more
	// calls `hit` instead.
	import Battle from './Battle.svelte';
	import { fightFolded } from './fight-fold';
	import { launch } from './launch';
	import { playersOf, type Player } from './mode-fight';
	import { playOn } from './on';
	import { portPlaceForModule } from './port-ops';
	import { colorOf, type Hit, rallyBlows, rallyView, told } from './reply-fight';
	import { save } from './save';
	import type { Module } from './styles';
	import { wornOf } from './wear';

	export let module: Module;
	/** the run: the same one meets the same foes */
	export let seed: string;
	/** what it is, in words */
	export let label: string;
	/** who does it */
	export let who: Player;
	export let say = '';
	export let left = '';
	export let news = '';
	export let mood: 'fight' | 'pause' | 'won' | 'lost' = 'fight';
	export let folded = fightFolded;
	export let onFold: () => void = () => folded.set(true);

	let stage: Battle;
	let colors: string[] = [];
	let heard: string | null = null;
	$: listen(news);
	function listen(now: string) {
		if (heard !== null && now && now !== heard) hit([{ tag: now.length > 14 ? `${now.slice(0, 13)}…` : now, kind: 'other' }]);
		heard = now;
	}
	/** `quiet`: what happened before one looked */
	export function hit(hits: Hit[], quiet = false) {
		const [landed, shown] = quiet ? [hits, []] : told(hits);
		const from = [...colors, ...landed.map(colorOf)];
		colors = [...from, ...shown.map(colorOf)];
		if (shown.length) void stage?.strike(rallyBlows(seed, from, shown, left));
	}
	$: view = rallyView(seed, colors, left);
	$: [fighter] = playersOf([who]);
	$: portLink = portPlaceForModule(module);
</script>

{#if $playOn && !$folded}
	<Battle
		bind:this={stage}
		slim
		{module}
		{view}
		hero={{ pilot: fighter.art, pet: wornOf($save, 'pet')?.art }}
		{say}
		{mood}
		label={`${label}：${view.title}`}
	>
		<svelte:fragment slot="side">
			{#if mood === 'fight' || mood === 'pause'}
				<button
					type="button"
					class="b-chip"
					title={`边等边去${portLink.label.replace(' ›', '')}玩一会儿，好了会提醒你`}
					data-halo-workscene-port={portLink.place}
					on:click={() => void launch(portLink.place)}
				>
					{portLink.label}
				</button>
			{/if}
			<button type="button" class="b-chip" aria-label="收起战斗画面" title="收起战斗画面" data-halo-battle-fold on:click={onFold}>收起</button>
		</svelte:fragment>
	</Battle>
{/if}
