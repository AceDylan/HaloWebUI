<script lang="ts">
	// 星际无线电对讲舱 (LiveVoice.svelte — #387):
	// Displays live radio band & 5-bar discrete signal telemetry (zero infinite CSS animations),
	// tracks turns and dispatched Hermes jobs, and lets the user copy a call summary & sign off.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		buildRadioSummary,
		claimRadioReward,
		formatRadioDuration,
		radioBandOf,
		radioRewarded,
		signalBarsOf,
		type RadioStatus
	} from './radio-deck';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let sessionKey = '';
	export let status: RadioStatus = 'connecting';
	export let muted = false;
	export let active = false;
	export let level = 0;
	export let elapsedSec = 0;
	export let userLines = 0;
	export let assistantLines = 0;
	export let jobsTotal = 0;
	export let jobsDone = 0;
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

	$: band = radioBandOf(status, muted);
	$: bars = signalBarsOf(level, muted, active);
	$: turns = Math.max(userLines, assistantLines);
	$: key = sessionKey || `radio-${turns}-${jobsTotal}`;
	$: rewarded = radioRewarded($save, key);
	$: canWrap = turns > 0 || jobsTotal > 0;

	function signoff() {
		if (!owner || !canWrap || rewarded) return;
		let earned = 0;
		change((s) => {
			earned = claimRadioReward(s, key, turns, jobsTotal);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}

	async function copyLog() {
		const text = buildRadioSummary({ elapsedSec, userLines, assistantLines, jobsTotal, jobsDone });
		if (await copyToClipboard(text)) toast.success('已复制无线电通联纪要');
		else toast.error('复制失败');
	}
</script>

{#if ready && !$offPlays.has('radio-deck')}
	<section
		class="plb not-prose halo-own-size"
		aria-label="星际无线电对讲舱"
		data-halo-radio-deck={band.code}
	>
		<div class="plb-head">
			<img class="plb-icon" src={artUrl('icon-mic')} alt="" />
			<span class="plb-tag" data-tone={band.tone}>{band.code}</span>
			<div class="plb-text">
				<b>{band.label}</b>
				<small>
					{formatRadioDuration(elapsedSec)} · {turns} 轮往来{#if jobsTotal > 0} · 派活 {jobsDone}/{jobsTotal}{/if}
				</small>
			</div>
			<div class="rd-bars" aria-label={`信号强度 ${bars}/5`} data-halo-rd-bars={bars}>
				{#each [1, 2, 3, 4, 5] as n (n)}
					<span class="rd-bar {n <= bars ? 'is-lit' : ''}" style:height={`${6 + n * 3}px`}></span>
				{/each}
			</div>
			<PlayOff id="radio-deck" />
		</div>

		{#if canWrap}
			<div class="plb-row">
				<button type="button" class="plb-btn" data-halo-rd-copy on:click={copyLog}>
					复制通联纪要
				</button>
				{#if rewarded}
					<span class="plb-done" role="status" data-halo-rd-done>
						✓ 已签收日志{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if owner}
					<button type="button" class="plb-btn is-gold" data-halo-rd-claim on:click={signoff}>
						签收通联日志
					</button>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.rd-bars {
		display: flex;
		flex: none;
		align-items: flex-end;
		gap: 3px;
	}
	.rd-bar {
		width: 4px;
		border-radius: 2px;
		background: rgba(128, 120, 150, 0.28);
	}
	.rd-bar.is-lit {
		background: #2f9fe0;
	}
</style>
