<script lang="ts">
	// The mark before a row of 运行中: a dot, or with the games' touches on a small ship: that of the
	// pilot at work, as dressed in 装扮间, or one for each mode. Colours as in the chat list.
	import { onMount } from 'svelte';
	import { user } from '$lib/stores';
	import { artUrl } from '$lib/components/orbit/art';
	import { playOn } from '$lib/components/orbit/on';
	import { pilotOf } from '$lib/components/orbit/pilots';
	import { closeSave, openSave, save } from '$lib/components/orbit/save';
	import { wornOf } from '$lib/components/orbit/wear';

	export let state: 'running' | 'waiting' | 'done' = 'running';
	/** who works, for a background task */
	export let agent = '';
	/** the mode, for everything else */
	export let kind = 'chat';
	/** no news for too long */
	export let quiet = false;
	export let size = 26;
	/** in the rail the count is the badge */
	export let badge = true;

	const SHIPS: Record<string, number> = { chat: 5, image: 7, video: 8, answer: 3, discuss: 10, team: 11, auto: 4 };
	const COLORS = {
		running: ['bg-blue-400', 'bg-blue-500'],
		waiting: ['bg-amber-400', 'bg-amber-500'],
		done: ['', 'bg-emerald-500']
	};
	// which ship the pilot wears is in the save
	onMount(() => {
		const owner = $user?.id;
		if (!owner || !$playOn || pilotOf(agent) < 0) return;
		void openSave(owner);
		return () => closeSave(owner);
	});
	$: who = pilotOf(agent);
	$: art = who >= 0 ? wornOf($save, 'ship', who)?.art : `craft-${SHIPS[kind] ?? SHIPS.chat}`;
</script>

{#if $playOn}
	<span
		class="ship is-{state}"
		class:is-quiet={quiet}
		style:width={`${size}px`}
		style:height={`${size}px`}
		aria-hidden="true"
		data-halo-run-ship={art}
	>
		<img src={artUrl(art ?? 'craft-0')} alt="" />
		{#if quiet}
			<img class="anchor" src={artUrl('icon-anchor')} alt="" />
		{:else if badge && state !== 'running'}
			<i class={COLORS[state][1]}></i>
		{/if}
	</span>
{:else}
	<span class="relative flex h-2 w-2 shrink-0 {agent ? 'mt-[0.4375rem]' : ''}">
		{#if state !== 'done'}
			<span class="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 {COLORS[state][0]}"></span>
		{/if}
		<span class="relative inline-flex h-2 w-2 rounded-full {COLORS[state][1]}"></span>
	</span>
{/if}

<style>
	.ship {
		position: relative;
		display: block;
		flex: none;
	}
	img {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.is-running:not(.is-quiet) > img {
		animation: run-bob 2.8s ease-in-out infinite;
	}
	.is-quiet > img:first-child {
		opacity: 0.6;
	}
	.anchor {
		position: absolute;
		right: -4px;
		bottom: -3px;
		width: 58%;
		height: 58%;
	}
	i {
		position: absolute;
		top: -1px;
		right: -2px;
		width: 9px;
		height: 9px;
		border: 1.5px solid var(--sidebar-bg, var(--surface-base));
		border-radius: 50%;
	}
	@keyframes run-bob {
		50% {
			transform: translateY(-2px) rotate(-3deg);
		}
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.is-running:not(.is-quiet) > img {
			animation: none;
		}
	}
</style>
