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
	$: left = 5 - (num($save, 'wish.done') % 5);
</script>

<p class="sum">再完成 {left} 个，会多收到一样装饰。</p>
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
	.sum {
		margin: 0;
		padding: 10px 14px 0;
		font-size: 13px;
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
