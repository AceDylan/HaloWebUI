<script lang="ts">
	// 链接要点 · 情报拆包雷达与精选收获卡 (LinkDigest.svelte):
	// Shows a 4-stage live signal decoder while fetching/summarizing a URL or video, then lets the
	// user pick 1-3 standout takeaways to claim coins, copy a compact summary card, or take only the
	// chosen points straight into chat for deeper follow-up (never auto-sends).
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		buildScoutCardCopy,
		buildScoutFollowup,
		claimScoutReward,
		classifyDigestSource,
		DIGEST_STAGES,
		digestStageIndex,
		extractDigestPoints,
		MAX_SCOUT_PICKS,
		scoutRewarded,
		scoutStatsOf,
		type DigestJobLike
	} from './digest-scout';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let job: DigestJobLike;
	export let owner = '';
	export let onAskSelected: ((prompt: string) => void) | undefined = undefined;

	let ready = false;
	let pickedIds: string[] = [];
	let lastJobId = '';
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: if (job?.id && job.id !== lastJobId) {
		lastJobId = job.id;
		pickedIds = [];
		paid = 0;
	}

	$: sourceInfo = classifyDigestSource(job);
	$: stageIdx = digestStageIndex(job.step, job.status);
	$: running = job.status === 'running';
	$: done = job.status === 'done';
	$: points = done ? extractDigestPoints(job.text || '') : [];
	$: picked = points.filter((p) => pickedIds.includes(p.id));
	$: rewarded = scoutRewarded($save, job.id);
	$: scoutStats = scoutStatsOf($save);
	$: heading = job.title || job.source || '';

	function pickTop() {
		if (pickedIds.length >= Math.min(MAX_SCOUT_PICKS, points.length)) {
			pickedIds = [];
		} else {
			pickedIds = points.slice(0, MAX_SCOUT_PICKS).map((p) => p.id);
		}
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function toggle(id: string) {
		if (pickedIds.includes(id)) {
			pickedIds = pickedIds.filter((x) => x !== id);
		} else if (pickedIds.length < MAX_SCOUT_PICKS) {
			pickedIds = [...pickedIds, id];
		} else {
			return;
		}
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function settle() {
		if (!done || !picked.length || rewarded || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimScoutReward(s, job.id, picked.length);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(18);
	}

	async function copyPicked() {
		const text = buildScoutCardCopy(heading, job.url, picked);
		if (!text) return;
		if (await copyToClipboard(text)) toast.success('已复制精选情报卡');
		else toast.error('复制失败');
	}

	function askPicked() {
		const prompt = buildScoutFollowup(heading, job.url, picked);
		if (prompt) onAskSelected?.(prompt);
	}
</script>

{#if ready && (running || (done && points.length > 0)) && !$offPlays.has('digest-scout')}
	<section class="plb not-prose halo-own-size" aria-label="情报拆包" data-halo-digest-scout={job.id}>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl(sourceInfo.icon)} alt="" />
			<div class="plb-text">
				<b>{running ? '情报破译中' : '情报拆包'}</b>
				<span class="plb-tag">{sourceInfo.label}</span>
				{#if scoutStats.runs > 0}
					<span class="plb-tag" data-halo-scout-stats>累计拆包 {scoutStats.runs} 篇 · 标星 {scoutStats.picks} 条</span>
				{/if}
			</div>
			{#if done && rewarded}
				<span class="plb-done" role="status" data-halo-scout-done>
					✓ 已拆包{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if done && picked.length > 0 && owner}
				<button type="button" class="plb-btn is-gold" data-halo-scout-claim on:click={settle}>
					收进档案
				</button>
			{/if}
			<button
				type="button"
				class="plb-btn"
				data-halo-scout-open-taste
				title="进星港我的眼光看拆包与审美统计"
				on:click={() => void launch('taste')}
			>
				我的眼光 ›
			</button>
			<PlayOff id="digest-scout" />
		</header>

		{#if running}
			<ol class="ds-stages" aria-label="破译阶段" data-halo-scout-stage={stageIdx}>
				{#each DIGEST_STAGES as st, i (st.key)}
					<li class="ds-stage {i < stageIdx ? 'is-done' : i === stageIdx ? 'is-now' : ''}">
						<span class="ds-dot">{i < stageIdx ? '✓' : i + 1}</span>
						<span>{st.label}</span>
					</li>
				{/each}
			</ol>
		{:else if done && points.length > 0}
			<div class="plb-row ds-note-row">
				<p class="plb-note plb-grow">挑 1–{MAX_SCOUT_PICKS} 条最值钱的干货标星，方便带去追问或复制精选（已选 {picked.length}/{MAX_SCOUT_PICKS}）：</p>
				<button type="button" class="plb-btn" data-halo-scout-top3 on:click={pickTop}>
					{picked.length >= Math.min(MAX_SCOUT_PICKS, points.length) ? '清空所选' : `挑前 ${Math.min(MAX_SCOUT_PICKS, points.length)} 条`}
				</button>
			</div>
			<div class="plb-list" role="group" aria-label="精选要点">
				{#each points as pt (pt.id)}
					{@const on = pickedIds.includes(pt.id)}
					<button
						type="button"
						class="plb-item ds-pt {on ? 'is-on' : ''}"
						aria-pressed={on}
						disabled={!on && pickedIds.length >= MAX_SCOUT_PICKS}
						data-halo-scout-point={pt.id}
						on:click={() => toggle(pt.id)}
					>
						<span class="ds-star">{on ? '★' : '☆'}</span>
						<span class="ds-text">{pt.text}</span>
					</button>
				{/each}
			</div>
			{#if picked.length > 0}
				<footer class="plb-row">
					<button type="button" class="plb-btn" data-halo-scout-copy on:click={copyPicked}>
						复制精选卡
					</button>
					{#if onAskSelected}
						<button type="button" class="plb-btn is-main" data-halo-scout-ask on:click={askPicked}>
							只拿这 {picked.length} 条去追问 →
						</button>
					{/if}
				</footer>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.ds-stages {
		display: flex;
		flex-wrap: wrap;
		gap: 4px 12px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.ds-stage {
		opacity: 0.5;
	}
	.ds-stage.is-now {
		font-weight: 700;
		opacity: 1;
	}
	.ds-stage.is-done {
		opacity: 0.8;
	}
	.ds-pt {
		flex-wrap: nowrap;
		align-items: flex-start;
	}
	.ds-pt:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.ds-pt.is-on {
		box-shadow: inset 0 0 0 1.5px #e0a100;
	}
	.ds-star {
		flex: none;
		color: #d99a00;
	}
	.ds-text {
		min-width: 0;
		overflow-wrap: anywhere;
	}
</style>
