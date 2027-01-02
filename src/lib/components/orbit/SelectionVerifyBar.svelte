<script lang="ts">
	// 选句证物官 (FloatingButtons.svelte):
	// Under the answer to a selected passage: a stamp of one's own (确实没错 / 揪出硬伤 / 记入要点), and the
	// words that ask the main chat to correct what the check found wrong.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { fillChat } from '$lib/utils/prefill';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import { change, closeSave, openSave, save } from './save';
	import {
		buildCorrectionPrompt,
		claimVerifyReward,
		detectVerifyHint,
		verifyRewarded,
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
	let chosen: VerifyVerdict | null = null;
	let lastThreadId = '';
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: if (threadId !== lastThreadId) {
		lastThreadId = threadId;
		chosen = null;
		paid = 0;
	}

	$: off = isVerify && done && detectVerifyHint(replyText) === 'off';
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

	function askFix() {
		const verdict: VerifyVerdict =
			chosen ?? (off ? 'bug' : 'note');
		const text = buildCorrectionPrompt(quote, replyText, verdict);
		if (!text) return;
		fillChat(text);
		toast.success('已填进对话的输入框，看过再发');
	}
</script>

{#if ready && done && !busy && replyText.trim() !== '' && !$offPlays.has('selection-verify')}
	<section class="plb not-prose halo-own-size" aria-label="选句证物官" data-halo-selection-verify={threadId}>
		<div class="plb-row" role="group" aria-label={isVerify ? '核实后盖章' : '留档'}>
			<img class="plb-icon" src={artUrl('icon-glass')} alt="" />
			{#if isVerify}
				<button
					type="button"
					class="plb-pick {chosen === 'verified' ? 'is-on' : ''}"
					aria-pressed={chosen === 'verified'}
					data-halo-sv-stamp="verified"
					on:click={() => stamp('verified')}
				>
					确实没错
				</button>
				<button
					type="button"
					class="plb-pick {chosen === 'bug' ? 'is-on' : ''}"
					aria-pressed={chosen === 'bug'}
					data-halo-sv-stamp="bug"
					on:click={() => stamp('bug')}
				>
					揪出硬伤
				</button>
			{/if}
			<button
				type="button"
				class="plb-pick {chosen === 'note' ? 'is-on' : ''}"
				aria-pressed={chosen === 'note'}
				data-halo-sv-stamp="note"
				on:click={() => stamp('note')}
			>
				记入要点
			</button>
			{#if chosen === 'bug' || off}
				<button type="button" class="plb-btn is-main" data-halo-sv-copy on:click={askFix}>带去让它改</button>
			{/if}
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-sv-done>✓ 已盖章{#if paid}<em>+{paid} 星币</em>{/if}</span>
			{/if}
			<button
				type="button"
				class="plb-btn"
				data-halo-sv-open-taste
				title="进星港我的眼光看你的复核与核查足迹"
				on:click={() => void launch('taste')}
			>
				我的眼光 ›
			</button>
			<PlayOff id="selection-verify" />
		</div>
	</section>
{/if}
