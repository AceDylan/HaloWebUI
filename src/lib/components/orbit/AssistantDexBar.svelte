<script lang="ts">
	// Top summary bar for /workspace/models when 游戏点缀 is on: shows how many custom assistants
	// are lit, quick-filters for 王牌 / 待点亮 / 长期吃灰, and one-time milestone coin rewards.
	import type { AssistantUsageStat } from '$lib/apis/assistant-library';
	import { artUrl } from './art';
	import { launch } from './launch';
	import {
		claimableDexMilestones,
		pickDexSpotlight,
		summarizeDex,
		takeDexMilestones,
		type DexFilter,
		type ModelRowLike
	} from './assistant-dex';
	import { change, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let rows: readonly ModelRowLike[] = [];
	export let stats: Record<string, AssistantUsageStat> = {};
	export let filter: DexFilter = 'all';
	export let ready = false;

	let rollSeed = 0;

	$: summary = summarizeDex(rows, stats);
	$: pct = summary.total ? Math.round((summary.lit / summary.total) * 100) : 0;
	$: claimable = ready ? claimableDexMilestones($save, summary.lit) : [];
	$: claimCoins = claimable.reduce((sum, m) => sum + m.coins, 0);
	$: canRoll = summary.unlit > 0 || summary.dormant > 0;
	$: spotlight = rollSeed > 0 ? pickDexSpotlight(rows, stats, rollSeed - 1) : null;

	function rollOne() {
		rollSeed += 1;
		setMuted($save.pref.mute === true);
		play('tap');
	}

	const chips: Array<{ key: DexFilter; label: (s: typeof summary) => string }> = [
		{ key: 'all', label: (s) => `全部 ${s.total}` },
		{ key: 'lit', label: (s) => `已点亮 ${s.lit}` },
		{ key: 'ace', label: (s) => `常用主力 ${s.aces}` },
		{ key: 'unlit', label: (s) => `待点亮 ${s.unlit}` },
		{ key: 'dormant', label: (s) => `长期吃灰 ${s.dormant}` }
	];

	function claim() {
		if (!claimCoins) return;
		let got = 0;
		change((s) => {
			got = takeDexMilestones(s, summary.lit);
		});
		if (!got) return;
		setMuted($save.pref.mute === true);
		play('coin');
		buzz(30);
	}
</script>

{#if summary.total > 0}
	<section class="dex" aria-label="专家图鉴" data-halo-assistant-dex>
		<div class="dex-head">
			<img class="dex-icon" src={artUrl('icon-book')} alt="" />
			<div class="dex-main">
				<div class="dex-title">
					<b>专家图鉴</b>
					<span class="dex-count" data-halo-dex-lit>已点亮 {summary.lit} / {summary.total} 位</span>
				</div>
				<div class="dex-bar" aria-hidden="true">
					<i style:width={`${pct}%`}></i>
				</div>
			</div>
			{#if claimCoins > 0}
				<button type="button" class="dex-claim" data-halo-dex-claim on:click={claim}>
					<img src={artUrl('icon-coin')} alt="" />
					<span>领 {claimCoins} 星币</span>
				</button>
			{/if}
			{#if canRoll}
				<button type="button" class="dex-roll" data-halo-dex-roll on:click={rollOne}>
					{spotlight ? '再抽一位' : '盲抽试用'}
				</button>
			{/if}
			<button
				type="button"
				class="dex-port"
				data-halo-dex-open-crew
				title="进星港调度塔看伙伴战绩、切默认模型或实测延迟"
				on:click={() => void launch('crew')}
			>
				调度塔 ›
			</button>
		</div>
		{#if spotlight}
			<div class="dex-spot" data-halo-dex-spotlight={spotlight.row.id}>
				<span class="dex-spot-tag">{spotlight.label}</span>
				<b>{spotlight.row.name || spotlight.row.id}</b>
				<a class="dex-spot-go" href={`/?models=${encodeURIComponent(spotlight.row.id)}`}>去聊聊 →</a>
			</div>
		{/if}
		<div class="dex-filters" role="group" aria-label="按图鉴状态筛选">
			{#each chips as chip (chip.key)}
				<button
					type="button"
					class:is-on={filter === chip.key}
					aria-pressed={filter === chip.key}
					data-halo-dex-filter={chip.key}
					on:click={() => (filter = chip.key)}
				>
					{chip.label(summary)}
				</button>
			{/each}
		</div>
	</section>
{/if}

<style>
	.dex {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px 14px;
		border-radius: 16px;
		background:
			radial-gradient(1.2px 1.2px at 14% 28%, rgba(255, 255, 255, 0.7), transparent),
			radial-gradient(1.2px 1.2px at 82% 24%, rgba(255, 233, 168, 0.65), transparent),
			linear-gradient(130deg, #2b1a52, #1b1236 62%, #183652);
		color: #f4ecff;
	}
	.dex-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
	}
	.dex-icon {
		width: 34px;
		height: 34px;
		flex: none;
		object-fit: contain;
	}
	.dex-main {
		flex: 1 1 12rem;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.dex-title {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 10px;
	}
	.dex-title b {
		font-size: 14px;
		font-weight: 800;
	}
	.dex-count {
		color: #d6c8f5;
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}
	.dex-bar {
		height: 6px;
		overflow: hidden;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.16);
	}
	.dex-bar i {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: linear-gradient(90deg, #ffc83d, #46d39a);
		transition: width 0.35s ease;
	}
	.dex-claim {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 5px;
		min-height: 36px;
		padding: 0 12px 0 8px;
		border-radius: 11px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 12.5px;
		font-weight: 800;
	}
	.dex-claim img {
		width: 20px;
		height: 20px;
	}
	.dex-roll,
	.dex-port {
		flex: none;
		min-height: 36px;
		padding: 0 12px;
		border-radius: 11px;
		background: rgba(255, 255, 255, 0.14);
		color: #ffe7a6;
		font-size: 12.5px;
		font-weight: 750;
	}
	.dex-port {
		color: #f4ecff;
	}
	.dex-roll:hover,
	.dex-port:hover {
		background: rgba(255, 255, 255, 0.22);
	}
	.dex-spot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 10px;
		padding: 7px 10px;
		border-radius: 12px;
		background: rgba(255, 255, 255, 0.1);
		font-size: 12.5px;
	}
	.dex-spot-tag {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.25);
		color: #ffe7a6;
		font-size: 11px;
		font-weight: 750;
	}
	.dex-spot b {
		flex: 1 1 8rem;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.dex-spot-go {
		padding: 4px 10px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 12px;
		font-weight: 800;
		text-decoration: none;
	}
	.dex-filters {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.dex-filters button {
		min-height: 32px;
		padding: 0 11px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.11);
		color: #ece6ff;
		font-size: 12px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.dex-filters button:hover {
		background: rgba(255, 255, 255, 0.2);
	}
	.dex-filters button.is-on {
		background: #ffc83d;
		color: #2a1440;
		font-weight: 800;
	}
	@media (prefers-reduced-motion: reduce) {
		.dex-bar i {
			transition: none;
		}
	}
</style>
