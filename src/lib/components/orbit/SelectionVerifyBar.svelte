<script lang="ts">
	// 选句证物官 (FloatingButtons.svelte):
	// Shows a 4-stage live evidence tracker while a selection verify/question is running, then
	// reveals an automatic verdict hint and manual stamp buttons ("已证真" / "揪出硬伤" / "记入要点")
	// with 1-click copy of a correction prompt for the main chat.
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import {
		buildCorrectionPrompt,
		claimVerifyReward,
		detectVerifyHint,
		VERIFY_STAGES,
		verifyRewarded,
		verifyStageIndex,
		type VerifyVerdict
	} from './selection-verify';
	import { buzz, play, setMuted } from './sfx';

	export let threadId = '';
	export let quote = '';
	export let replyText = '';
	export let isVerify = false;
	export let busy = false;
	export let done = false;
	export let owner = '';

	let ready = false;
	let elapsedSec = 0;
	let timer: ReturnType<typeof setInterval> | null = null;
	let chosen: VerifyVerdict | null = null;
	let lastThreadId = '';
	let paid = 0;

	function stopTimer() {
		if (timer) {
			clearInterval(timer);
			timer = null;
		}
	}

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => {
			stopTimer();
			closeSave(owner);
		};
	});

	onDestroy(stopTimer);

	$: if (threadId !== lastThreadId) {
		lastThreadId = threadId;
		chosen = null;
		paid = 0;
		elapsedSec = 0;
	}

	$: if (busy && isVerify) {
		if (!timer) {
			timer = setInterval(() => {
				elapsedSec += 1;
			}, 1000);
		}
	} else {
		stopTimer();
	}

	$: stageIdx = verifyStageIndex(elapsedSec, done && !busy);
	$: autoHint = done && replyText.trim() ? detectVerifyHint(replyText) : null;
	$: rewarded = verifyRewarded($save, threadId);

	function stamp(verdict: VerifyVerdict) {
		if (!owner || !threadId || !done || busy) return;
		chosen = verdict;
		if (!rewarded) {
			let earned = 0;
			change((s) => {
				earned = claimVerifyReward(s, threadId, verdict);
			});
			paid = earned;
			setMuted($save.pref.mute === true);
			play(verdict === 'bug' ? 'level' : earned ? 'coin' : 'gem');
			buzz(18);
		} else {
			setMuted($save.pref.mute === true);
			play('tap');
		}
	}

	async function copyCorrection() {
		const verdict: VerifyVerdict =
			chosen ?? (autoHint?.hint === 'false' || autoHint?.hint === 'mixed' ? 'bug' : 'note');
		const text = buildCorrectionPrompt(quote, replyText, verdict);
		if (!text) return;
		if (await copyToClipboard(text)) {
			toast.success(verdict === 'bug' ? '已复制修正指令，可粘贴回主对话' : '已复制追问指令');
		} else {
			toast.error('复制失败');
		}
	}
</script>

