<script lang="ts">
	// 协作台 · 出征沙盘体检 (PlanReview.svelte):
	// Static pre-flight check of a proposed team plan before approval. Highlights structural risks,
	// lets the user mark each item "✓ 放行" or "🔧 需补齐", fills the existing replan textarea
	// without auto-submitting or auto-approving, and grants a daily-capped pre-flight perk.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import {
		auditRewarded,
		auditTeamPlan,
		buildPlanReplanNote,
		claimAuditReward,
		type AuditChoice,
		type PlanAuditInput
	} from './plan-audit';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let auditInput: PlanAuditInput;
	export let editable = true;
	export let owner = '';
	export let onPrefillReplan: ((note: string) => void) | undefined = undefined;

	let ready = false;
	let expanded = false;
	let choices: Record<string, AuditChoice> = {};
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: report = auditTeamPlan(auditInput);
	$: rewarded = auditRewarded($save, auditInput.teamId);
	$: allJudged =
		report.findings.length === 0 ||
		report.findings.every((f) => choices[f.id] === 'ok' || choices[f.id] === 'fix');
	$: flaggedCount = report.findings.filter((f) => choices[f.id] === 'fix').length;
	$: replanNote = buildPlanReplanNote(report.findings, choices);

	function pick(id: string, choice: AuditChoice) {
		choices = {
			...choices,
			[id]: choices[id] === choice ? 'pending' : choice
		};
		setMuted($save.pref.mute === true);
		play(choice === 'fix' ? 'snap' : 'tap');
		buzz(14);
	}

	function settle() {
		if (!allJudged || rewarded || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimAuditReward(s, auditInput.teamId, report.findings.length, flaggedCount);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(20);
	}
</script>

{#if ready && auditInput.tasks.length > 0}
	<section
		class="pa-card not-prose halo-own-size"
		data-tone={report.tone}
		aria-label="出征沙盘体检"
		data-halo-plan-audit={auditInput.teamId}
	>
		<header class="pa-head">
			<img class="pa-icon" src={artUrl('icon-blueprint')} alt="" />
			<div class="pa-title">
				<div class="pa-top">
					<b>出征沙盘体检</b>
					<span class="pa-score" data-tone={report.tone} data-halo-audit-score>
						{report.score} 分 · {report.grade}
					</span>
					<span class="pa-sub">
						{report.findings.length > 0
							? `检出 ${report.findings.length} 项战前提示`
							: '结构均衡，无明显盲区'}
					</span>
				</div>
			</div>
			<div class="pa-acts">
				{#if rewarded}
					<span class="pa-done" role="status" data-halo-audit-done>
						✓ 已点兵{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if allJudged && owner}
					<button type="button" class="pa-claim" data-halo-audit-claim on:click={settle}>
						沙盘签字
					</button>
				{/if}
				{#if report.findings.length > 0}
					<button
						type="button"
						class="pa-btn"
						aria-expanded={expanded}
						data-halo-audit-toggle
						on:click={() => (expanded = !expanded)}
					>
						{expanded ? '收起提示' : '逐项检阅'}
					</button>
				{/if}
			</div>
		</header>

		{#if expanded && report.findings.length > 0}
			<ul class="pa-list">
				{#each report.findings as item (item.id)}
					{@const choice = choices[item.id] ?? 'pending'}
					<li class="pa-row" data-choice={choice} data-halo-audit-finding={item.id}>
						<div class="pa-row-info">
							<span class="pa-f-title">{item.badge} <b>{item.title}</b></span>
							<small>{item.detail}</small>
						</div>
						{#if editable}
							<div class="pa-judges" role="group" aria-label={`处理 ${item.title}`}>
								<button
									type="button"
									class="pa-j {choice === 'ok' ? 'is-ok' : ''}"
									aria-pressed={choice === 'ok'}
									data-halo-audit-ok={item.id}
									on:click={() => pick(item.id, 'ok')}>✓ 放行</button
								>
								<button
									type="button"
									class="pa-j {choice === 'fix' ? 'is-fix' : ''}"
									aria-pressed={choice === 'fix'}
									data-halo-audit-fix={item.id}
									on:click={() => pick(item.id, 'fix')}>🔧 需补齐</button
								>
							</div>
						{/if}
					</li>
				{/each}
			</ul>

			{#if editable && replanNote && onPrefillReplan}
				<footer class="pa-foot">
					<button
						type="button"
						class="pa-replan"
						data-halo-audit-prefill
						on:click={() => onPrefillReplan?.(replanNote)}
					>
						把 {flaggedCount} 项修改意见填入重规划框 →
					</button>
				</footer>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.pa-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.88), rgba(236, 253, 245, 0.78));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .pa-card {
		background: linear-gradient(135deg, rgba(55, 42, 88, 0.28), rgba(16, 185, 129, 0.1));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.11);
	}
	.pa-card[data-tone='alert'] {
		background: linear-gradient(135deg, rgba(254, 242, 242, 0.9), rgba(255, 251, 235, 0.88));
	}
	:global(.dark) .pa-card[data-tone='alert'] {
		background: linear-gradient(135deg, rgba(153, 27, 27, 0.22), rgba(146, 64, 14, 0.16));
	}
	.pa-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
	}
	.pa-icon {
		width: 26px;
		height: 26px;
		flex: none;
		object-fit: contain;
	}
	.pa-title {
		flex: 1;
		min-width: 170px;
	}
	.pa-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.pa-top b {
		font-size: 13px;
		font-weight: 800;
	}
	.pa-score {
		padding: 1px 7px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 800;
		background: rgba(16, 185, 129, 0.16);
		color: #047857;
	}
	:global(.dark) .pa-score {
		color: #6ee7b7;
	}
	.pa-score[data-tone='warn'] {
		background: rgba(245, 158, 11, 0.18);
		color: #b45309;
	}
	:global(.dark) .pa-score[data-tone='warn'] {
		color: #fcd34d;
	}
	.pa-score[data-tone='alert'] {
		background: rgba(239, 68, 68, 0.16);
		color: #b91c1c;
	}
	:global(.dark) .pa-score[data-tone='alert'] {
		color: #fca5a5;
	}
	.pa-sub {
		color: var(--color-gray-600, #4b5563);
		font-size: 11.5px;
	}
	:global(.dark) .pa-sub {
		color: var(--color-gray-300, #d1d5db);
	}
	.pa-acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.pa-btn {
		min-height: 28px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11.5px;
		font-weight: 700;
	}
	.pa-claim {
		min-height: 28px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.pa-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .pa-done {
		color: #5eead4;
	}
	.pa-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.pa-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.pa-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 7px 9px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.72);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.09);
	}
	:global(.dark) .pa-row {
		background: rgba(17, 24, 39, 0.45);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
	}
	.pa-row-info {
		display: flex;
		flex-direction: column;
		gap: 2px;
		flex: 1;
		min-width: 170px;
	}
	.pa-f-title {
		font-size: 12px;
	}
	.pa-row-info small {
		font-size: 11px;
		color: var(--color-gray-500, #6b7280);
	}
	.pa-judges {
		display: inline-flex;
		gap: 5px;
		flex: none;
	}
	.pa-j {
		min-height: 28px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11px;
		font-weight: 700;
	}
	.pa-j.is-ok {
		background: #10b981;
		color: #fff;
	}
	.pa-j.is-fix {
		background: #f59e0b;
		color: #2a1440;
	}
	.pa-foot {
		display: flex;
		justify-content: flex-end;
	}
	.pa-replan {
		min-height: 30px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #2a1440;
		color: #fff8e6;
		font-size: 11.5px;
		font-weight: 750;
	}
	:global(.dark) .pa-replan {
		background: #ffc83d;
		color: #2a1440;
	}
</style>
