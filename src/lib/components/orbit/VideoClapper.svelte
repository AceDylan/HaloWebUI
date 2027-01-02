<script lang="ts">
	// 等片时想盯的地方 (VideoTaskCard.svelte), the first half of 找茬审片: written down while the video
	// is being made, and next to the player when it is watched (VideoHunt.svelte). Only a film that
	// 自动审片 found nothing in is gone through here.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { filmNote } from '$lib/utils/prefill';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		addCustomCheck,
		buildClapperRevision,
		CLAPPER_PRESETS,
		clapperStageOf,
		clapperTaskKey,
		loadClapperChecks,
		MAX_DIRECTOR_CHECKS,
		saveClapperChecks,
		togglePresetCheck,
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

	$: key = clapperTaskKey(task.chatId, task.round ?? 0);
	$: stage = clapperStageOf(task);
	$: here = task.state === 'done' && checks.length > 0 && !task.review?.findings.length;

	// once more when the save is there: what was written on another device comes with it
	function hydrate(k: string, all = ready) {
		if (!k || `${k}|${all}` === loadedKey) return;
		loadedKey = `${k}|${all}`;
		checks = loadClapperChecks(k);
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

	$: hydrate(key, ready);
	$: revisionText = buildClapperRevision(task.title || '', checks);

	function put(next: DirectorCheck[]) {
		if (next === checks) return;
		checks = next;
		saveClapperChecks(key, checks);
		setMuted($save.pref.mute === true);
		play('tap');
	}
	function addCustom() {
		const next = addCustomCheck(checks, customText);
		if (next !== checks) customText = '';
		put(next);
	}
	function judge(id: string) {
		put(checks.map((c) => (c.id === id ? { ...c, verdict: c.verdict === 'fix' ? 'pending' : 'fix' } : c)));
		buzz(14);
	}

	/** into 再改一版 of this film's card, next to it on the page */
	function sendRevision() {
		if (revisionText) filmNote.set({ id: task.chatId, text: revisionText });
	}
</script>

{#if ready && (live || here) && !$offPlays.has('hunt')}
	<section class="plb not-prose halo-own-size" aria-label="等片时想盯的地方" data-halo-video-clapper={key}>
		<header class="plb-head">
			<img class="plb-icon" src={stage.pilotIdx >= 0 ? artUrl(`pilot-${stage.pilotIdx}`) : artUrl('feat-film')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<span class="plb-tag">{stage.take}</span>
					<b>{stage.sceneLabel}</b>
				</div>
				<small>{stage.slateNote}</small>
			</div>
			<button
				type="button"
				class="plb-btn"
				data-halo-clapper-open-treasure
				title="等片间隙去星港图库寻宝玩一局或整理画作"
				on:click={() => void launch('treasure')}
			>
				图库寻宝 ›
			</button>
			<PlayOff id="hunt" />
		</header>

		{#if live}
			<div class="plb-list">
				<span class="plb-note">想盯的地方（{checks.length}/{MAX_DIRECTOR_CHECKS}），片子好了找茬时摆在旁边：</span>
				<div class="plb-row" role="group" aria-label="想盯的地方">
					{#each CLAPPER_PRESETS as preset (preset.id)}
						{@const on = checks.some((c) => c.id === preset.id)}
						<button
							type="button"
							class="plb-pick {on ? 'is-on' : ''}"
							aria-pressed={on}
							disabled={!on && checks.length >= MAX_DIRECTOR_CHECKS}
							title={preset.label}
							data-halo-clapper-preset={preset.id}
							on:click={() => put(togglePresetCheck(checks, preset))}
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
							placeholder="或自己写一条（如：第 2 句诗词字幕别写错）"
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
		{:else}
			<ul class="plb-list" data-halo-clapper-checklist>
				{#each checks as c (c.id)}
					<li class="plb-item" data-verdict={c.verdict}>
						<span class="plb-grow"><span><b>[{c.tag}]</b> {c.label}</span></span>
						<button
							type="button"
							class="plb-pick {c.verdict === 'fix' ? 'is-bad' : ''}"
							aria-pressed={c.verdict === 'fix'}
							data-halo-clapper-fix={c.id}
							on:click={() => judge(c.id)}>这里要改</button
						>
					</li>
				{/each}
			</ul>
			{#if revisionText}
				<div class="plb-row">
					<button type="button" class="plb-btn is-main" data-halo-clapper-copy on:click={sendRevision}>
						填进「再改一版」
					</button>
				</div>
			{/if}
		{/if}
	</section>
{/if}
