<script lang="ts">
	// 剧本与配方打磨台 (StudioPrepPanel.svelte):
	// Shows live craft progress while Image/Video Studio prompt enhancement is running, then
	// lets the user rate whether the enhancement saved effort (accept / tweak / undo) for daily coins.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import {
		analyzePrepOutcome,
		analyzePrepProgress,
		claimPrepRating,
		prepRewarded,
		prepRunKey,
		type PrepRating,
		type PrepResultLike,
		type PrepStepLike
	} from './prep-polish';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let running = false;
	export let steps: PrepStepLike[] = [];
	export let crewText = '';
	export let result: PrepResultLike | null = null;
	export let model = '';
	export let owner = '';
	export let onUndo: (() => void) | null = null;

	let ready = false;
	let chosen: PrepRating | null = null;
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

	$: progress = analyzePrepProgress(steps);
	$: outcome = analyzePrepOutcome(result);
	$: runKey = prepRunKey(result, model);
	$: if (runKey !== lastKey) {
		lastKey = runKey;
		chosen = null;
		paid = 0;
	}
	$: rewarded = runKey ? prepRewarded($save, runKey) : false;

	function rate(next: PrepRating) {
		if (!owner || !runKey || running) return;
		chosen = next;
		if (!rewarded) {
			let earned = 0;
			change((s) => {
				earned = claimPrepRating(s, runKey, next);
			});
			paid = earned;
			setMuted($save.pref.mute === true);
			play(next === 'accept' && earned ? 'coin' : 'gem');
			buzz(16);
		} else {
			setMuted($save.pref.mute === true);
			play('tap');
		}
		if (next === 'undo' && onUndo) {
			onUndo();
		}
	}
</script>

{#if ready && (running || result)}
	<section
		class="pp-box not-prose halo-own-size"
		aria-label="剧本与配方打磨台"
		data-halo-prep-polish={running ? 'running' : 'done'}
	>
		<header class="pp-head">
			<img class="pp-icon" src={artUrl('icon-mix')} alt="" />
			<div class="pp-title">
				<b>{running ? '配方打磨台 · 工序进行中' : '配方打磨验收'}</b>
				<span class="pp-badge">{running ? `${progress.done}/${progress.total || 1}` : outcome.badge}</span>
				<small>
					{#if running}
						当前：{progress.activeLabel}{#if crewText} · {crewText}{/if}
					{:else}
						{outcome.summary}
					{/if}
				</small>
			</div>
			{#if !running && rewarded}
				<span class="pp-done" role="status" data-halo-pp-done>
					✓ 已评{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{/if}
		</header>

		{#if running}
			<div class="pp-track" aria-label="打磨进度">
				<span class="pp-fill" style:width={`${Math.max(8, progress.pct)}%`}></span>
			</div>
		{:else if result && owner}
			<div class="pp-acts" role="group" aria-label="评价本次增强">
				<button
					type="button"
					class="pp-btn {chosen === 'accept' ? 'is-on' : ''}"
					aria-pressed={chosen === 'accept'}
					data-halo-pp-rate="accept"
					on:click={() => rate('accept')}
				>
					👍 省心采纳
				</button>
				<button
					type="button"
					class="pp-btn {chosen === 'tweak' ? 'is-on' : ''}"
					aria-pressed={chosen === 'tweak'}
					data-halo-pp-rate="tweak"
					on:click={() => rate('tweak')}
				>
					✍️ 我再微调
				</button>
				<button
					type="button"
					class="pp-btn {chosen === 'undo' ? 'is-on' : ''}"
					aria-pressed={chosen === 'undo'}
					data-halo-pp-rate="undo"
					on:click={() => rate('undo')}
				>
					↩️ 还是原版好
				</button>
			</div>
		{/if}
	</section>
{/if}

<style>
	.pp-box {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin-top: 8px;
		padding: 9px 11px;
		border-radius: 12px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.92), rgba(243, 232, 255, 0.72));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .pp-box {
		background: linear-gradient(135deg, rgba(59, 7, 100, 0.3), rgba(30, 41, 59, 0.56));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.pp-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.pp-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.pp-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 7px;
		min-width: 0;
		flex: 1 1 180px;
	}
	.pp-title b {
		font-size: 12.5px;
		font-weight: 800;
		color: #2a1440;
	}
	:global(.dark) .pp-title b {
		color: #f5f3ff;
	}
	.pp-title small {
		flex: 1 0 100%;
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .pp-title small {
		color: #cbd5e1;
	}
	.pp-badge {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.36);
		color: #2a1440;
		font-size: 10.5px;
		font-weight: 800;
	}
	:global(.dark) .pp-badge {
		color: #fde68a;
	}
	.pp-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .pp-done {
		color: #5eead4;
	}
	.pp-done em {
		font-style: normal;
		color: #b45309;
	}
	.pp-track {
		height: 7px;
		border-radius: 999px;
		background: rgba(42, 20, 64, 0.1);
		overflow: hidden;
	}
	.pp-fill {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: linear-gradient(90deg, #a855f7, #ffc83d);
		transition: width 220ms ease;
	}
	.pp-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.pp-btn {
		min-height: 36px;
		padding: 0 10px;
		border-radius: 9px;
		border: 1px solid rgba(42, 20, 64, 0.16);
		background: rgba(255, 255, 255, 0.85);
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	:global(.dark) .pp-btn {
		background: rgba(30, 41, 59, 0.72);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.pp-btn.is-on {
		background: #ffc83d;
		border-color: #2a1440;
		color: #2a1440;
	}
</style>
