<script lang="ts">
	// 灵感库 · 三选一灵感盲盒 (InspirationLibrary.svelte):
	// Locally deals 3 already-loaded inspiration pictures (zero extra network requests) so picking
	// a starting prompt feels like opening a surprise pack.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import type { InspirationItem } from '$lib/utils/image-inspiration';
	import { inspirationThumbUrl } from '$lib/apis/image-inspiration';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		blindBoxCategoriesOf,
		claimForgeReward,
		forgeRewarded,
		rerollBlindBoxItems
	} from './prompt-forge';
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
	let cat = '';
	let locked = new Set<string>();
	let trio: InspirationItem[] = [];
	let dealt = 0;

	/** New cards only when they were asked for, or when one on the table has left the library's list. */
	function deal(from: readonly InspirationItem[], at: number) {
		if (at === dealt && trio.length === 3 && trio.every((one) => from.some((item) => item.id === one.id))) return;
		dealt = at;
		trio = rerollBlindBoxItems(from, at, locked, trio);
	}

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: categories = blindBoxCategoriesOf(items);
	$: pool = cat ? items.filter((item) => item.category === cat) : items;
	$: deal(pool.length >= 3 ? pool : items, seed);
	$: key = `insp-${dayKey()}-${seed}`;
	$: rewarded = forgeRewarded($save, key);

	function toggleLock(id: string) {
		const next = new Set(locked);
		if (next.has(id)) next.delete(id);
		else if (next.size < 2) next.add(id);
		locked = next;
		play('tap');
	}
	function chooseCategory(nextCat: string) {
		cat = nextCat;
		locked = new Set();
		seed += 1;
		play('tap');
	}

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
				<button type="button" class="plb-btn" data-halo-insp-redraw on:click={() => (seed += 1)}>
					{locked.size ? `重摇其余 ${3 - locked.size} 张` : '换一盒'}
				</button>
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
			<button
				type="button"
				class="plb-btn"
				data-halo-insp-open-alchemy
				title="进星港灵感炼金把元素混搭成提示词并存进提示词库"
				on:click={() => void launch('alchemy')}
			>
				灵感炼金 ›
			</button>
			<PlayOff id="prompt-forge" />
		</header>

		{#if open}
			{#if categories.length >= 2}
				<div class="ibb-cats" data-halo-insp-cats>
					<button type="button" class:is-on={!cat} on:click={() => chooseCategory('')}>全部</button>
					{#each categories.slice(0, 6) as c (c.name)}
						<button type="button" class:is-on={cat === c.name} data-halo-insp-cat={c.name} on:click={() => chooseCategory(c.name)}>
							{c.name} ({c.count})
						</button>
					{/each}
				</div>
			{/if}
			<div class="ibb-grid">
				{#each trio as item (item.id)}
					<div class="ibb-slot" class:is-locked={locked.has(item.id)}>
						<button
							type="button"
							class="ibb-card"
							data-halo-insp-pick={item.id}
							on:click={() => pickOne(item)}
						>
							<img src={inspirationThumbUrl(item)} alt={item.title} loading="lazy" />
							<span>{item.title}</span>
							{#if item.has_blanks || item.needs_reference}
								<small class="ibb-meta">{item.has_blanks ? '可填空' : ''}{item.has_blanks && item.needs_reference ? ' · ' : ''}{item.needs_reference ? '需参考图' : ''}</small>
							{/if}
						</button>
						<button
							type="button"
							class="ibb-lock"
							class:is-on={locked.has(item.id)}
							aria-pressed={locked.has(item.id)}
							data-halo-insp-lock={item.id}
							on:click={() => toggleLock(item.id)}
						>
							{locked.has(item.id) ? '已锁' : '锁住'}
						</button>
					</div>
				{/each}
			</div>
		{/if}
	</section>
{/if}

<style>
	.ibb-cats {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-bottom: 8px;
	}
	.ibb-cats button {
		min-height: 28px;
		padding: 0 9px;
		border-radius: 999px;
		background: rgba(120, 110, 150, 0.14);
		font-size: 11.5px;
		font-weight: 700;
	}
	.ibb-cats button.is-on {
		background: #ffc83d;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
	}
	.ibb-grid {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;
	}
	.ibb-slot {
		position: relative;
		min-width: 0;
		border-radius: 12px;
	}
	.ibb-slot.is-locked {
		box-shadow: 0 0 0 2px #ffc83d;
	}
	.ibb-card {
		display: flex;
		width: 100%;
		flex-direction: column;
		gap: 4px;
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
	.ibb-meta {
		font-size: 10.5px;
		opacity: 0.72;
	}
	.ibb-lock {
		position: absolute;
		top: 5px;
		right: 5px;
		min-height: 24px;
		padding: 0 7px;
		border-radius: 999px;
		background: rgba(26, 17, 64, 0.75);
		color: #fff;
		font-size: 10.5px;
		font-weight: 750;
		cursor: pointer;
	}
	.ibb-lock.is-on {
		background: #ffc83d;
		color: #2a1440;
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
