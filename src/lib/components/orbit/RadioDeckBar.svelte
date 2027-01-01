<script lang="ts">
	// 星际无线电对讲舱 (LiveVoice.svelte — #387):
	// Displays live radio band & 5-bar discrete signal telemetry (zero infinite CSS animations),
	// tracks turns and dispatched Hermes jobs, and lets the user copy a call summary & sign off.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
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

{#if ready}
	<section
		class="rd-box not-prose halo-own-size"
		aria-label="星际无线电对讲舱"
		data-halo-radio-deck={band.code}
	>
		<div class="rd-top">
			<img class="rd-icon" src={artUrl('icon-mic')} alt="" />
			<span class="rd-code" data-tone={band.tone}>{band.code}</span>
			<div class="rd-info">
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
		</div>

		{#if canWrap}
			<div class="rd-acts">
				<button type="button" class="rd-btn" data-halo-rd-copy on:click={copyLog}>
					📋 复制通联纪要
				</button>
				{#if rewarded}
					<span class="rd-done" role="status" data-halo-rd-done>
						✓ 已签收日志{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if owner}
					<button type="button" class="rd-claim" data-halo-rd-claim on:click={signoff}>
						签收通联日志
					</button>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.rd-box {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 0 16px 8px;
		padding: 8px 11px;
		border-radius: 12px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.9), rgba(224, 242, 254, 0.72));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 11.5px;
	}
	:global(.dark) .rd-box {
		background: linear-gradient(135deg, rgba(30, 41, 59, 0.76), rgba(49, 46, 129, 0.36));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.rd-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.rd-icon {
		width: 22px;
		height: 22px;
		flex: none;
		object-fit: contain;
	}
	.rd-code {
		padding: 2px 7px;
		border-radius: 8px;
		font-family: ui-monospace, monospace;
		font-size: 11px;
		font-weight: 800;
		background: rgba(42, 20, 64, 0.12);
		color: #2a1440;
	}
	.rd-code[data-tone='live'] {
		background: rgba(14, 165, 233, 0.2);
		color: #0369a1;
	}
	.rd-code[data-tone='speak'] {
		background: rgba(168, 85, 247, 0.2);
		color: #6b21a8;
	}
	.rd-code[data-tone='wait'] {
		background: rgba(245, 158, 11, 0.22);
		color: #92400e;
	}
	:global(.dark) .rd-code {
		color: #e5e7eb;
	}
	:global(.dark) .rd-code[data-tone='live'] {
		color: #7dd3fc;
	}
	:global(.dark) .rd-code[data-tone='speak'] {
		color: #d8b4fe;
	}
	:global(.dark) .rd-code[data-tone='wait'] {
		color: #fcd34d;
	}
	.rd-info {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1 1 140px;
	}
	.rd-info b {
		font-size: 12px;
		font-weight: 800;
		color: #2a1440;
	}
	:global(.dark) .rd-info b {
		color: #f5f3ff;
	}
	.rd-info small {
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .rd-info small {
		color: #cbd5e1;
	}
	.rd-bars {
		display: inline-flex;
		align-items: flex-end;
		gap: 3px;
		height: 22px;
	}
	.rd-bar {
		width: 4px;
		border-radius: 2px;
		background: rgba(42, 20, 64, 0.16);
	}
	:global(.dark) .rd-bar {
		background: rgba(255, 255, 255, 0.16);
	}
	.rd-bar.is-lit {
		background: #0ea5e9;
	}
	.rd-acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.rd-btn,
	.rd-claim {
		min-height: 36px;
		padding: 0 10px;
		border-radius: 9px;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	.rd-btn {
		background: rgba(255, 255, 255, 0.85);
		border: 1px solid rgba(42, 20, 64, 0.16);
		color: #2a1440;
	}
	:global(.dark) .rd-btn {
		background: rgba(30, 41, 59, 0.72);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.rd-claim {
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
	}
	.rd-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .rd-done {
		color: #5eead4;
	}
	.rd-done em {
		font-style: normal;
		color: #b45309;
	}
</style>
