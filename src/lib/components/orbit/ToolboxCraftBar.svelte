<script lang="ts">
	// 星港维修工坊 (Toolbox.svelte):
	// Tracks the 12-tool workshop codex and turns ImageCompress byte savings into recovered
	// spacecraft fuel, with daily-capped workshop craft coins.
	import { onMount } from 'svelte';
	import { findTool, TOOLS } from '$lib/utils/toolbox/tools';
	import { artUrl } from './art';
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

{#if ready}
	<section class="tc-box not-prose halo-own-size" aria-label="星港维修工坊" data-halo-toolbox-craft={currentTool?.key ?? 'index'}>
		<header class="tc-head">
			<img class="tc-icon" src={artUrl('bld-forge-0')} alt="" />
			<div class="tc-title">
				<b>星港维修工坊</b>
				<span class="tc-badge">图鉴 {stats.toolsLit}/{stats.totalTools}</span>
				{#if stats.savedKb > 0}
					<span class="tc-fuel" data-halo-tc-fuel>
						累计减重 {stats.savedKb >= 1024 ? `${(stats.savedKb / 1024).toFixed(1)} MB` : `${stats.savedKb} KB`}{#if stats.bestPct > 0} · 最高省 {stats.bestPct}%{/if}
					</span>
				{/if}
			</div>

			{#if currentTool}
				{#if rewarded}
					<span class="tc-done" role="status" data-halo-tc-done>
						✓ 已入账{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if owner}
					<button type="button" class="tc-claim" data-halo-tc-claim on:click={recordCraft}>
						{currentTool.key === 'image' && compressSummary && !compressSummary.optimal
							? '入账减重燃料'
							: litSet.has(currentTool.key)
								? '完成今日加工打卡'
								: `点亮「${currentTool.label}」徽章`}
					</button>
				{/if}
			{/if}
		</header>

		{#if currentTool?.key === 'image' && compressSummary}
			<p class="tc-compress" data-optimal={compressSummary.optimal ? '1' : '0'} data-halo-tc-compress>
				<b>{compressSummary.rankLabel}</b> · {compressSummary.fuelNote}
			</p>
		{:else if !currentTool}
			<div class="tc-codex" aria-label="工坊工具图鉴">
				{#each TOOLS as item (item.key)}
					<span class="tc-tag {litSet.has(item.key) ? 'is-lit' : ''}" data-halo-tc-badge={item.key}>
						{litSet.has(item.key) ? '★' : '○'} {item.label}
					</span>
				{/each}
			</div>
		{/if}
	</section>
{/if}

<style>
	.tc-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.92), rgba(254, 243, 199, 0.7));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .tc-box {
		background: linear-gradient(135deg, rgba(66, 32, 6, 0.34), rgba(49, 46, 129, 0.28));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.tc-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.tc-icon {
		width: 28px;
		height: 28px;
		flex: none;
		object-fit: contain;
	}
	.tc-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px 7px;
		min-width: 0;
		flex: 1 1 180px;
	}
	.tc-title b {
		font-size: 13px;
		font-weight: 900;
		color: #2a1440;
	}
	:global(.dark) .tc-title b {
		color: #fef3c7;
	}
	.tc-badge {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.35);
		color: #2a1440;
		font-size: 10.5px;
		font-weight: 800;
	}
	:global(.dark) .tc-badge {
		color: #fde68a;
	}
	.tc-fuel {
		font-size: 11px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .tc-fuel {
		color: #5eead4;
	}
	.tc-claim {
		min-height: 36px;
		padding: 0 11px;
		border-radius: 10px;
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.tc-done {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .tc-done {
		color: #5eead4;
	}
	.tc-done em {
		font-style: normal;
		color: #b45309;
	}
	.tc-compress {
		margin: 0;
		padding: 6px 9px;
		border-radius: 9px;
		background: rgba(255, 255, 255, 0.72);
		color: #1f2937;
		font-size: 11.5px;
	}
	:global(.dark) .tc-compress {
		background: rgba(15, 23, 42, 0.5);
		color: #e5e7eb;
	}
	.tc-codex {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.tc-tag {
		padding: 2px 8px;
		border-radius: 999px;
		font-size: 11px;
		background: rgba(255, 255, 255, 0.62);
		color: #6b7280;
	}
	:global(.dark) .tc-tag {
		background: rgba(15, 23, 42, 0.48);
		color: #9ca3af;
	}
	.tc-tag.is-lit {
		background: rgba(255, 200, 61, 0.35);
		color: #2a1440;
		font-weight: 800;
	}
	:global(.dark) .tc-tag.is-lit {
		background: rgba(255, 200, 61, 0.24);
		color: #fde68a;
	}
</style>
