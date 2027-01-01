<script lang="ts">
	// A medal won, or a week to be awarded, told on whatever page one is.
	import { createEventDispatcher } from 'svelte';
	import { artUrl } from './art';
	import { launch } from './launch';
	import MedalView from './MedalView.svelte';
	import type { Place } from './ui';

	export let title: string;
	export let text: string;
	export let art: string;
	/** of a medal; without it, the plain picture */
	export let tier = -1;
	export let place: Place;

	const dispatch = createEventDispatcher();
</script>

<button
	type="button"
	class="toast"
	data-halo-feat-toast
	on:click={() => {
		void launch(place);
		dispatch('closeToast');
	}}
>
	{#if tier >= 0}<MedalView {art} {tier} size={56} />{:else}<img src={artUrl(art)} alt="" />{/if}
	<span><b>{title}</b><small>{text}</small></span>
</button>

<style>
	.toast {
		display: flex;
		width: var(--width, 356px);
		max-width: calc(100vw - 32px);
		align-items: center;
		gap: 12px;
		padding: 10px 16px 10px 11px;
		border: 1px solid var(--surface-border-strong);
		border-radius: 18px;
		background: var(--surface-overlay);
		box-shadow: var(--shadow-lg, 0 10px 30px rgba(20, 10, 50, 0.22));
		color: inherit;
		text-align: left;
	}
	:global(.dark) .toast {
		color: #f3f4f6;
	}
	.toast:focus-visible {
		outline: 2px solid var(--halo-ion, #55bdff);
		outline-offset: 2px;
	}
	img {
		width: 56px;
		height: 56px;
		object-fit: contain;
	}
	span {
		flex: 1;
		min-width: 0;
	}
	b {
		display: block;
		font-size: 14px;
		font-weight: 700;
		line-height: 1.4;
	}
	small {
		display: block;
		color: var(--color-gray-500);
		font-size: 12px;
		line-height: 1.5;
	}
	:global(.dark) small {
		color: var(--color-gray-400);
	}
</style>
