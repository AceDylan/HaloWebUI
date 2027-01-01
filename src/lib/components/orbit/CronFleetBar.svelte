<script lang="ts">
	// 定时任务 · 星际巡航仪表与故障巡检仪 (/workspace/schedules):
	// Read-only fleet health gauge, per-route reliability medals, 1-tap failure triage prompt
	// (copy or prefill chat — never auto-sends), and a once-daily captain patrol check-in.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { artUrl } from './art';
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

{#if ready && jobs.length > 0}
	<section
		class="cf-bar not-prose halo-own-size"
		data-tone={fleet.statusTone}
		aria-label="星际巡航仪表"
		data-halo-cron-fleet
	>
		<div class="cf-main">
			<img class="cf-icon" src={artUrl('bld-cargo-0')} alt="" />
			<div class="cf-info">
				<div class="cf-top">
					<b>定时航线巡检</b>
					<span class="cf-score" data-tone={fleet.statusTone} data-halo-cron-score>
						出勤 {fleet.healthScore}%
					</span>
					<span class="cf-meta">
						{fleet.statusText} · 累计准点 {fleet.totalRuns} 航次
					</span>
				</div>
				{#if fleet.topRoutes.length > 0}
					<div class="cf-medals">
						{#each fleet.topRoutes as r (r.id)}
							<span class="cf-chip" title={`${r.name}：${r.tierLabel}（已完成 ${r.completed} 次）`}>
								{r.tierIcon} <span>{r.name}</span><em>{r.completed}次</em>
							</span>
						{/each}
					</div>
				{/if}
			</div>

			<div class="cf-act">
				{#if checkedToday}
					<span class="cf-done" role="status" data-halo-cron-checked>
						✓ 今日已巡舱{#if paid}<em>+{paid} 星币</em>{:else if stats.days > 0}<small>（累计 {stats.days} 天）</small>{/if}
					</span>
				{:else}
					<button type="button" class="cf-btn-gold" data-halo-cron-checkin on:click={checkIn}>
						巡舱打卡
					</button>
				{/if}
			</div>
		</div>

		{#if fleet.alerts.length > 0}
			<div class="cf-alert" role="status" data-halo-cron-alerts>
				<div class="cf-alert-list">
					<b>⚠ {fleet.alerts.length} 条异常航线待排查：</b>
					{#each fleet.alerts.slice(0, 3) as a (a.id)}
						<span class="cf-alert-item">
							{a.name}{#if a.errorText}（{a.errorText.slice(0, 48)}{a.errorText.length > 48 ? '…' : ''}）{/if}
						</span>
					{/each}
				</div>
				<div class="cf-alert-btns">
					<button type="button" class="cf-btn" data-halo-cron-copy on:click={copyTriage}>
						📋 复制排查单
					</button>
					{#if onHandoff}
						<button
							type="button"
							class="cf-btn is-primary"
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
	.cf-bar {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.85), rgba(236, 253, 245, 0.78));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .cf-bar {
		background: linear-gradient(135deg, rgba(56, 42, 86, 0.25), rgba(16, 185, 129, 0.11));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.11);
	}
	.cf-bar[data-tone='alert'] {
		background: linear-gradient(135deg, rgba(254, 242, 242, 0.9), rgba(255, 251, 235, 0.88));
	}
	:global(.dark) .cf-bar[data-tone='alert'] {
		background: linear-gradient(135deg, rgba(153, 27, 27, 0.22), rgba(146, 64, 14, 0.16));
	}
	.cf-main {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
	}
	.cf-icon {
		width: 30px;
		height: 30px;
		flex: none;
		object-fit: contain;
	}
	.cf-info {
		display: flex;
		flex-direction: column;
		gap: 5px;
		min-width: 180px;
		flex: 1;
	}
	.cf-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.cf-top b {
		font-size: 13px;
		font-weight: 800;
	}
	.cf-score {
		padding: 1px 7px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 800;
		font-variant-numeric: tabular-nums;
		background: rgba(16, 185, 129, 0.16);
		color: #047857;
	}
	:global(.dark) .cf-score {
		color: #6ee7b7;
	}
	.cf-score[data-tone='alert'] {
		background: rgba(239, 68, 68, 0.16);
		color: #b91c1c;
	}
	:global(.dark) .cf-score[data-tone='alert'] {
		color: #fca5a5;
	}
	.cf-score[data-tone='warn'] {
		background: rgba(245, 158, 11, 0.16);
		color: #b45309;
	}
	.cf-meta {
		color: var(--color-gray-600, #4b5563);
		font-size: 11.5px;
	}
	:global(.dark) .cf-meta {
		color: var(--color-gray-300, #d1d5db);
	}
	.cf-medals {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.cf-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 210px;
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.72);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.1);
		font-size: 11px;
	}
	:global(.dark) .cf-chip {
		background: rgba(17, 24, 39, 0.45);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
	}
	.cf-chip span {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cf-chip em {
		flex: none;
		font-style: normal;
		font-weight: 700;
		opacity: 0.7;
	}
	.cf-act {
		flex: none;
	}
	.cf-btn-gold {
		min-height: 32px;
		padding: 2px 12px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 12px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.cf-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .cf-done {
		color: #5eead4;
	}
	.cf-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.cf-done small {
		font-weight: 500;
		opacity: 0.75;
	}
	.cf-alert {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-top: 8px;
		border-top: 1px dashed rgba(239, 68, 68, 0.3);
	}
	.cf-alert-list {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 4px 8px;
		min-width: 180px;
		flex: 1;
		font-size: 11.5px;
		color: #991b1b;
	}
	:global(.dark) .cf-alert-list {
		color: #fecaca;
	}
	.cf-alert-item {
		opacity: 0.9;
	}
	.cf-alert-btns {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.cf-btn {
		min-height: 28px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11.5px;
		font-weight: 700;
	}
	.cf-btn.is-primary {
		background: #2a1440;
		color: #fff8e6;
	}
	:global(.dark) .cf-btn.is-primary {
		background: #ffc83d;
		color: #2a1440;
	}
</style>
