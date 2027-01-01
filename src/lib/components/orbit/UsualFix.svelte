<script lang="ts">
	// What one keeps marking in finished videos, offered for the next brief; only put in when asked.
	import { createEventDispatcher, onMount } from 'svelte';
	import { REASONS } from '$lib/utils/video-hunt';
	import { change, closeSave, num, openSave, prefer, save } from './save';

	export let owner: string;
	export let idea: string;

	const OFTEN = 10;
	const dispatch = createEventDispatcher<{ add: string }>();
	const noKey = (key: string) => `why.no.${key}`;

	// "不用" holds until it was marked as often again
	$: reason = REASONS.map((r) => ({ ...r, times: num($save, `why.${r.key}`) }))
		.filter((r) => r.times - (Number($save.pref[noKey(r.key)]) || 0) >= OFTEN && !idea.includes(r.ask))
		.sort((a, b) => b.times - a.times)[0];

	onMount(() => {
		void openSave(owner);
		return () => closeSave(owner);
	});
</script>

{#if reason}
	<p class="usual" data-halo-usual-fix={reason.key}>
		<span>{reason.often}（{reason.times} 次），要写进要求吗？</span>
		<button type="button" class="yes" on:click={() => dispatch('add', reason.ask)}>写进去</button>
		<button type="button" on:click={() => change((s) => prefer(s, noKey(reason.key), reason.times))}>不用</button>
	</p>
{/if}

<style>
	.usual {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
		margin: 0 20px 8px;
		color: var(--color-gray-500);
		font-size: 12.5px;
		line-height: 1.5;
	}
	button {
		min-height: 36px;
		padding: 0 12px;
		border-radius: 11px;
		font-weight: 600;
	}
	.yes {
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		color: var(--color-gray-800);
	}
	:global(.dark) .yes {
		color: var(--color-gray-100);
	}
</style>
