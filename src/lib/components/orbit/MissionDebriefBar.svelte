<script lang="ts">
	// 远征结案授勋台 (ConclusionPage.svelte):
	// Grades a finished team mission (S/A/B/C) with fact-backed badges, lets the user pick a
	// session MVP, copy a next-round follow-up checklist for unmet items, and claim debrief coins.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import {
		buildDebriefFollowup,
		claimDebriefReward,
		debriefRewarded,
		evaluateMissionDebrief,
		type DebriefInput
	} from './mission-debrief';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let input: DebriefInput;
	export let owner = '';

	let ready = false;
	let pickedMvp = '';
	let lastTeamId = '';
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: if (input?.teamId !== lastTeamId) {
		lastTeamId = input?.teamId || '';
		pickedMvp = '';
		paid = 0;
	}

	$: result = evaluateMissionDebrief(input);
	$: rewarded = debriefRewarded($save, input.teamId);

	function pickMvp(name: string) {
		pickedMvp = pickedMvp === name ? '' : name;
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function signoff() {
		if (!owner || !input.teamId || !result.ready || rewarded) return;
		let earned = 0;
		change((s) => {
			earned = claimDebriefReward(s, input.teamId, result.grade, pickedMvp);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(result.grade === 'S' ? 'win' : earned ? 'coin' : 'level');
		buzz(20);
	}

	async function copyFollowups() {
		const text = buildDebriefFollowup(input.title || '', result.followups);
		if (!text) return;
		if (await copyToClipboard(text)) toast.success('已复制下轮跟进清单');
		else toast.error('复制失败');
	}
</script>

{#if ready && input?.teamId}
	<section
		class="md-box not-prose halo-own-size mb-4"
		aria-label="远征结案授勋台"
		data-halo-mission-debrief={result.grade}
	>
		<header class="md-head">
			<img class="md-icon" src={artUrl('feat-podium')} alt="" />
			<span class="md-grade" data-grade={result.grade}>{result.ready ? `${result.grade} 级` : '进行中'}</span>
			<div class="md-title">
				<b>{result.headline}</b>
				<small>任务完成 {input.done}/{input.total}（{result.completionPct}%）</small>
			</div>
			{#if rewarded}
				<span class="md-done" role="status" data-halo-md-done>
					✓ 已授勋结案{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if result.ready && owner}
				<button type="button" class="md-claim" data-halo-md-claim on:click={signoff}>
					签收结案授勋
				</button>
			{/if}
		</header>

		{#if result.badges.length}
			<div class="md-badges" aria-label="结案亮点">
				{#each result.badges as b (b.key)}
					<span class="md-badge">★ {b.label}</span>
				{/each}
			</div>
		{/if}

		{#if result.ready && result.mvpCandidates.length}
			<div class="md-mvp" role="group" aria-label="本场 MVP 选择">
				<span class="md-label">本场 MVP（可选）：</span>
				{#each result.mvpCandidates as name (name)}
					<button
						type="button"
						class="md-chip {pickedMvp === name ? 'is-on' : ''}"
						aria-pressed={pickedMvp === name}
						data-halo-md-mvp={name}
						on:click={() => pickMvp(name)}
					>
						{pickedMvp === name ? '🏆 ' : ''}{name}
					</button>
				{/each}
			</div>
		{/if}

		{#if result.followups.length}
			<footer class="md-foot">
				<span class="md-warn">还有 {result.followups.length} 项未完全通过</span>
				<button type="button" class="md-copy" data-halo-md-copy on:click={copyFollowups}>
					📋 复制下轮跟进清单
				</button>
			</footer>
		{/if}
	</section>
{/if}

<style>
	.md-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 12px 14px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.94), rgba(243, 232, 255, 0.78));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.16);
		font-size: 12px;
	}
	:global(.dark) .md-box {
		background: linear-gradient(135deg, rgba(59, 7, 100, 0.34), rgba(30, 41, 59, 0.6));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.md-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 9px;
	}
	.md-icon {
		width: 30px;
		height: 30px;
		flex: none;
		object-fit: contain;
	}
	.md-grade {
		padding: 3px 9px;
		border-radius: 10px;
		font-size: 13px;
		font-weight: 900;
		background: #ffc83d;
		color: #2a1440;
		border: 1.5px solid #2a1440;
	}
	.md-grade[data-grade='S'] {
		background: #fbbf24;
	}
	.md-grade[data-grade='A'] {
		background: #34d399;
	}
	.md-grade[data-grade='B'] {
		background: #93c5fd;
	}
	.md-grade[data-grade='C'] {
		background: #fca5a5;
	}
	.md-title {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1 1 180px;
	}
	.md-title b {
		font-size: 13px;
		font-weight: 900;
		color: #2a1440;
	}
	:global(.dark) .md-title b {
		color: #f5f3ff;
	}
	.md-title small {
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .md-title small {
		color: #cbd5e1;
	}
	.md-claim,
	.md-chip,
	.md-copy {
		min-height: 36px;
		padding: 0 11px;
		border-radius: 10px;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	.md-claim {
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
	}
	.md-done {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .md-done {
		color: #5eead4;
	}
	.md-done em {
		font-style: normal;
		color: #b45309;
	}
	.md-badges {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.md-badge {
		padding: 2px 8px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.78);
		color: #2a1440;
		font-size: 11px;
		font-weight: 800;
	}
	:global(.dark) .md-badge {
		background: rgba(15, 23, 42, 0.55);
		color: #fde68a;
	}
	.md-mvp {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.md-label {
		font-size: 11.5px;
		color: #4b5563;
	}
	:global(.dark) .md-label {
		color: #cbd5e1;
	}
	.md-chip {
		background: rgba(255, 255, 255, 0.8);
		border: 1px solid rgba(42, 20, 64, 0.16);
		color: #2a1440;
	}
	:global(.dark) .md-chip {
		background: rgba(30, 41, 59, 0.72);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.md-chip.is-on {
		background: #2a1440;
		border-color: #2a1440;
		color: #ffc83d;
	}
	.md-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding-top: 4px;
		border-top: 1px dashed rgba(42, 20, 64, 0.16);
	}
	.md-warn {
		font-weight: 700;
		color: #b45309;
	}
	:global(.dark) .md-warn {
		color: #fcd34d;
	}
	.md-copy {
		background: #2a1440;
		border: none;
		color: #fff8e6;
	}
	:global(.dark) .md-copy {
		background: #ffc83d;
		color: #2a1440;
	}
</style>
