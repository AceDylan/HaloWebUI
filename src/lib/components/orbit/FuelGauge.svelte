<script lang="ts">
	// The three dots on the quota button: one per official account. With the games' touches on, each
	// is a small tank as full as the account, so that nobody has to open the panel for that.
	import { onMount } from 'svelte';
	import { hermesBackgroundRuns, user } from '$lib/stores';
	import { fuel, loadFuel, recallFuel } from './fuel';
	import { playOn } from './on';

	/** the look of the plain dots; the tanks have the same colours */
	export let dotClass = 'size-1.5';
	export let gapClass = 'gap-1';
	/** tanks: px */
	export let height = 12;

	// as the accounts stand in the panel: Claude, AGY, Codex
	const marks = [
		{ who: 0, dot: 'bg-amber-500 ring-amber-500/20', color: '#f59e0b' },
		{ who: 2, dot: 'bg-cyan-500 ring-cyan-500/20', color: '#06b6d4' },
		{ who: 1, dot: 'bg-emerald-500 ring-emerald-500/20', color: '#10b981' }
	];
	/** the first look waits for the page to be up: one of the accounts takes ten seconds to answer */
	const FIRST_LOOK_MS = 4000;
	const allowed = () => $playOn && $user?.role === 'admin' && !document.hidden;
	const ask = () => {
		if ($user && allowed()) void loadFuel($user.id);
	};
	// A task that is over has used some; otherwise the gauges are as old as the last look at the page.
	let running = 0;
	$: count($hermesBackgroundRuns.length);
	function count(now: number) {
		if (now < running) ask();
		running = now;
	}
	onMount(() => {
		if ($user && allowed()) recallFuel($user.id);
		const first = setTimeout(ask, FIRST_LOOK_MS);
		document.addEventListener('visibilitychange', ask);
		return () => {
			clearTimeout(first);
			document.removeEventListener('visibilitychange', ask);
		};
	});
</script>

<span class="flex shrink-0 items-center {gapClass}" aria-hidden="true" data-halo-fuel-gauge>
	{#each marks as mark (mark.who)}
		{@const tank = $playOn ? $fuel?.find((one) => one.who === mark.who) : undefined}
		{#if tank}
			<span class="tank" class:is-low={tank.level === 'low' || tank.level === 'empty'} style:height={`${height}px`} style:--c={mark.color}>
				<i style:height={`${Math.max(8, tank.left)}%`}></i>
			</span>
		{:else}
			<span class="{dotClass} {mark.dot} rounded-full"></span>
		{/if}
	{/each}
</span>

<style>
	.tank {
		position: relative;
		width: 5px;
		overflow: hidden;
		border-radius: 2px;
		background: color-mix(in srgb, var(--c) 24%, transparent);
	}
	.tank.is-low {
		--c: #ef4444 !important;
	}
	i {
		position: absolute;
		inset: auto 0 0;
		background: var(--c);
		transition: height 0.4s ease-out;
	}
	@media (prefers-reduced-motion: reduce) {
		i {
			transition: none;
		}
	}
</style>
