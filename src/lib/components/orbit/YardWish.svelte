<script lang="ts">
	// 心愿 of the partners: three at a time.
	import { artUrl } from './art';
	import type { Item } from './base-data';
	import { type Wish, wishesOf, wishPay } from './city-data';
	import { faceArt, heroAt } from './heroes';
	import { num, save } from './save';
	import { wishDone, wishFar, wishSay, wishTitle } from './wishes';

	export let items: Item[];
	export let onGive: (at: number) => void;
	export let onSwap: (at: number) => void;
	/** off to do it: sends the one who wishes, opens the shelf or the board */
	export let onDo: (wish: Wish) => void;

	const doings: Record<Wish['kind'], string> = { use: '带 ta 去', near: '去摆', count: '去摆', piece: '去开荒' };
	$: list = wishesOf($save);
	$: doneTotal = num($save, 'wish.done');
	$: cycleDone = doneTotal % 5;
	$: left = 5 - cycleDone;
	$: readyIndices = list.map((w, i) => (wishDone($save, items, w) ? i : -1)).filter((i) => i >= 0);

	function giveAll() {
		for (const idx of readyIndices) onGive(idx);
	}
</script>

<div class="sum-bar" data-halo-wish-progress>
	<div class="sum-left">
		<p class="sum">再完成 {left} 个，会多收到一样装饰{#if doneTotal > 0}（累计 {doneTotal} 个）{/if}。</p>
		<div class="dots" aria-hidden="true">
			{#each [0, 1, 2, 3, 4] as slot (slot)}
				<i class:is-lit={slot < cycleDone}></i>
			{/each}
		</div>
	</div>
	{#if readyIndices.length >= 2}
		<button type="button" class="g-btn is-small is-gold" data-halo-wish-all on:click={giveAll}>全领（{readyIndices.length}）</button>
	{/if}
</div>
<ul>
	{#each list as w, i (`${w.kind}.${w.a}.${w.b}.${w.who}`)}
		{@const ok = wishDone($save, items, w)}
		<li class:is-ok={ok}>
			<img src={artUrl(faceArt(w.who))} alt="" />
			<div>
				<b>{w.kind === 'use' ? `${heroAt(w.who).name}${wishTitle(w)}` : wishTitle(w)}</b>
				<small>{heroAt(w.who).name}：{wishSay(w)}{w.need > 1 ? `（${wishFar($save, items, w)} / ${w.need}）` : ''}</small>
			</div>
			<span class="do">
				{#if ok}
					<button type="button" class="g-btn is-small is-gold" on:click={() => onGive(i)}><img src={artUrl('icon-coin')} alt="星币" />{wishPay(w)}</button>
				{:else}
					<button type="button" class="g-btn is-small is-sky" on:click={() => onDo(w)}>{doings[w.kind]}</button>
					<button type="button" class="swap" on:click={() => onSwap(i)}>换一个</button>
				{/if}
			</span>
		</li>
	{/each}
</ul>

<style>
	.sum-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px 10px;
		padding: 10px 14px 0;
	}
	.sum-left {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.sum {
		margin: 0;
		font-size: 13px;
	}
	.dots {
		display: flex;
		gap: 5px;
	}
	.dots i {
		width: 18px;
		height: 7px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
	}
	.dots i.is-lit {
		background: var(--gold);
	}
	ul {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
		gap: 8px;
		max-height: min(36dvh, 320px);
		margin: 0;
		padding: 8px 12px 2px;
		overflow-y: auto;
		list-style: none;
	}
	li {
		display: grid;
		grid-template-columns: 42px minmax(0, 1fr) auto;
		gap: 10px;
		align-items: center;
		padding: 7px 9px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
	}
	li.is-ok {
		background: #c9f5df;
	}
	li > img {
		width: 42px;
		height: 42px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		object-fit: cover;
	}
	b,
	small {
		display: block;
		line-height: 1.35;
	}
	.do {
		display: grid;
		justify-items: center;
		gap: 2px;
	}
	.swap {
		min-height: 28px;
		padding: 0 8px;
		border: 0;
		background: none;
		color: var(--soft);
		font: inherit;
		font-size: 12px;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
