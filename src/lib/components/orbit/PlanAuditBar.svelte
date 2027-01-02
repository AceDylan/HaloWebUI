<script lang="ts">
	// 协作台 · 出征沙盘体检 (PlanReview.svelte):
	// Static pre-flight check of a proposed team plan before approval. Highlights structural risks,
	// lets the user mark each item 放行 or 需补齐, fills the existing replan textarea
	// without auto-submitting or auto-approving, and grants a daily-capped pre-flight perk.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		auditProgressOf,
		auditRankOf,
		auditRewarded,
		auditSeverityCounts,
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
	$: sev = auditSeverityCounts(report.findings);
	$: progress = auditProgressOf(report.findings, choices);
	$: rank = auditRankOf($save);
	$: rewarded = auditRewarded($save, auditInput.teamId);
	$: allJudged = progress.allJudged;
	$: flaggedCount = progress.fix;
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

	function flagAllHigh() {
		const next = { ...choices };
		let changed = 0;
		for (const item of report.findings) {
			if (item.severity === 'high' && (next[item.id] ?? 'pending') === 'pending') {
				next[item.id] = 'fix';
				changed++;
			}
		}
		if (!changed) return;
		choices = next;
		setMuted($save.pref.mute === true);
		play('snap');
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

{#if ready && auditInput.tasks.length > 0 && !$offPlays.has('plan-audit')}
	<section
		class="plb not-prose halo-own-size"
		data-tone={report.tone}
		aria-label="出征沙盘体检"
		data-halo-plan-audit={auditInput.teamId}
	>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-blueprint')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>出征沙盘体检</b>
					<span class="plb-tag {report.tone === 'good' ? 'is-good' : report.tone === 'warn' ? 'is-warn' : 'is-bad'}" data-tone={report.tone} data-halo-audit-score>
						{report.score} 分 · {report.grade}
					</span>
					{#if sev.high > 0}
						<span class="plb-chip is-bad" data-halo-audit-high>{sev.high} 高危</span>
					{/if}
					{#if rank.runs > 0}
						<span class="plb-chip" data-halo-audit-rank>{rank.title}</span>
					{/if}
					<span class="plb-note">
						{report.findings.length > 0
							? `检出 ${report.findings.length} 项战前提示`
							: '结构均衡，无明显盲区'}
					</span>
				</div>
			</div>
			<div class="plb-row">
				{#if rewarded}
					<span class="plb-done" role="status" data-halo-audit-done>
						✓ 已点兵{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if allJudged && owner}
					<button type="button" class="plb-btn is-gold" data-halo-audit-claim on:click={settle}>
						沙盘签字
					</button>
				{/if}
				{#if report.findings.length > 0}
					<button
						type="button"
						class="plb-btn"
						aria-expanded={expanded}
						data-halo-audit-toggle
						on:click={() => (expanded = !expanded)}
					>
						{expanded ? '收起提示' : '逐项检阅'}
					</button>
				{/if}
				<button
					type="button"
					class="plb-btn"
					data-halo-audit-open-gate
					title="进星港星门讨伐看看本次协作任务的星门进度"
					on:click={() => void launch('gate')}
				>
					星门讨伐 ›
				</button>
			</div>
			<PlayOff id="plan-audit" />
		</header>

		{#if expanded && report.findings.length > 0}
			<div class="plb-row" data-halo-audit-bar>
				<span class="plb-chip" data-halo-audit-progress>
					已审 {progress.judged}/{progress.total}{#if progress.fix > 0} · {progress.fix} 需补齐{/if}
				</span>
				{#if editable && progress.highUnresolved > 0}
					<button
						type="button"
						class="plb-btn"
						data-halo-audit-flag-high
						on:click={flagAllHigh}
					>
						高危项标为需补齐（{progress.highUnresolved}）
					</button>
				{/if}
			</div>
			<ul class="plb-list">
				{#each report.findings as item (item.id)}
					{@const choice = choices[item.id] ?? 'pending'}
					<li class="plb-item" data-choice={choice} data-halo-audit-finding={item.id}>
						<div class="plb-grow">
							<span><i class="plb-dot is-{item.severity}"></i> <b>{item.title}</b></span>
							<small>{item.detail}</small>
						</div>
						{#if editable}
							<div class="plb-row" role="group" aria-label={`处理 ${item.title}`}>
								<button
									type="button"
									class="plb-pick {choice === 'ok' ? 'is-good' : ''}"
									aria-pressed={choice === 'ok'}
									data-halo-audit-ok={item.id}
									on:click={() => pick(item.id, 'ok')}>✓ 放行</button
								>
								<button
									type="button"
									class="plb-pick {choice === 'fix' ? 'is-bad' : ''}"
									aria-pressed={choice === 'fix'}
									data-halo-audit-fix={item.id}
									on:click={() => pick(item.id, 'fix')}>需补齐</button
								>
							</div>
						{/if}
					</li>
				{/each}
			</ul>

			{#if editable && replanNote && onPrefillReplan}
				<footer class="plb-row">
					<button
						type="button"
						class="plb-btn"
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
