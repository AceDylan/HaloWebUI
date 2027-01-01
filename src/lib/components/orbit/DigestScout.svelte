<script lang="ts">
	// 链接要点 · 情报拆包雷达与精选收获卡 (LinkDigest.svelte):
	// Shows a 4-stage live signal decoder while fetching/summarizing a URL or video, then lets the
	// user pick 1-3 standout takeaways to claim coins, copy a compact summary card, or take only the
	// chosen points straight into chat for deeper follow-up (never auto-sends).
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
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
	$: heading = job.title || job.source || '';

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

{#if ready && (running || (done && points.length > 0))}
	<section class="ds-box not-prose halo-own-size" aria-label="情报拆包" data-halo-digest-scout={job.id}>
		<header class="ds-head">
			<img class="ds-icon" src={artUrl(sourceInfo.icon)} alt="" />
			<div class="ds-title">
				<b>{running ? '情报破译中' : '情报拆包'}</b>
				<span class="ds-kind">{sourceInfo.label}</span>
			</div>
			{#if done && rewarded}
				<span class="ds-done" role="status" data-halo-scout-done>
					✓ 已拆包{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if done && picked.length > 0 && owner}
				<button type="button" class="ds-claim" data-halo-scout-claim on:click={settle}>
					收进档案
				</button>
			{/if}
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
			<p class="ds-hint">挑 1–{MAX_SCOUT_PICKS} 条最值钱的干货标星，方便带去追问或复制精选（已选 {picked.length}/{MAX_SCOUT_PICKS}）：</p>
			<div class="ds-points" role="group" aria-label="精选要点">
				{#each points as pt (pt.id)}
					{@const on = pickedIds.includes(pt.id)}
					<button
						type="button"
						class="ds-pt {on ? 'is-on' : ''}"
						aria-pressed={on}
						disabled={!on && pickedIds.length >= MAX_SCOUT_PICKS}
						data-halo-scout-point={pt.id}
						on:click={() => toggle(pt.id)}
					>
						<span class="ds-star">{on ? '★' : '☆'}</span>
						<span>{pt.text}</span>
					</button>
				{/each}
			</div>
			{#if picked.length > 0}
				<footer class="ds-acts">
					<button type="button" class="ds-btn" data-halo-scout-copy on:click={copyPicked}>
						📋 复制精选卡
					</button>
					{#if onAskSelected}
						<button type="button" class="ds-btn is-primary" data-halo-scout-ask on:click={askPicked}>
							只拿这 {picked.length} 条去追问 →
						</button>
					{/if}
				</footer>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.ds-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 10px;
		padding: 10px 12px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.85), rgba(239, 246, 255, 0.85));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .ds-box {
		background: linear-gradient(135deg, rgba(30, 58, 138, 0.2), rgba(76, 29, 149, 0.15));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.11);
	}
	.ds-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.ds-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.ds-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		flex: 1;
		min-width: 140px;
	}
	.ds-title b {
		font-size: 13px;
		font-weight: 800;
	}
	.ds-kind {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(59, 130, 246, 0.13);
		color: #1d4ed8;
		font-size: 11px;
		font-weight: 700;
	}
	:global(.dark) .ds-kind {
		color: #93c5fd;
	}
	.ds-claim {
		min-height: 30px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.ds-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .ds-done {
		color: #5eead4;
	}
	.ds-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.ds-stages {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(96px, 1fr));
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.ds-stage {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 5px 8px;
		border-radius: 9px;
		background: rgba(120, 130, 160, 0.1);
		font-size: 11.5px;
		opacity: 0.6;
	}
	.ds-stage.is-done {
		opacity: 0.9;
		background: rgba(16, 185, 129, 0.14);
		color: #047857;
	}
	:global(.dark) .ds-stage.is-done {
		color: #6ee7b7;
	}
	.ds-stage.is-now {
		opacity: 1;
		background: rgba(255, 200, 61, 0.28);
		font-weight: 750;
	}
	.ds-dot {
		display: grid;
		place-items: center;
		width: 18px;
		height: 18px;
		flex: none;
		border-radius: 50%;
		background: rgba(42, 20, 64, 0.15);
		font-size: 10.5px;
		font-weight: 800;
	}
	.ds-hint {
		margin: 0;
		font-size: 11.5px;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .ds-hint {
		color: var(--color-gray-300, #d1d5db);
	}
	.ds-points {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
		gap: 6px;
	}
	.ds-pt {
		display: flex;
		align-items: flex-start;
		gap: 6px;
		padding: 7px 9px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.72);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.1);
		text-align: left;
		font-size: 11.5px;
		line-height: 1.4;
		transition: background 0.14s ease;
	}
	:global(.dark) .ds-pt {
		background: rgba(17, 24, 39, 0.45);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
	}
	.ds-pt.is-on {
		background: rgba(255, 200, 61, 0.28);
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	:global(.dark) .ds-pt.is-on {
		box-shadow: inset 0 0 0 1.5px #ffc83d;
	}
	.ds-pt:disabled {
		opacity: 0.45;
	}
	.ds-star {
		flex: none;
		color: #d97706;
		font-size: 13px;
	}
	.ds-acts {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 6px;
	}
	.ds-btn {
		min-height: 30px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11.5px;
		font-weight: 700;
	}
	.ds-btn.is-primary {
		background: #2a1440;
		color: #fff8e6;
	}
	:global(.dark) .ds-btn.is-primary {
		background: #ffc83d;
		color: #2a1440;
	}
</style>
