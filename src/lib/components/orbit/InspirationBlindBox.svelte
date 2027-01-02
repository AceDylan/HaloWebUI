<script lang="ts">
	// 灵感库 · 三选一灵感盲盒 (InspirationLibrary.svelte):
	// Locally deals 3 already-loaded inspiration pictures (zero extra network requests) so picking
	// a starting prompt feels like opening a surprise pack.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import type { InspirationItem } from '$lib/utils/image-inspiration';
	import { inspirationThumbUrl } from '$lib/apis/image-inspiration';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { claimForgeReward, forgeRewarded, pickBlindBoxItems } from './prompt-forge';
	import { dayKey } from './rand';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let items: InspirationItem[] = [];
	export let owner = '';
	export let onUse: (item: InspirationItem) => void;

	let ready = false;
	let open = false;
	let seed = 1;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: trio = pickBlindBoxItems(items, seed, 3);
	$: key = `insp-${dayKey()}-${seed}`;
	$: rewarded = forgeRewarded($save, key);

	function pickOne(item: InspirationItem) {
		if (owner && ready && !rewarded) {
			let earned = 0;
			change((s) => {
				earned = claimForgeReward(s, key);
			});
			paid = earned;
			setMuted($save.pref.mute === true);
			play(earned ? 'coin' : 'snap');
			buzz(16);
		}
		onUse(item);
	}
</script>

{#if ready && items.length >= 3 && !$offPlays.has('prompt-forge')}
	<section class="plb not-prose halo-own-size" aria-label="灵感盲盒三选一" data-halo-insp-box>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-chest')} alt="" />
			<div class="plb-text">
				<b>灵感盲盒 · 三选一</b>
				<small>从当前图库随机抽 3 张，点最顺眼的直接把提示词带进工作台</small>
			</div>
			{#if paid}
				<em class="plb-coin">+{paid} 星币</em>
			{/if}
			{#if open}
				<button type="button" class="plb-btn" data-halo-insp-redraw on:click={() => (seed += 1)}>换一盒</button>
			{/if}
			<button
				type="button"
				class="plb-btn is-main"
				aria-expanded={open}
				data-halo-insp-toggle
				on:click={() => (open = !open)}
			>
				{open ? '收起盲盒' : '拆一盒'}
			</button>
			<PlayOff id="prompt-forge" />
		</header>

		{#if open}
			<div class="ibb-grid">
				{#each trio as item (item.id)}
					<button
						type="button"
						class="ibb-card"
						data-halo-insp-pick={item.id}
						on:click={() => pickOne(item)}
					>
						<img src={inspirationThumbUrl(item)} alt={item.title} loading="lazy" />
						<span>{item.title}</span>
					</button>
				{/each}
			</div>
		{/if}
	</section>
{/if}

<style>
	.ibb-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
	}
	.ibb-card {
		display: flex;
		flex-direction: column;
		gap: 5px;
		min-width: 0;
		overflow: hidden;
		padding: 0 0 6px;
		border: 0;
		border-radius: 12px;
		background: rgba(120, 110, 150, 0.1);
		color: inherit;
		font-size: 12px;
		text-align: center;
		cursor: pointer;
	}
	.ibb-card img {
		width: 100%;
		aspect-ratio: 1;
		margin: 0;
		object-fit: cover;
	}
	.ibb-card span {
		overflow: hidden;
		padding: 0 6px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.ibb-card:hover {
		box-shadow: inset 0 0 0 1.5px #e0a100;
	}
</style>