{#if ready && ((busy && isVerify) || (done && replyText.trim() !== ''))}
	<section
		class="sv-box not-prose halo-own-size"
		aria-label="选句证物官"
		data-halo-selection-verify={threadId}
	>
		<header class="sv-head">
			<img class="sv-icon" src={artUrl('icon-glass')} alt="" />
			<div class="sv-title">
				<b>{busy ? '证物取证台' : isVerify ? '核验证物章' : '选句留档章'}</b>
				{#if !busy && autoHint && isVerify}
					<span class="sv-badge" data-hint={autoHint.hint}>{autoHint.badge}</span>
				{/if}
			</div>
			{#if rewarded && !busy}
				<span class="sv-done" role="status" data-halo-sv-done>
					✓ 已盖章{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{/if}
		</header>

		{#if busy && isVerify}
			<ol class="sv-stages" aria-label="取证阶段" data-halo-sv-stage={stageIdx}>
				{#each VERIFY_STAGES as st, i (st.key)}
					<li class="sv-stage {i < stageIdx ? 'is-done' : i === stageIdx ? 'is-now' : ''}">
						<span class="sv-dot">{i < stageIdx ? '✓' : i + 1}</span>
						<span>{st.label}</span>
					</li>
				{/each}
			</ol>
		{:else if done}
			{#if isVerify && autoHint}
				<p class="sv-hint">{autoHint.summary}</p>
			{/if}
			<div class="sv-acts" role="group" aria-label="核验判定">
				{#if isVerify}
					<button
						type="button"
						class="sv-btn {chosen === 'verified' ? 'is-on' : ''}"
						aria-pressed={chosen === 'verified'}
						data-halo-sv-stamp="verified"
						on:click={() => stamp('verified')}
					>
						✅ 已证真
					</button>
					<button
						type="button"
						class="sv-btn is-warn {chosen === 'bug' ? 'is-on' : ''}"
						aria-pressed={chosen === 'bug'}
						data-halo-sv-stamp="bug"
						on:click={() => stamp('bug')}
					>
						🐛 揪出硬伤
					</button>
				{/if}
				<button
					type="button"
					class="sv-btn {chosen === 'note' ? 'is-on' : ''}"
					aria-pressed={chosen === 'note'}
					data-halo-sv-stamp="note"
					on:click={() => stamp('note')}
				>
					📌 记入要点
				</button>
				{#if chosen === 'bug' || (isVerify && (autoHint?.hint === 'false' || autoHint?.hint === 'mixed'))}
					<button
						type="button"
						class="sv-btn is-copy"
						data-halo-sv-copy
						on:click={copyCorrection}
					>
						📋 复制修正指令
					</button>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.sv-box {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin-top: 8px;
		padding: 8px 10px;
		border-radius: 12px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.92), rgba(243, 232, 255, 0.72));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 11.5px;
	}
	:global(.dark) .sv-box {
		background: linear-gradient(135deg, rgba(55, 48, 107, 0.35), rgba(30, 41, 59, 0.55));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.sv-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 7px;
	}
	.sv-icon {
		width: 22px;
		height: 22px;
		flex: none;
		object-fit: contain;
	}
	.sv-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		min-width: 0;
		flex: 1;
	}
	.sv-title b {
		font-size: 12px;
		font-weight: 800;
		color: #2a1440;
	}
	:global(.dark) .sv-title b {
		color: #f5f3ff;
	}
	.sv-badge {
		padding: 1px 7px;
		border-radius: 999px;
		font-size: 10.5px;
		font-weight: 700;
		background: rgba(255, 200, 61, 0.32);
		color: #2a1440;
	}
	.sv-badge[data-hint='false'] {
		background: rgba(239, 68, 68, 0.18);
		color: #991b1b;
	}
	.sv-badge[data-hint='true'] {
		background: rgba(16, 185, 129, 0.18);
		color: #065f46;
	}
	:global(.dark) .sv-badge {
		color: #fde68a;
	}
	:global(.dark) .sv-badge[data-hint='false'] {
		color: #fca5a5;
	}
	:global(.dark) .sv-badge[data-hint='true'] {
		color: #6ee7b7;
	}
	.sv-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .sv-done {
		color: #5eead4;
	}
	.sv-done em {
		font-style: normal;
		color: #b45309;
	}
	.sv-stages {
		margin: 0;
		padding: 0;
		list-style: none;
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 5px;
	}
	.sv-stage {
		display: flex;
		align-items: center;
		gap: 5px;
		padding: 4px 7px;
		border-radius: 8px;
		background: rgba(255, 255, 255, 0.55);
		color: #6b7280;
	}
	:global(.dark) .sv-stage {
		background: rgba(15, 23, 42, 0.4);
		color: #9ca3af;
	}
	.sv-stage.is-done {
		color: #065f46;
		font-weight: 700;
	}
	:global(.dark) .sv-stage.is-done {
		color: #6ee7b7;
	}
	.sv-stage.is-now {
		background: rgba(255, 200, 61, 0.28);
		color: #2a1440;
		font-weight: 800;
	}
	:global(.dark) .sv-stage.is-now {
		color: #fde68a;
	}
	.sv-dot {
		width: 16px;
		height: 16px;
		border-radius: 999px;
		display: inline-grid;
		place-items: center;
		font-size: 10px;
		background: rgba(42, 20, 64, 0.12);
	}
	.sv-hint {
		margin: 0;
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .sv-hint {
		color: #d1d5db;
	}
	.sv-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.sv-btn {
		min-height: 36px;
		padding: 0 10px;
		border-radius: 9px;
		border: 1px solid rgba(42, 20, 64, 0.16);
		background: rgba(255, 255, 255, 0.85);
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	:global(.dark) .sv-btn {
		background: rgba(30, 41, 59, 0.72);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.sv-btn.is-on {
		background: #ffc83d;
		border-color: #2a1440;
		color: #2a1440;
	}
	.sv-btn.is-warn.is-on {
		background: #ef4444;
		border-color: #7f1d1d;
		color: #ffffff;
	}
	.sv-btn.is-copy {
		background: #2a1440;
		border-color: #2a1440;
		color: #fff8e6;
	}
	:global(.dark) .sv-btn.is-copy {
		background: #ffc83d;
		border-color: #ffc83d;
		color: #2a1440;
	}
</style>
