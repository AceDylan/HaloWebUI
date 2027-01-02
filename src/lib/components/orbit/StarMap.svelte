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
	import { isStarClear, starMapSummaryOf } from './starmap-progress';

	export let questions: DeepQuestion[];
	export let dig: DeepDig | null = null;
	export let digs: { q: string; at: number; cleared: boolean }[] = [];
	export let runId: string;
	export let owner: string;

	let ready = false;
	let pickedId: string | null = null;
	onMount(() => {
		if (!owner) return;
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	// neighbours in the sky never look the same
	$: first = hash(runId) % 12;
	$: clear = (q: DeepQuestion) => isStarClear(q);
	$: summary = starMapSummaryOf(questions);
	$: detail = pickedId ? questions.find((q) => q.id === pickedId) ?? null : null;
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
	{#if summary.total > 0}
		<div class="sky-head" data-halo-star-progress>
			<b>{summary.allClear ? '全星系探清' : `星图探索 ${summary.cleared}/${summary.total}`}</b>
			<small>{summary.pct}%{#if summary.sources} · {summary.sources} 处来源{/if}{#if summary.missingCount} · 待补 {summary.missingCount} 处{/if}</small>
			<div class="sky-bar" aria-hidden="true"><i style:width={`${summary.pct}%`}></i></div>
		</div>
	{/if}
	<ol>
		{#each questions as q, i (q.id)}
			<li class:fog={!clear(q)} class:busy={dig?.status === 'running' && dig.q === q.id} class:is-picked={pickedId === q.id} data-clear={clear(q)}>
				<button
					type="button"
					class="planet-btn"
					aria-pressed={pickedId === q.id}
					data-halo-star-planet={q.id}
					on:click={() => (pickedId = pickedId === q.id ? null : q.id)}
				>
					<img src={artUrl(`planet-${(first + i * 5) % 12}`)} alt="" />
					<span>{questionTitle(q)}</span>
				</button>
				<i class="sr-only">{clear(q) ? '查清了' : '没查清'}</i>
			</li>
		{/each}
	</ol>
	{#if detail}
		<div class="detail" data-halo-star-detail>
			<b>{questionTitle(detail)}</b>
			<small>
				{clear(detail) ? '已查清' : '仍在迷雾中'}
				· 引用 {detail.sources?.length ?? 0} 处来源 · {detail.findings ?? 0} 条发现
			</small>
			{#if detail.missing?.length}
				<p class="miss">还缺：{detail.missing.join('、')}</p>
			{/if}
		</div>
	{/if}
	{#if owed}
		<button type="button" class="coin-btn" on:click={take} data-halo-star-coins><img src={artUrl('icon-coin')} alt="" />点亮了一颗，收下 {DIG_COINS} 星币</button>
	{:else if got}
		<p class="coin-got" aria-live="polite"><img src={artUrl('icon-coin')} alt="" />收到 {got} 星币</p>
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
	.sky-head {
		display: flex;
		flex-wrap: wrap;
		width: 100%;
		align-items: center;
		justify-content: space-between;
		gap: 4px 10px;
		padding: 0 4px;
		font-size: 11.5px;
	}
	.sky-head b {
		font-weight: 800;
		color: #ffe7a6;
	}
	.sky-head small {
		opacity: 0.85;
	}
	.sky-bar {
		flex: 1 0 100%;
		height: 5px;
		overflow: hidden;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.16);
	}
	.sky-bar i {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: linear-gradient(90deg, #55bdff, #ffc83d);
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
	.planet-btn {
		display: flex;
		width: 100%;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		padding: 4px;
		border-radius: 12px;
		background: transparent;
		color: inherit;
		cursor: pointer;
	}
	li.is-picked .planet-btn {
		background: rgba(255, 231, 166, 0.16);
		box-shadow: inset 0 0 0 1.5px rgba(255, 200, 61, 0.65);
	}
	.detail {
		width: 100%;
		padding: 7px 10px;
		border-radius: 11px;
		background: rgba(255, 255, 255, 0.1);
		font-size: 12px;
		text-align: left;
	}
	.detail b {
		display: block;
		font-weight: 750;
		color: #ffe7a6;
	}
	.detail small {
		display: block;
		opacity: 0.85;
	}
	.detail .miss {
		margin: 3px 0 0;
		color: #ffd1a8;
		font-size: 11.5px;
		line-height: 1.4;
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
	.coin-btn,
	.coin-got {
		display: inline-flex;
		min-height: 40px;
		align-items: center;
		gap: 5px;
		margin: 0;
		font-size: 13.5px;
		font-weight: 680;
		white-space: nowrap;
	}
	.coin-btn {
		padding: 0 16px 0 11px;
		border-radius: 999px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		touch-action: manipulation;
	}
	.coin-btn img,
	.coin-got img {
		width: 20px;
		height: 20px;
	}
	@media (prefers-reduced-motion: reduce) {
		li img {
			transition: none;
		}
	}
</style>
