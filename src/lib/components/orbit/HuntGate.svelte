<script lang="ts">
	// In place of 自动审片's list while nobody has looked at the video yet: watch it first, or read
	// the list. Once for each version; `open` says the list may be shown.
	import { createEventDispatcher, onMount } from 'svelte';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import { mark, marked } from './perk';
	import { change, closeSave, openSave, save } from './save';

	export let owner: string;
	/** the round of the task (utils/video-hunt.ts huntId) */
	export let round: string;
	export let count: number;

	const dispatch = createEventDispatcher<{ open: void; hunt: void }>();
	$: if ($offPlays.has('hunt') || marked($save, 'hunt', round) || marked($save, 'huntskip', round)) dispatch('open');

	onMount(() => {
		void openSave(owner);
		return () => closeSave(owner);
	});
	function skip() {
		change((s) => mark(s, 'huntskip', round));
		dispatch('open');
	}
</script>

<div class="gate" data-halo-hunt-gate>
	<img src={artUrl('icon-paper')} alt="" />
	<p><b>自动审片找出 {count} 处</b><span>先自己看一遍？</span></p>
	<div class="go">
		<button type="button" class="hunt" on:click={() => dispatch('hunt')}>找茬</button>
		<button type="button" class="skip" on:click={skip}>直接看</button>
	</div>
</div>

<style>
	.gate {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 10px;
		padding: 6px 8px;
		border-radius: 14px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	img {
		flex: none;
		width: 34px;
		height: 34px;
		object-fit: contain;
	}
	p {
		flex: 1 1 9rem;
		min-width: 0;
		margin: 0;
		font-size: 12.5px;
		line-height: 1.4;
	}
	b,
	span {
		display: block;
	}
	b {
		font-weight: 650;
	}
	span {
		color: var(--color-gray-500);
	}
	.go {
		display: flex;
		flex: none;
		gap: 8px;
	}
	button {
		min-height: 40px;
		padding: 0 16px;
		border-radius: 12px;
		font-size: 13px;
		font-weight: 650;
		white-space: nowrap;
	}
	.hunt {
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
	}
	.skip {
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
</style>
