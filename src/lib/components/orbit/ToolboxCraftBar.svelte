<script lang="ts">
	// 星港维修工坊 (Toolbox.svelte):
	// Tracks the 12-tool workshop codex and turns ImageCompress byte savings into recovered
	// spacecraft fuel, with daily-capped workshop craft coins.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
	import { findTool, TOOLS } from '$lib/utils/toolbox/tools';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { dayKey } from './rand';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		claimCraftReward,
		craftRewarded,
		craftStatsOf,
		latestCompressSignal,
		summarizeCompression,
		usedToolKeys
	} from './toolbox-craft';

	const open = foldOf('toolbox-craft-bar');

	export let tool: string | null = null;
	export let owner = '';

	let ready = false;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: currentTool = findTool(tool);
	$: litKeys = usedToolKeys($save);
	$: litSet = new Set(litKeys);
	$: stats = craftStatsOf($save);
	$: compressSummary =
		currentTool?.key === 'image' && $latestCompressSignal
			? summarizeCompression($latestCompressSignal.beforeBytes, $latestCompressSignal.afterBytes)
			: null;
	$: runKey =
		currentTool?.key === 'image' && $latestCompressSignal
			? $latestCompressSignal.batchKey
			: currentTool
				? `tool-${currentTool.key}-${dayKey()}`
				: '';
	$: rewarded = runKey ? craftRewarded($save, runKey) : false;

	function recordCraft() {
		if (!owner || !currentTool || !runKey || rewarded) return;
		const savedBytes =
			currentTool.key === 'image' && compressSummary && !compressSummary.optimal
				? compressSummary.savedBytes
				: 0;
		const savedPct =
			currentTool.key === 'image' && compressSummary && !compressSummary.optimal
				? compressSummary.savedPct
				: 0;
		let earned = 0;
		change((s) => {
			earned = claimCraftReward(s, runKey, currentTool.key, savedBytes, savedPct);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}
</script>

{#if ready && !$offPlays.has('toolbox-craft')}
	<section class="plb not-prose halo-own-size" aria-label="星港维修工坊" data-halo-toolbox-craft={currentTool?.key ?? 'index'}>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('bld-forge-0')} alt="" />
			<div class="plb-text">
				<b>星港维修工坊</b>
				<span class="plb-tag">图鉴 {stats.toolsLit}/{stats.totalTools}</span>
				{#if stats.savedKb > 0}
					<span class="plb-tag" data-halo-tc-fuel>
						累计减重 {stats.savedKb >= 1024 ? `${(stats.savedKb / 1024).toFixed(1)} MB` : `${stats.savedKb} KB`}{#if stats.bestPct > 0} · 最高省 {stats.bestPct}%{/if}
					</span>
				{/if}
			</div>

			<FoldButton open={$open} label="图鉴" toggle={open.toggle} />
			<PlayOff id="toolbox-craft" />
		</header>

		{#if $open}
		{#if currentTool?.key === 'image' && compressSummary}
			<p class="plb-note" data-optimal={compressSummary.optimal ? '1' : '0'} data-halo-tc-compress>
				<b>{compressSummary.rankLabel}</b> · {compressSummary.fuelNote}
			</p>
		{:else if !currentTool}
			<div class="plb-row" aria-label="工坊工具图鉴">
				{#each TOOLS as item (item.key)}
					<span class="plb-chip {litSet.has(item.key) ? 'is-lit' : ''}" data-halo-tc-badge={item.key}>
						{litSet.has(item.key) ? '★' : '○'} {item.label}
					</span>
				{/each}
			</div>
		{/if}

		<div class="plb-row">
			{#if currentTool}
				{#if rewarded}
					<span class="plb-done" role="status" data-halo-tc-done>
						✓ 已入账{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if owner}
					<button type="button" class="plb-btn is-gold" data-halo-tc-claim on:click={recordCraft}>
						{currentTool.key === 'image' && compressSummary && !compressSummary.optimal
							? '入账减重燃料'
							: litSet.has(currentTool.key)
								? '完成今日加工打卡'
								: `点亮「${currentTool.label}」徽章`}
					</button>
				{/if}
			{/if}
		</div>
		{/if}
	</section>
{/if}
