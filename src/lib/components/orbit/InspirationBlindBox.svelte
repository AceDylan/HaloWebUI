<script lang="ts">
	// 灵感库 · 三选一灵感盲盒 (InspirationLibrary.svelte):
	// Locally deals 3 already-loaded inspiration pictures (zero extra network requests) so picking
	// a starting prompt feels like opening a surprise pack.
	import { onMount } from 'svelte';
	import type { InspirationItem } from '$lib/utils/image-inspiration';
	import { inspirationThumbUrl } from '$lib/apis/image-inspiration';
	import { artUrl } from './art';
	import { claimForgeReward, forgeRewarded, pickBlindBoxItems } from './prompt-forge';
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
	$: key = `insp-${new Date().toISOString().slice(0, 10)}-${seed}`;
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

{#if ready && items.length >= 3}
	<section class="ibb-box not-prose halo-own-size" aria-label="灵感盲盒三选一" data-halo-insp-box>
		<header class="ibb-head">
			<img class="ibb-icon" src={artUrl('icon-chest')} alt="" />
			<div class="ibb-meta">
				<b>🎲 灵感盲盒 · 三选一</b>
				<small>从当前图库随机抽 3 张，点最顺眼的直接把提示词带进工作台</small>
			</div>
			{#if paid}
				<em class="ibb-coin">+{paid} 星币</em>
			{/if}
			{#if open}
				<button type="button" class="ibb-btn" data-halo-insp-redraw on:click={() => (seed += 1)}>换一盒</button>
			{/if}
			<button
				type="button"
				class="ibb-btn is-main"
				aria-expanded={open}
				data-halo-insp-toggle
				on:click={() => (open = !open)}
			>
				{open ? '收起盲盒' : '拆一盒'}
			</button>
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
	.ibb-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-bottom: 10px;
		padding: 9px 11px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.88), rgba(245, 243, 255, 0.82));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .ibb-box {
		background: linear-gradient(135deg, rgba(76, 29, 149, 0.2), rgba(250, 204, 21, 0.08));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.11);
	}
	.ibb-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.ibb-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.ibb-meta {
		display: flex;
		flex-direction: column;
		gap: 1px;
		flex: 1;
		min-width: 150px;
	}
	.ibb-meta b {
		font-size: 12.5px;
		font-weight: 800;
	}
	.ibb-meta small {
		font-size: 11px;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .ibb-meta small {
		color: var(--color-gray-300, #d1d5db);
	}
	.ibb-btn {
		min-height: 28px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11.5px;
		font-weight: 700;
	}
	.ibb-btn.is-main {
		background: #ffc83d;
		color: #2a1440;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.ibb-coin {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.ibb-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
	}
	@media (max-width: 599px) {
		.ibb-grid {
			grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
		}
	}
	.ibb-card {
		display: flex;
		flex-direction: column;
		gap: 4px;
		padding: 5px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.78);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.1);
		text-align: left;
		overflow: hidden;
	}
	:global(.dark) .ibb-card {
		background: rgba(17, 24, 39, 0.5);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
	}
	.ibb-card img {
		width: 100%;
		aspect-ratio: 4 / 3;
		border-radius: 7px;
		object-fit: cover;
	}
	.ibb-card span {
		font-size: 11px;
		font-weight: 700;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
