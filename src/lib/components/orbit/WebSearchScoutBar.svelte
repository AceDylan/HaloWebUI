<script lang="ts">
	// 联网信源雷达 (WebSearchResults.svelte):
	// Analyzes regular chat web-search URLs into credibility tiers, lets the user mark
	// trusted / questionable links, copy a targeted verification prompt, and claim daily coins.
	import { onMount } from 'svelte';
	import './play-bar.css';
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
		class="plb not-prose halo-own-size"
		aria-label="联网信源雷达"
		data-halo-web-scout={analysis.grade}
	>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('cargo-beacon')} alt="" />
			<div class="plb-text">
				<b>信源雷达 · {analysis.grade} 级（{analysis.qualityScore} 分）</b>
				<small>{analysis.gradeLabel} · {analysis.uniqueHosts} 个站点 / {analysis.items.length} 条链接</small>
			</div>
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-ws-done>
					✓ 已质检{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner && markedCount > 0}
				<button type="button" class="plb-btn is-gold" data-halo-ws-claim on:click={claim}>
					完成质检
				</button>
			{/if}
		</header>

		<div class="plb-row" aria-label="信源构成">
			{#each TIER_ORDER as tier (tier)}
				{#if analysis.counts[tier] > 0}
					<span class="plb-chip" data-tier={tier}>
						{TIER_META[tier].short} {analysis.counts[tier]}
					</span>
				{/if}
			{/each}
			<button
				type="button"
				class="plb-btn"
				aria-expanded={expanded}
				data-halo-ws-toggle
				on:click={() => (expanded = !expanded)}
			>
				{expanded ? '收起逐条标注' : `逐条标采信/存疑${markedCount ? `（已标 ${markedCount}）` : ''}`}
			</button>
		</div>

		{#if expanded}
			<ul class="plb-list" aria-label="来源质检列表">
				{#each analysis.items.slice(0, 8) as item (item.url)}
					{@const v = verdicts[item.url]}
					<li class="plb-item" data-tier={item.tier}>
						<div class="plb-line">
							<span class="plb-chip" data-tier={item.tier}>{TIER_META[item.tier].short}</span>
							<a href={item.url} target="_blank" rel="noopener noreferrer" title={item.url}>{item.host}</a>
						</div>
						<div class="plb-row">
							<button
								type="button"
								class="plb-pick {v === 'trust' ? 'is-good' : ''}"
								aria-pressed={v === 'trust'}
								data-halo-ws-trust={item.host}
								on:click={() => toggleVerdict(item.url, 'trust')}
							>
								✓ 采信
							</button>
							<button
								type="button"
								class="plb-pick {v === 'doubt' ? 'is-bad' : ''}"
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
				<footer class="plb-row">
					<button type="button" class="plb-btn" data-halo-ws-copy on:click={copyFollowup}>
						复制核查追问（采信 {trustedCount} · 存疑 {doubtedCount}）
					</button>
				</footer>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.plb-line {
		flex: 1 1 140px;
	}
</style>
