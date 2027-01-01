<script lang="ts">
	// 视频工作台 · 片场场记板与预埋审片单 (VideoTaskCard.svelte):
	// Gives a live video render a playful director's clapperboard, lets the user plant 1-4 QA
	// watchpoints while waiting, and converts them into a check-off list once the video finishes
	// (copying flagged issues into a crisp revision brief — never auto-sends).
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		addCustomCheck,
		buildClapperRevision,
		claimClapperReward,
		CLAPPER_PRESETS,
		clapperRewarded,
		clapperStageOf,
		clapperTaskKey,
		loadClapperChecks,
		MAX_DIRECTOR_CHECKS,
		saveClapperChecks,
		togglePresetCheck,
		type CheckVerdict,
		type DirectorCheck,
		type VideoTaskLike
	} from './video-clapper';

	export let task: VideoTaskLike;
	export let live = false;
	export let owner = '';

	let ready = false;
	let checks: DirectorCheck[] = [];
	let customText = '';
	let loadedKey = '';
	let paid = 0;

	$: key = clapperTaskKey(task.chatId, task.round ?? 0);
	$: stage = clapperStageOf(task);
	$: isDone = task.state === 'done';

	function hydrate(k: string) {
		if (!k || k === loadedKey) return;
		loadedKey = k;
		checks = loadClapperChecks(k);
		paid = 0;
	}

	onMount(() => {
		hydrate(key);
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: hydrate(key);
	$: rewarded = clapperRewarded($save, key);
	$: allJudged = checks.length > 0 && checks.every((c) => c.verdict !== 'pending');
	$: revisionText = buildClapperRevision(task.title || '', checks);
	$: shouldShow = live || (isDone && checks.length > 0);

	function togglePreset(preset: (typeof CLAPPER_PRESETS)[number]) {
		checks = togglePresetCheck(checks, preset);
		saveClapperChecks(key, checks);
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function addCustom() {
		const next = addCustomCheck(checks, customText);
		if (next.length !== checks.length) {
			checks = next;
			customText = '';
			saveClapperChecks(key, checks);
			setMuted($save.pref.mute === true);
			play('tap');
		}
	}

	function judge(id: string, verdict: CheckVerdict) {
		checks = checks.map((c) => (c.id === id ? { ...c, verdict: c.verdict === verdict ? 'pending' : verdict } : c));
		saveClapperChecks(key, checks);
		setMuted($save.pref.mute === true);
		play(verdict === 'fix' ? 'snap' : 'tap');
		buzz(14);
	}

	function settle() {
		if (!isDone || !allJudged || rewarded || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimClapperReward(s, key, checks);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(20);
	}

	async function copyRevision() {
		if (!revisionText) return;
		if (await copyToClipboard(revisionText)) toast.success('已复制验片返工意见，可贴进「再改一版」');
		else toast.error('复制失败，请手动选中');
	}
</script>

{#if ready && shouldShow}
	<section class="plb not-prose halo-own-size" aria-label="片场场记板" data-halo-video-clapper={key}>
		<header class="plb-head">
			<img class="plb-icon" src={stage.pilotIdx >= 0 ? artUrl(`pilot-${stage.pilotIdx}`) : artUrl('feat-film')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<span class="plb-tag">{stage.take}</span>
					<b>{stage.sceneLabel}</b>
				</div>
				<small>{stage.slateNote}</small>
			</div>
			{#if isDone && rewarded}
				<span class="plb-done" role="status" data-halo-clapper-done>
					✓ 已验片{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if isDone && allJudged && owner}
				<button type="button" class="plb-btn is-gold" data-halo-clapper-claim on:click={settle}>
					杀青打卡
				</button>
			{/if}
		</header>

		{#if live}
			<div class="plb-list">
				<span class="plb-note">预埋审片关注点（{checks.length}/{MAX_DIRECTOR_CHECKS}）：</span>
				<div class="plb-row" role="group" aria-label="选择审片关注点">
					{#each CLAPPER_PRESETS as preset (preset.id)}
						{@const on = checks.some((c) => c.id === preset.id)}
						<button
							type="button"
							class="plb-pick {on ? 'is-on' : ''}"
							aria-pressed={on}
							disabled={!on && checks.length >= MAX_DIRECTOR_CHECKS}
							title={preset.label}
							data-halo-clapper-preset={preset.id}
							on:click={() => togglePreset(preset)}
						>
							{on ? '✓ ' : '+ '}{preset.tag}
						</button>
					{/each}
				</div>
				{#if checks.length < MAX_DIRECTOR_CHECKS}
					<form class="plb-row" on:submit|preventDefault={addCustom}>
						<input
							class="plb-input"
							type="text"
							bind:value={customText}
							maxlength="60"
							placeholder="或自定一条（如：第 2 句诗词字幕别写错）"
							data-halo-clapper-input
						/>
						<button type="submit" class="plb-btn" disabled={!customText.trim()}>记下</button>
					</form>
				{/if}
				{#if checks.length > 0}
					<ul class="plb-list">
						{#each checks as c (c.id)}
							<li><b>[{c.tag}]</b> {c.label}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{:else if isDone && checks.length > 0}
			<ul class="plb-list" data-halo-clapper-checklist>
				{#each checks as c (c.id)}
					<li class="plb-item" data-verdict={c.verdict}>
						<span class="plb-grow"><b>[{c.tag}]</b> {c.label}</span>
						<span class="plb-row" role="group" aria-label={`核对 ${c.tag}`}>
							<button
								type="button"
								class="plb-pick {c.verdict === 'ok' ? 'is-good' : ''}"
								aria-pressed={c.verdict === 'ok'}
								data-halo-clapper-ok={c.id}
								on:click={() => judge(c.id, 'ok')}>✓ 过关</button
							>
							<button
								type="button"
								class="plb-pick {c.verdict === 'fix' ? 'is-bad' : ''}"
								aria-pressed={c.verdict === 'fix'}
								data-halo-clapper-fix={c.id}
								on:click={() => judge(c.id, 'fix')}>✗ 返工</button
							>
						</span>
					</li>
				{/each}
			</ul>
			{#if revisionText}
				<div class="plb-row">
					<button type="button" class="plb-btn" data-halo-clapper-copy on:click={copyRevision}>
						复制返工意见（贴进「再改一版」）
					</button>
				</div>
			{/if}
		{/if}
	</section>
{/if}
