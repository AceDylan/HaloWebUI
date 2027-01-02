<script lang="ts">
	// 定时任务 · 星际巡航仪表与故障巡检仪 (/workspace/schedules):
	// Read-only fleet health gauge, per-route reliability medals, 1-tap failure triage prompt
	// (copy or prefill chat — never auto-sends), and a once-daily captain patrol check-in.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		analyzeCronFleet,
		buildCronTriagePrompt,
		claimPatrolReward,
		patrolCheckedToday,
		patrolStatsOf,
		type CronJobLike
	} from './cron-fleet';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let jobs: CronJobLike[] = [];
	export let owner = '';
	export let onHandoff: ((prompt: string) => void) | undefined = undefined;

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

	$: fleet = analyzeCronFleet(jobs);
	$: checkedToday = patrolCheckedToday($save);
	$: stats = patrolStatsOf($save);
	$: triagePrompt = buildCronTriagePrompt(fleet.alerts);

	function checkIn() {
		if (checkedToday || !owner || fleet.total === 0) return;
		let earned = 0;
		change((s) => {
			earned = claimPatrolReward(s, fleet);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(20);
	}

	async function copyTriage() {
		if (!triagePrompt) return;
		if (await copyToClipboard(triagePrompt)) toast.success('已复制故障排查单');
		else toast.error('复制失败，请手动选中');
	}
</script>

{#if ready && jobs.length > 0 && !$offPlays.has('cron-fleet')}
	<section
		class="plb not-prose halo-own-size"
		data-tone={fleet.statusTone}
		aria-label="星际巡航仪表"
		data-halo-cron-fleet
	>
		<div class="plb-head">
			<img class="plb-icon" src={artUrl('bld-cargo-0')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>定时航线巡检</b>
					<span class="plb-tag {fleet.alerts.length ? 'is-bad' : 'is-good'}" data-halo-cron-score>
						出勤 {fleet.healthScore}%
					</span>
					<span class="plb-note">
						{fleet.statusText} · 累计准点 {fleet.totalRuns} 航次
					</span>
				</div>
			</div>

			<div class="plb-row">
				{#if checkedToday}
					<span class="plb-done" role="status" data-halo-cron-checked>
						✓ 今日已巡舱{#if paid}<em>+{paid} 星币</em>{:else if stats.days > 0}<small>（累计 {stats.days} 天）</small>{/if}
					</span>
				{:else}
					<button type="button" class="plb-btn is-gold" data-halo-cron-checkin on:click={checkIn}>
						巡舱打卡
					</button>
				{/if}
			</div>
		</div>

		{#if fleet.topRoutes.length > 0}
			<div class="plb-row" data-halo-cron-top>
				{#each fleet.topRoutes as r (r.id)}
					<span class="plb-chip cf-route" title={`${r.name}：${r.tierLabel}（已完成 ${r.completed} 次）`}>
						<img src={artUrl('icon-trophy')} alt="" /><span>{r.name}</span><em>{r.completed} 次</em>
					</span>
				{/each}
			</div>
		{/if}

		{#if fleet.alerts.length > 0}
			<div class="plb-item" role="status" data-halo-cron-alerts>
				<div class="plb-grow">
					<b>{fleet.alerts.length} 条异常航线待排查：</b>
					{#each fleet.alerts.slice(0, 3) as a (a.id)}
						<span class="cf-alert-item">
							{a.name}{#if a.errorText}（{a.errorText.slice(0, 48)}{a.errorText.length > 48 ? '…' : ''}）{/if}
						</span>
					{/each}
				</div>
				<div class="plb-row">
					<button type="button" class="plb-btn" data-halo-cron-copy on:click={copyTriage}>
						复制排查单
					</button>
					{#if onHandoff}
						<button
							type="button"
							class="plb-btn is-main"
							data-halo-cron-handoff
							on:click={() => onHandoff?.(triagePrompt)}
						>
							带给 Hermes 体检 →
						</button>
					{/if}
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	/* a job's name can be a whole sentence: one line of it is enough here */
	.cf-route span {
		max-width: 11em;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cf-route em {
		flex: none;
		font-style: normal;
		font-variant-numeric: tabular-nums;
		opacity: 0.75;
	}
</style>
