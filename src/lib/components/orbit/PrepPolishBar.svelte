<script lang="ts">
	// 剧本与配方打磨台 (StudioPrepPanel.svelte):
	// Shows live craft progress while Image/Video Studio prompt enhancement is running, then
	// lets the user rate whether the enhancement saved effort (accept / tweak / undo) for daily coins.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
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

{#if ready && (running || result) && !$offPlays.has('prep-polish')}
	<section
		class="plb not-prose halo-own-size"
		aria-label="剧本与配方打磨台"
		data-halo-prep-polish={running ? 'running' : 'done'}
	>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-mix')} alt="" />
			<div class="plb-text">
				<b>{running ? '配方打磨台 · 工序进行中' : '配方打磨验收'}</b>
				<span class="plb-tag">{running ? `${progress.done}/${progress.total || 1}` : outcome.badge}</span>
				<small>
					{#if running}
						当前：{progress.activeLabel}{#if crewText} · {crewText}{/if}
					{:else}
						{outcome.summary}
					{/if}
				</small>
			</div>
			{#if !running && rewarded}
				<span class="plb-done" role="status" data-halo-pp-done>
					✓ 已评{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{/if}
			<button
				type="button"
				class="plb-btn"
				data-halo-pp-open-alchemy
				title="进星港灵感炼金自由混搭提示词配方"
				on:click={() => void launch('alchemy')}
			>
				灵感炼金 ›
			</button>
			<PlayOff id="prep-polish" />
		</header>

		{#if running}
			<div class="plb-meter" aria-label="打磨进度">
				<span style:width={`${Math.max(8, progress.pct)}%`}></span>
			</div>
		{:else if result && owner}
			<div class="plb-row" role="group" aria-label="评价本次增强">
				<button
					type="button"
					class="plb-pick {chosen === 'accept' ? 'is-on' : ''}"
					aria-pressed={chosen === 'accept'}
					data-halo-pp-rate="accept"
					on:click={() => rate('accept')}
				>
					省心采纳
				</button>
				<button
					type="button"
					class="plb-pick {chosen === 'tweak' ? 'is-on' : ''}"
					aria-pressed={chosen === 'tweak'}
					data-halo-pp-rate="tweak"
					on:click={() => rate('tweak')}
				>
					我再微调
				</button>
				<button
					type="button"
					class="plb-pick {chosen === 'undo' ? 'is-on' : ''}"
					aria-pressed={chosen === 'undo'}
					data-halo-pp-rate="undo"
					on:click={() => rate('undo')}
				>
					还是原版好
				</button>
			</div>
		{/if}
	</section>
{/if}
