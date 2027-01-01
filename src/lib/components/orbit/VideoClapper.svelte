<script lang="ts">
	// 视频工作台 · 片场场记板与预埋审片单 (VideoTaskCard.svelte):
	// Gives a live video render a playful director's clapperboard, lets the user plant 1-4 QA
	// watchpoints while waiting, and converts them into a check-off list once the video finishes
	// (copying flagged issues into a crisp revision brief — never auto-sends).
	import { onMount } from 'svelte';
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
	<section class="vc-slate not-prose halo-own-size" aria-label="片场场记板" data-halo-video-clapper={key}>
		<div class="vc-stripes" aria-hidden="true"></div>
		<header class="vc-head">
			<img class="vc-icon" src={stage.pilotIdx >= 0 ? artUrl(`pilot-${stage.pilotIdx}`) : artUrl('feat-film')} alt="" />
			<div class="vc-meta">
				<div class="vc-top">
					<span class="vc-take">{stage.take}</span>
					<b>{stage.sceneLabel}</b>
				</div>
				<small>{stage.slateNote}</small>
			</div>
			{#if isDone && rewarded}
				<span class="vc-done" role="status" data-halo-clapper-done>
					✓ 已验片{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if isDone && allJudged && owner}
				<button type="button" class="vc-claim" data-halo-clapper-claim on:click={settle}>
					杀青打卡
				</button>
			{/if}
		</header>

		{#if live}
			<div class="vc-plant">
				<span class="vc-label">预埋审片关注点（{checks.length}/{MAX_DIRECTOR_CHECKS}）：</span>
				<div class="vc-presets" role="group" aria-label="选择审片关注点">
					{#each CLAPPER_PRESETS as preset (preset.id)}
						{@const on = checks.some((c) => c.id === preset.id)}
						<button
							type="button"
							class="vc-chip {on ? 'is-on' : ''}"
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
					<form class="vc-add" on:submit|preventDefault={addCustom}>
						<input
							type="text"
							bind:value={customText}
							maxlength="60"
							placeholder="或自定一条（如：第 2 句诗词字幕别写错）"
							data-halo-clapper-input
						/>
						<button type="submit" disabled={!customText.trim()}>记下</button>
					</form>
				{/if}
				{#if checks.length > 0}
					<ul class="vc-preview">
						{#each checks as c (c.id)}
							<li><b>[{c.tag}]</b> {c.label}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{:else if isDone && checks.length > 0}
			<ul class="vc-checks" data-halo-clapper-checklist>
				{#each checks as c (c.id)}
					<li class="vc-check-row" data-verdict={c.verdict}>
						<span class="vc-check-text"><b>[{c.tag}]</b> {c.label}</span>
						<span class="vc-judge" role="group" aria-label={`核对 ${c.tag}`}>
							<button
								type="button"
								class="vc-jbtn {c.verdict === 'ok' ? 'is-ok' : ''}"
								aria-pressed={c.verdict === 'ok'}
								data-halo-clapper-ok={c.id}
								on:click={() => judge(c.id, 'ok')}>✓ 过关</button
							>
							<button
								type="button"
								class="vc-jbtn {c.verdict === 'fix' ? 'is-fix' : ''}"
								aria-pressed={c.verdict === 'fix'}
								data-halo-clapper-fix={c.id}
								on:click={() => judge(c.id, 'fix')}>✗ 返工</button
							>
						</span>
					</li>
				{/each}
			</ul>
			{#if revisionText}
				<div class="vc-foot">
					<button type="button" class="vc-copy" data-halo-clapper-copy on:click={copyRevision}>
						📋 复制返工意见（贴进「再改一版」）
					</button>
				</div>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.vc-slate {
		position: relative;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 8px;
		padding: 12px 12px 10px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.9), rgba(254, 243, 199, 0.5));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.16);
		font-size: 12px;
	}
	:global(.dark) .vc-slate {
		background: linear-gradient(135deg, rgba(42, 20, 64, 0.45), rgba(30, 41, 59, 0.55));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.vc-stripes {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		height: 5px;
		background: repeating-linear-gradient(
			-55deg,
			#2a1440 0 10px,
			#ffc83d 10px 20px
		);
		opacity: 0.78;
	}
	.vc-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding-top: 2px;
	}
	.vc-icon {
		width: 28px;
		height: 28px;
		flex: none;
		border-radius: 8px;
		object-fit: cover;
	}
	.vc-meta {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 150px;
		flex: 1;
	}
	.vc-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.vc-take {
		padding: 1px 6px;
		border-radius: 6px;
		background: #2a1440;
		color: #ffc83d;
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 10.5px;
		font-weight: 800;
	}
	.vc-meta small {
		font-size: 11px;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .vc-meta small {
		color: var(--color-gray-300, #d1d5db);
	}
	.vc-claim {
		min-height: 30px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.vc-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .vc-done {
		color: #5eead4;
	}
	.vc-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.vc-plant {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.vc-label {
		font-size: 11.5px;
		font-weight: 700;
	}
	.vc-presets {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.vc-chip {
		min-height: 28px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11.5px;
		font-weight: 650;
	}
	.vc-chip.is-on {
		background: #ffc83d;
		color: #2a1440;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.vc-chip:disabled {
		opacity: 0.45;
	}
	.vc-add {
		display: flex;
		gap: 6px;
	}
	.vc-add input {
		flex: 1;
		min-width: 0;
		padding: 5px 8px;
		border-radius: 8px;
		border: 1px solid rgba(42, 20, 64, 0.18);
		background: rgba(255, 255, 255, 0.72);
		font-size: 11.5px;
	}
	:global(.dark) .vc-add input {
		border-color: rgba(255, 255, 255, 0.14);
		background: rgba(17, 24, 39, 0.45);
	}
	.vc-add button {
		flex: none;
		padding: 4px 10px;
		border-radius: 8px;
		background: #2a1440;
		color: #fff8e6;
		font-size: 11.5px;
		font-weight: 700;
	}
	.vc-add button:disabled {
		opacity: 0.45;
	}
	.vc-preview,
	.vc-checks {
		display: flex;
		flex-direction: column;
		gap: 4px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.vc-preview li {
		font-size: 11px;
		opacity: 0.85;
	}
	.vc-check-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		padding: 6px 8px;
		border-radius: 9px;
		background: rgba(255, 255, 255, 0.68);
	}
	:global(.dark) .vc-check-row {
		background: rgba(17, 24, 39, 0.45);
	}
	.vc-check-text {
		flex: 1;
		min-width: 140px;
		font-size: 11.5px;
	}
	.vc-judge {
		display: inline-flex;
		gap: 5px;
	}
	.vc-jbtn {
		min-height: 28px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11px;
		font-weight: 700;
	}
	.vc-jbtn.is-ok {
		background: #10b981;
		color: #fff;
	}
	.vc-jbtn.is-fix {
		background: #ef4444;
		color: #fff;
	}
	.vc-foot {
		display: flex;
		justify-content: flex-end;
	}
	.vc-copy {
		min-height: 30px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(239, 68, 68, 0.14);
		color: #b91c1c;
		font-size: 11.5px;
		font-weight: 750;
	}
	:global(.dark) .vc-copy {
		color: #fca5a5;
	}
</style>
