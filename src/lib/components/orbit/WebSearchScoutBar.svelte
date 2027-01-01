<script lang="ts">
	// 联网信源雷达 (WebSearchResults.svelte):
	// Analyzes regular chat web-search URLs into credibility tiers, lets the user mark
	// trusted / questionable links, copy a targeted verification prompt, and claim daily coins.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		analyzeSearchSources,
		buildSourceFollowup,
		claimSourceScoutReward,
		sourceRunKey,
		sourceScoutRewarded,
		TIER_META,
		type ScoutVerdict,
		type SourceTier
	} from './web-scout';

	export let query = '';
	export let urls: string[] = [];
	export let owner = '';

	let ready = false;
	let expanded = false;
	let verdicts: Record<string, ScoutVerdict> = {};
	let lastKey = '';
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: analysis = analyzeSearchSources(urls);
	$: runKey = sourceRunKey(query, urls);
	$: if (runKey !== lastKey) {
		lastKey = runKey;
		verdicts = {};
		paid = 0;
	}
	$: rewarded = sourceScoutRewarded($save, runKey);
	$: trustedCount = Object.values(verdicts).filter((v) => v === 'trust').length;
	$: doubtedCount = Object.values(verdicts).filter((v) => v === 'doubt').length;
	$: markedCount = trustedCount + doubtedCount;

	const TIER_ORDER: SourceTier[] = ['official', 'code', 'media', 'web'];

	function toggleVerdict(url: string, next: ScoutVerdict) {
		if (verdicts[url] === next) {
			const copy = { ...verdicts };
			delete copy[url];
			verdicts = copy;
		} else {
			verdicts = { ...verdicts, [url]: next };
		}
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function claim() {
		if (!owner || !analysis.items.length || rewarded) return;
		let earned = 0;
		change((s) => {
			earned = claimSourceScoutReward(s, runKey, trustedCount, doubtedCount);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}

	async function copyFollowup() {
		const prompt = buildSourceFollowup(query, analysis.items, verdicts);
		if (!prompt) return;
		if (await copyToClipboard(prompt)) {
			toast.success('已复制信源核查追问，可直接粘贴发送');
			if (owner && !rewarded) claim();
		} else {
			toast.error('复制失败');
		}
	}
</script>

{#if ready && analysis.items.length > 0}
	<section
		class="ws-box not-prose halo-own-size"
		aria-label="联网信源雷达"
		data-halo-web-scout={analysis.grade}
	>
		<header class="ws-head">
			<img class="ws-icon" src={artUrl('cargo-beacon')} alt="" />
			<div class="ws-title">
				<b>信源雷达 · {analysis.grade} 级（{analysis.qualityScore} 分）</b>
				<small>{analysis.gradeLabel} · {analysis.uniqueHosts} 个站点 / {analysis.items.length} 条链接</small>
			</div>
			{#if rewarded}
				<span class="ws-done" role="status" data-halo-ws-done>
					✓ 已质检{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner && markedCount > 0}
				<button type="button" class="ws-claim" data-halo-ws-claim on:click={claim}>
					完成质检
				</button>
			{/if}
		</header>

		<div class="ws-tiers" aria-label="信源构成">
			{#each TIER_ORDER as tier (tier)}
				{#if analysis.counts[tier] > 0}
					<span class="ws-tier" data-tier={tier}>
						{TIER_META[tier].short} {analysis.counts[tier]}
					</span>
				{/if}
			{/each}
			<button
				type="button"
				class="ws-toggle"
				aria-expanded={expanded}
				data-halo-ws-toggle
				on:click={() => (expanded = !expanded)}
			>
				{expanded ? '收起逐条标注' : `逐条标采信/存疑${markedCount ? `（已标 ${markedCount}）` : ''}`}
			</button>
		</div>

		{#if expanded}
			<ul class="ws-list" aria-label="来源质检列表">
				{#each analysis.items.slice(0, 8) as item (item.url)}
					{@const v = verdicts[item.url]}
					<li class="ws-row" data-tier={item.tier}>
						<div class="ws-host">
							<span class="ws-pill" data-tier={item.tier}>{TIER_META[item.tier].short}</span>
							<a href={item.url} target="_blank" rel="noopener noreferrer" title={item.url}>{item.host}</a>
						</div>
						<div class="ws-ops">
							<button
								type="button"
								class="ws-op {v === 'trust' ? 'is-trust' : ''}"
								aria-pressed={v === 'trust'}
								data-halo-ws-trust={item.host}
								on:click={() => toggleVerdict(item.url, 'trust')}
							>
								✓ 采信
							</button>
							<button
								type="button"
								class="ws-op {v === 'doubt' ? 'is-doubt' : ''}"
								aria-pressed={v === 'doubt'}
								data-halo-ws-doubt={item.host}
								on:click={() => toggleVerdict(item.url, 'doubt')}
							>
								? 存疑
							</button>
						</div>
					</li>
				{/each}
			</ul>
			{#if markedCount > 0}
				<footer class="ws-foot">
					<button type="button" class="ws-copy" data-halo-ws-copy on:click={copyFollowup}>
						📋 复制核查追问（采信 {trustedCount} · 存疑 {doubtedCount}）
					</button>
				</footer>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.ws-box {
		display: flex;
		flex-direction: column;
		gap: 7px;
		padding: 9px 11px;
		border-bottom: 1px solid rgba(42, 20, 64, 0.12);
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.9), rgba(224, 242, 254, 0.65));
		font-size: 12px;
	}
	:global(.dark) .ws-box {
		border-bottom-color: rgba(255, 255, 255, 0.1);
		background: linear-gradient(135deg, rgba(30, 41, 59, 0.72), rgba(49, 46, 129, 0.35));
	}
	.ws-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.ws-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.ws-title {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1;
	}
	.ws-title b {
		font-size: 12.5px;
		font-weight: 800;
		color: #2a1440;
	}
	:global(.dark) .ws-title b {
		color: #f5f3ff;
	}
	.ws-title small {
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .ws-title small {
		color: #cbd5e1;
	}
	.ws-claim,
	.ws-toggle,
	.ws-op,
	.ws-copy {
		min-height: 36px;
		padding: 0 10px;
		border-radius: 9px;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	.ws-claim {
		background: #ffc83d;
		color: #2a1440;
		border: 1.5px solid #2a1440;
	}
	.ws-done {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-size: 11.5px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .ws-done {
		color: #5eead4;
	}
	.ws-done em {
		font-style: normal;
		color: #b45309;
	}
	.ws-tiers {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.ws-tier,
	.ws-pill {
		padding: 2px 7px;
		border-radius: 999px;
		font-size: 10.5px;
		font-weight: 700;
	}
	.ws-tier[data-tier='official'],
	.ws-pill[data-tier='official'] {
		background: rgba(16, 185, 129, 0.18);
		color: #065f46;
	}
	.ws-tier[data-tier='code'],
	.ws-pill[data-tier='code'] {
		background: rgba(59, 130, 246, 0.16);
		color: #1e40af;
	}
	.ws-tier[data-tier='media'],
	.ws-pill[data-tier='media'] {
		background: rgba(245, 158, 11, 0.18);
		color: #92400e;
	}
	.ws-tier[data-tier='web'],
	.ws-pill[data-tier='web'] {
		background: rgba(107, 114, 128, 0.16);
		color: #374151;
	}
	:global(.dark) .ws-tier[data-tier='official'],
	:global(.dark) .ws-pill[data-tier='official'] {
		color: #6ee7b7;
	}
	:global(.dark) .ws-tier[data-tier='code'],
	:global(.dark) .ws-pill[data-tier='code'] {
		color: #93c5fd;
	}
	:global(.dark) .ws-tier[data-tier='media'],
	:global(.dark) .ws-pill[data-tier='media'] {
		color: #fcd34d;
	}
	:global(.dark) .ws-tier[data-tier='web'],
	:global(.dark) .ws-pill[data-tier='web'] {
		color: #e5e7eb;
	}
	.ws-toggle {
		margin-left: auto;
		background: rgba(255, 255, 255, 0.72);
		border: 1px solid rgba(42, 20, 64, 0.18);
		color: #2a1440;
	}
	:global(.dark) .ws-toggle {
		background: rgba(255, 255, 255, 0.08);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.ws-list {
		margin: 0;
		padding: 0;
		list-style: none;
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.ws-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px 8px;
		padding: 6px 8px;
		border-radius: 9px;
		background: rgba(255, 255, 255, 0.7);
	}
	:global(.dark) .ws-row {
		background: rgba(15, 23, 42, 0.48);
	}
	.ws-host {
		display: flex;
		align-items: center;
		gap: 6px;
		min-width: 0;
		flex: 1 1 150px;
	}
	.ws-host a {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 600;
		color: inherit;
		text-decoration: none;
	}
	.ws-ops {
		display: flex;
		gap: 5px;
		flex: none;
	}
	.ws-op {
		background: rgba(255, 255, 255, 0.85);
		border: 1px solid rgba(42, 20, 64, 0.16);
		color: #374151;
	}
	:global(.dark) .ws-op {
		background: rgba(30, 41, 59, 0.7);
		border-color: rgba(255, 255, 255, 0.15);
		color: #e5e7eb;
	}
	.ws-op.is-trust {
		background: #10b981;
		border-color: #065f46;
		color: #ffffff;
	}
	.ws-op.is-doubt {
		background: #f59e0b;
		border-color: #92400e;
		color: #1f2937;
	}
	.ws-foot {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.ws-copy {
		background: #2a1440;
		color: #fff8e6;
		border: none;
	}
	:global(.dark) .ws-copy {
		background: #ffc83d;
		color: #2a1440;
	}
</style>
