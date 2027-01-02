<script lang="ts">
	// 星港维修工坊 (Toolbox.svelte):
	// the 12-tool workshop codex. A badge lights by itself when something was taken out of the tool,
	// byte savings of ImageCompress count as recovered fuel, and a line of three tools can be kept.
	import { onMount, tick } from 'svelte';
	import './play-bar.css';
	import { goto } from '$app/navigation';
	import { plan, results, trail } from '$lib/components/toolbox/shared';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
	import { findTool, toolHref, TOOLS } from '$lib/utils/toolbox/tools';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { dayKey } from './rand';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		claimCraftMilestone,
		claimCraftReward,
		craftMilestonesOf,
		craftRewarded,
		craftStatsOf,
		dropLine,
		hasLine,
		keepLine,
		latestCompressSignal,
		LINE_LEAST,
		linesOf,
		nameOfLine,
		summarizeCompression,
		usedToolKeys,
		type CraftMilestone
	} from './toolbox-craft';

	const open = foldOf('toolbox-craft-bar');

	export let tool: string | null = null;
	export let owner = '';

	let ready = false;
	let paid = 0;
	let seen = $results?.n ?? 0;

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
	$: milestones = craftMilestonesOf($save, stats.toolsLit);
	$: readyMilestone = milestones.find((m) => m.done && !m.claimed)?.milestone ?? null;
	$: lines = linesOf($save);
	$: compressSummary =
		currentTool?.key === 'image' && $latestCompressSignal
			? summarizeCompression($latestCompressSignal.beforeBytes, $latestCompressSignal.afterBytes)
			: null;
	$: if (currentTool?.key) paid = 0;
	$: if (ready && owner && $results && $results.n > seen) void taken($results);

	/** Something came out of a tool: saved, copied or sent on. */
	async function taken(result: { tool: string; n: number }) {
		seen = result.n;
		const batch = result.tool === 'image' ? $latestCompressSignal : null;
		await tick();
		const key = batch?.batchKey ?? `tool-${result.tool}-${dayKey()}`;
		if (craftRewarded($save, key)) return;
		const summary = batch ? summarizeCompression(batch.beforeBytes, batch.afterBytes) : null;
		const fresh = !usedToolKeys($save).includes(result.tool);
		let earned = 0;
		change((s) => {
			earned = claimCraftReward(s, key, result.tool, summary && !summary.optimal ? summary.savedBytes : 0, summary && !summary.optimal ? summary.savedPct : 0);
		});
		await tick();
		paid = earned;
		if (!earned && !fresh) return;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}

	function follow(line: string[]) {
		plan.set(line);
		void goto(toolHref(line[0]));
	}

	function claimMilestone(m: CraftMilestone) {
		let ok = false;
		change((s) => {
			ok = claimCraftMilestone(s, m, stats.toolsLit);
		});
		if (!ok) return;
		paid = m.coins;
		setMuted($save.pref.mute === true);
		play('win');
		buzz(30);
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
				{#if paid}
					<span class="plb-done" role="status" data-halo-tc-done>✓ 出成果了<em>+{paid} 星币</em></span>
				{/if}
			</div>

			{#if readyMilestone}
				<button type="button" class="plb-btn is-gold" data-halo-tc-milestone={readyMilestone.id} on:click={() => readyMilestone && claimMilestone(readyMilestone)}>
					领「{readyMilestone.name}」+{readyMilestone.coins}
				</button>
			{/if}
			<button
				type="button"
				class="plb-btn"
				data-halo-tc-open-base
				title="进星港建设看看甲板建筑和数字城区"
				on:click={() => void launch('base')}
			>
				星港建设 ›
			</button>
			<FoldButton open={$open} label="图鉴" toggle={open.toggle} />
			<PlayOff id="toolbox-craft" />
		</header>

		{#if currentTool && $trail.length > 1}
			<div class="plb-row" data-halo-tc-trail>
				<span class="plb-note">这批文件走过：{nameOfLine($trail)}</span>
				{#if $trail.length >= LINE_LEAST}
					{#if hasLine($save, $trail)}
						<span class="plb-tag is-good">已存成流水线</span>
					{:else}
						<button type="button" class="plb-btn" data-halo-tc-keep on:click={() => change((s) => keepLine(s, $trail))}>存成流水线</button>
					{/if}
				{/if}
			</div>
		{:else if currentTool && $plan}
			<p class="plb-note" data-halo-tc-plan>照流水线走：{nameOfLine($plan)}</p>
		{/if}

		{#if !currentTool}
			{#each lines as line (line.join())}
				<div class="plb-row" data-halo-tc-line={line.join('-')}>
					<span class="plb-grow">{nameOfLine(line)}</span>
					<button type="button" class="plb-btn" on:click={() => follow(line)}>照着走</button>
					<button type="button" class="plb-btn is-link" on:click={() => change((s) => dropLine(s, line))}>删掉</button>
				</div>
			{/each}
		{/if}

		{#if $open}
			{#if currentTool?.key === 'image' && compressSummary}
				<p class="plb-note" data-optimal={compressSummary.optimal ? '1' : '0'} data-halo-tc-compress>
					<b>{compressSummary.rankLabel}</b> · {compressSummary.fuelNote}
				</p>
			{:else if !currentTool}
				<div class="plb-row" aria-label="工坊工具图鉴">
					{#each TOOLS as item (item.key)}
						<button
							type="button"
							class="plb-chip tc-jump {litSet.has(item.key) ? 'is-lit' : ''}"
							data-halo-tc-badge={item.key}
							on:click={() => void goto(toolHref(item.key))}
						>
							{litSet.has(item.key) ? '★' : '○'} {item.label}
						</button>
					{/each}
				</div>
			{:else}
				<p class="plb-note">
					{litSet.has(currentTool.key) ? `「${currentTool.label}」已点亮。` : `从「${currentTool.label}」里真拿到一次成果，图鉴就点亮。`}
				</p>
			{/if}
		{/if}
	</section>
{/if}
