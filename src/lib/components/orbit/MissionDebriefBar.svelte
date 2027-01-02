<script lang="ts">
	// 远征结案授勋台 (ConclusionPage.svelte):
	// Grades a finished team mission (S/A/B/C) with fact-backed badges, lets the user pick a
	// session MVP, copy a next-round follow-up checklist for unmet items, and claim debrief coins.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { goto } from '$app/navigation';
	import { leadNote } from '$lib/utils/prefill';
	import { artUrl } from './art';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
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

	/** to the lead of this team, in the box of 对负责人说 */
	function sendFollowups() {
		const text = buildDebriefFollowup(input.title || '', result.followups);
		if (!text) return;
		leadNote.set({ id: input.teamId, text });
		void goto(`/teams/${input.teamId}`);
	}
</script>

{#if ready && input?.teamId && !$offPlays.has('mission-debrief')}
	<section
		class="plb not-prose halo-own-size mb-4"
		aria-label="远征结案授勋台"
		data-halo-mission-debrief={result.grade}
	>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('feat-podium')} alt="" />
			<span class="plb-tag is-good" data-grade={result.grade}>{result.ready ? `${result.grade} 级` : '进行中'}</span>
			<div class="plb-text">
				<b>{result.headline}</b>
				<small>任务完成 {input.done}/{input.total}（{result.completionPct}%）</small>
			</div>
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-md-done>
					✓ 已授勋结案{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if result.ready && owner}
				<button type="button" class="plb-btn is-gold" data-halo-md-claim on:click={signoff}>
					签收结案授勋
				</button>
			{/if}
			<PlayOff id="mission-debrief" />
		</header>

		{#if result.badges.length}
			<div class="plb-row" aria-label="结案亮点">
				{#each result.badges as b (b.key)}
					<span class="plb-chip">{b.label}</span>
				{/each}
			</div>
		{/if}

		{#if result.ready && result.mvpCandidates.length}
			<div class="plb-row" role="group" aria-label="本场 MVP 选择">
				<span class="plb-note">本场 MVP（可选）：</span>
				{#each result.mvpCandidates as name (name)}
					<button
						type="button"
						class="plb-pick {pickedMvp === name ? 'is-on' : ''}"
						aria-pressed={pickedMvp === name}
						data-halo-md-mvp={name}
						on:click={() => pickMvp(name)}
					>
						{pickedMvp === name ? '' : ''}{name}
					</button>
				{/each}
			</div>
		{/if}

		{#if result.followups.length}
			<footer class="plb-row">
				<span class="plb-note">还有 {result.followups.length} 项未完全通过</span>
				<button type="button" class="plb-btn" data-halo-md-copy on:click={sendFollowups}>
					交给负责人补齐
				</button>
			</footer>
		{/if}
	</section>
{/if}
