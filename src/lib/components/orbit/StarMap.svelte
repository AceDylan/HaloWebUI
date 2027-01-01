<script lang="ts">
	// The questions of a 深度研究 as planets: the ones it could not answer are in fog, and light up when a
	// 补查 clears them, which brings a few coins. Only how it looks: the buttons are under it.
	import { onMount } from 'svelte';
	import type { DeepDig, DeepQuestion } from '$lib/apis/answers';
	import { questionTitle } from '$lib/components/answer/model';
	import { artUrl } from './art';
	import { DIG_COINS, perkWorth, recent, takePerk } from './perk';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import { hash } from './rand';

	export let questions: DeepQuestion[];
	export let dig: DeepDig | null = null;
	export let digs: { q: string; at: number; cleared: boolean }[] = [];
	export let runId: string;
	export let owner: string;

	let ready = false;
	onMount(() => {
		if (!owner) return;
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	// neighbours in the sky never look the same
	$: first = hash(runId) % 12;
	$: clear = (q: DeepQuestion) => q.status === 'done' && !q.missing.length;
	$: owed = ready ? digs.find((one) => one.cleared && recent(one.at / 1000) && perkWorth($save, 'dig', `${runId}|${one.q}`, DIG_COINS)) : undefined;
	let got = 0;
	function take() {
		const one = owed;
		if (!one) return;
		change((s) => {
			got = takePerk(s, 'dig', `${runId}|${one.q}`, DIG_COINS);
		});
		if (!got) return;
		setMuted($save.pref.mute === true);
		play('coin');
		buzz(30);
	}
</script>

<div class="sky" data-halo-star-map>
	<ol>
		{#each questions as q, i (q.id)}
			<li class:fog={!clear(q)} class:busy={dig?.status === 'running' && dig.q === q.id} data-clear={clear(q)}>
				<img src={artUrl(`planet-${(first + i * 5) % 12}`)} alt="" />
				<span>{questionTitle(q)}</span>
				<i class="sr-only">{clear(q) ? '查清了' : '没查清'}</i>
			</li>
		{/each}
	</ol>
	{#if owed}
		<button type="button" on:click={take} data-halo-star-coins><img src={artUrl('icon-coin')} alt="" />点亮了一颗，收下 {DIG_COINS} 星币</button>
	{:else if got}
		<p aria-live="polite"><img src={artUrl('icon-coin')} alt="" />收到 {got} 星币</p>
	{/if}
</div>

<style>
	.sky {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 10px;
		padding: 14px 10px 12px;
		border-radius: 16px;
		background:
			radial-gradient(1.2px 1.2px at 12% 24%, #fff9, transparent),
			radial-gradient(1.2px 1.2px at 34% 76%, #fff6, transparent),
			radial-gradient(1.5px 1.5px at 58% 18%, #fff9, transparent),
			radial-gradient(1.2px 1.2px at 76% 62%, #fff7, transparent),
			radial-gradient(1.5px 1.5px at 92% 30%, #fff8, transparent), linear-gradient(160deg, #33205c, #1b1236);
		color: #fff;
	}
	ol {
		display: flex;
		width: 100%;
		justify-content: center;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		min-width: 0;
		max-width: 110px;
		flex: 1;
		flex-direction: column;
		align-items: center;
		gap: 5px;
	}
	li img {
		width: min(100%, 50px);
		aspect-ratio: 1;
		object-fit: contain;
		transition:
			filter 0.9s ease,
			opacity 0.9s ease,
			scale 0.9s cubic-bezier(0.3, 1.6, 0.5, 1);
	}
	li span {
		display: -webkit-box;
		max-width: 100%;
		overflow: hidden;
		font-size: 11px;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		line-height: 1.35;
		overflow-wrap: anywhere;
		text-align: center;
	}
	.fog img {
		filter: grayscale(1) brightness(0.62) blur(1.2px);
		opacity: 0.55;
		scale: 0.86;
	}
	.fog span {
		opacity: 0.72;
	}
	.busy img {
		filter: grayscale(0.5) brightness(0.85);
		opacity: 0.85;
	}
	button,
	p {
		display: inline-flex;
		min-height: 40px;
		align-items: center;
		gap: 5px;
		margin: 0;
		font-size: 13.5px;
		font-weight: 680;
		white-space: nowrap;
	}
	button {
		padding: 0 16px 0 11px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		touch-action: manipulation;
	}
	button img,
	p img {
		width: 20px;
		height: 20px;
	}
	@media (prefers-reduced-motion: reduce) {
		li img {
			transition: none;
		}
	}
</style>
