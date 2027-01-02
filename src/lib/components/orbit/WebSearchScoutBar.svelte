<script lang="ts">
	// 联网信源雷达 (WebSearchResults.svelte):
	// Analyzes regular chat web-search URLs into credibility tiers, lets the user mark
	// trusted / questionable links, copy a targeted verification prompt, and claim daily coins.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { fillChat } from '$lib/utils/prefill';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		analyzeSearchSources,
		buildSourceFollowup,
		claimSourceScoutReward,
		filterSearchSources,
		sourceRankOf,
		sourceRunKey,
		sourceScoutRewarded,
		TIER_META,
		type ScoutVerdict,
		type SourceFilter,
		type SourceTier
	} from './web-scout';

	export let query = '';
	export let urls: string[] = [];
	export let owner = '';

	let ready = false;
	let expanded = false;
	let filter: SourceFilter = 'all';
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
	$: rank = sourceRankOf($save);
	$: runKey = sourceRunKey(query, urls);
	$: if (runKey !== lastKey) {
		lastKey = runKey;
		verdicts = {};
		filter = 'all';
		paid = 0;
	}
	$: activeFilter = (
		filter !== 'all' && analysis.counts[filter] === 0 ? 'all' : filter
	) as SourceFilter;
	$: visibleItems = filterSearchSources(analysis.items, activeFilter);
	$: unmarkedOfficial = analysis.items.filter(
		(i) => i.tier === 'official' && !verdicts[i.url]
	);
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

	function trustAllOfficial() {
		if (!unmarkedOfficial.length) return;
		const next = { ...verdicts };
		for (const item of unmarkedOfficial) next[item.url] = 'trust';
		verdicts = next;
		setMuted($save.pref.mute === true);
		play('tap');
		buzz(12);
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

	function askBack() {
		const prompt = buildSourceFollowup(query, analysis.items, verdicts);
		if (!prompt) return;
		fillChat(prompt);
		if (owner && !rewarded) claim();
	}
</script>

{#if ready && analysis.items.length > 0 && !$offPlays.has('web-scout')}
	<section
		class="plb not-prose halo-own-size"
		aria-label="联网信源雷达"
		data-halo-web-scout={analysis.counts.official ? 'official' : 'web'}
	>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('cargo-beacon')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>信源雷达 · {analysis.uniqueHosts} 个网站</b>
					{#if rank.runs > 0}
						<span class="plb-chip" data-halo-ws-rank>{rank.title} · {rank.runs} 次</span>
					{/if}
				</div>
				<small>{analysis.items.length} 条链接，{analysis.note}</small>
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
			<button
				type="button"
				class="plb-btn"
				data-halo-ws-open-taste
				title="进星港我的眼光看情报官与信源统计"
				on:click={() => void launch('taste')}
			>
				我的眼光 ›
			</button>
			<PlayOff id="web-scout" />
		</header>

		<div class="plb-row" aria-label="信源构成">
			{#each TIER_ORDER as tier (tier)}
				{#if analysis.counts[tier] > 0}
					{#if expanded && analysis.items.length >= 2}
						<button
							type="button"
							class="plb-pick {activeFilter === tier ? 'is-on' : ''}"
							aria-pressed={activeFilter === tier}
							data-tier={tier}
							data-halo-ws-filter={tier}
							on:click={() => (filter = activeFilter === tier ? 'all' : tier)}
						>
							{TIER_META[tier].short} {analysis.counts[tier]}
						</button>
					{:else}
						<span class="plb-chip" data-tier={tier}>
							{TIER_META[tier].short} {analysis.counts[tier]}
						</span>
					{/if}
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
			{#if unmarkedOfficial.length > 0}
				<div class="plb-row">
					<button
						type="button"
						class="plb-btn"
						data-halo-ws-trust-official
						on:click={trustAllOfficial}
					>
						官方站一键标采信（{unmarkedOfficial.length}）
					</button>
				</div>
			{/if}
			<ul class="plb-list" aria-label="来源质检列表">
				{#each visibleItems.slice(0, 8) as item (item.url)}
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
					<button type="button" class="plb-btn" data-halo-ws-copy on:click={askBack}>
						拿去追问（采信 {trustedCount} · 存疑 {doubtedCount}）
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
