<script lang="ts">
	// A run of 精答 / 讨论 / 生图 / 视频 / 协作 in its console as a small fight, in place of the rail.
	import type { RunKind, RunStep, RunTone, TelemetryItem } from '$lib/components/starcore/run-model';
	import Battle from './Battle.svelte';
	import { foldFight } from './fight-fold';
	import { castOf, modeBlows, modeSays, modeView } from './mode-fight';

	export let kind: RunKind;
	export let seed: string;
	export let steps: RunStep[];
	export let telemetry: TelemetryItem[] = [];
	export let tone: RunTone = 'moving';
	export let label = '';

	let stage: Battle;
	let last: RunStep[] | null = null;
	let lastSeed = '';
	$: watch(steps, seed);
	function watch(now: RunStep[], id: string) {
		if (last && lastSeed === id) void stage?.strike(modeBlows(kind, id, last, now));
		last = now;
		lastSeed = id;
	}
	$: view = modeView(kind, seed, steps);
</script>

<Battle
	bind:this={stage}
	mini
	{view}
	party={castOf(kind, steps)}
	say={modeSays(steps, telemetry)}
	mood={tone === 'waiting' || tone === 'attention' || tone === 'paused' ? 'pause' : 'fight'}
	label={`${label ? `${label}：` : ''}${view.title}`}
>
	<button slot="side" type="button" class="b-chip" aria-label="收成进度条" title="收成进度条" data-halo-battle-fold on:click={() => foldFight(true)}>收起</button>
</Battle>
