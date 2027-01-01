<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		dispatchLabel,
		hermesHandoffRunners,
		hermesHandoffText,
		type HermesQuickReply
	} from '$lib/utils/hermes';
	import {
		pickSuggestionsText,
		type RunCardLink,
		type RunSuggestion
	} from '$lib/utils/run-suggestions';
	import type { RunQuestion } from '$lib/utils/run-questions';
	import RunQuestionCard from './RunQuestionCard.svelte';
	import { readSuggestionDraft, saveSuggestionDraft } from '$lib/utils/suggestion-drafts';
	import { artUrl } from '$lib/components/orbit/art';
	import { rememberPickedSuggestions } from '$lib/components/orbit/bingo';
	import { playOn } from '$lib/components/orbit/on';
	import { pilotOf } from '$lib/components/orbit/pilots';
	import Speaker from '$lib/components/orbit/Speaker.svelte';
	import { chatId } from '$lib/stores';

	/** From hermesQuickReplies: what to offer under the run's report. */
	export let replies: HermesQuickReply[] = [];
	/** The report's own suggestion list: tick some and send those, in place of 按推荐做. */
	export let suggestions: RunSuggestion[] = [];
	/** What the run asked, as choices: in place of 按推荐做 and the suggestion list. */
	export let questions: RunQuestion[] = [];
	/** 「让 Codex 复核」: ask another model about this report, read-only. */
	export let reviews: HermesQuickReply[] = [];
	/** The pages the report's usage card says to open. */
	export let links: RunCardLink[] = [];
	/** The runner the reply goes back to (reclaude, codex, …). */
	export let runner = '';
	/** The run the replies belong to: a new run's replies are ready to send again. */
	export let runId = '';
	/** 旁聊: ask about this run beside the chat, without going back to it. */
	export let onAsk: (() => void) | null = null;
	/** `picked`: the text carries what was ticked and added in the list. */
	export let onSend: (text: string, picked: boolean) => void = () => {};

	// One tap sends: a second tap before the message shows up would send it twice. Released
	// when the replies are for another run (the message went out and a new report came back)
	// or after a while, in case sending stopped short (no model picked, …).
	let sending = false;
	let releaseTimer: ReturnType<typeof setTimeout> | null = null;
	let sentFor = '';
	$: if (sending && runId !== sentFor) release();

	let ticks: number[] = [];
	let open = false;
	// What to mind while doing them, and who does them: the run that wrote the list, or another
	// runner that takes over with the picked items.
	let note = '';
	let doer = '';
	let restoredKey = '';
	$: suggestionsKey = `${runId}:${suggestions.map((item) => item.n).join(',')}`;
	$: if (suggestionsKey !== restoredKey) {
		restoredKey = suggestionsKey;
		restore(runId, suggestions);
	}
	$: chosen = suggestions.filter((item) => ticks.includes(item.n)).map((item) => item.n);
	let actions: (HermesQuickReply & { all?: boolean })[] = [];
	$: actions = suggestions.length
		? [
				{
					label: `${handed}做选中的 ${chosen.length} 项`,
					text: addressed(pickSuggestionsText(chosen, false, note), doer, runId)
				},
				{
					label: `${handed}做并发布 ${chosen.length} 项`,
					text: addressed(pickSuggestionsText(chosen, true, note), doer, runId),
					release: true
				},
				// The whole list is what is sent most: one tap, whatever is ticked.
				...(chosen.length < suggestions.length
					? [
							{
								label: `${handed}全部做并发布 ${suggestions.length} 项`,
								text: addressed(
									pickSuggestionsText(
										suggestions.map((item) => item.n),
										true,
										note
									),
									doer,
									runId
								),
								release: true,
								all: true
							}
						]
					: [])
			]
		: replies;
	$: handed = doer ? `让 ${dispatchLabel(doer)} ` : '';

	/** With the games' touches on, the pilot who wrote the report offers the list in person. */
	$: who = $playOn ? pilotOf(runner) : -1;
	const offers = [
		'能接着做的我列好了，你挑，我来做。',
		'收工前又看到这几处，要修就勾上。',
		'路上发现了这些好东西，想去哪个？'
	];

	const addressed = (text: string, to: string, run: string) =>
		to ? hermesHandoffText(to, run, text) : text;

	// What was ticked, added and chosen before (typing hides the row, a reload drops the page), or
	// the recommended ones ticked and nothing else. Folded on a phone and on the Fold's inner screen,
	// where the list would push the report off the screen.
	function restore(run: string, items: RunSuggestion[]) {
		const draft = items.length ? readSuggestionDraft(run) : {};
		ticks = draft.ticks ?? items.filter((item) => item.on).map((item) => item.n);
		open = draft.open ?? !window.matchMedia?.('(max-width: 599px), (max-height: 859px)').matches;
		note = draft.note ?? '';
		doer = draft.doer && hermesHandoffRunners(runner).includes(draft.doer) ? draft.doer : '';
	}

	function choose(to: string) {
		doer = to;
		saveSuggestionDraft(runId, { doer });
	}

	function tick(n: number, on: boolean) {
		ticks = on ? [...ticks, n] : ticks.filter((other) => other !== n);
		saveSuggestionDraft(runId, { ticks });
	}

	function toggleList() {
		open = !open;
		saveSuggestionDraft(runId, { open });
	}

	function release() {
		sending = false;
		if (releaseTimer) clearTimeout(releaseTimer);
		releaseTimer = null;
	}

	function send(reply: HermesQuickReply & { all?: boolean }, picked = false) {
		if (sending) return;
		sending = true;
		sentFor = runId;
		if (picked && suggestions.length > 0 && $chatId) {
			const pickedItems = reply.all
				? suggestions
				: suggestions.filter((item) => ticks.includes(item.n));
			if (pickedItems.length) {
				rememberPickedSuggestions(
					$chatId,
					reply.text,
					pickedItems.map((item) => item.title),
					Boolean(reply.release)
				);
			}
		}
		releaseTimer = setTimeout(release, 5000);
		onSend(reply.text, picked);
	}

	onDestroy(release);
</script>

{#if replies.length > 0 || questions.length > 0 || reviews.length > 0 || links.length > 0 || Boolean(onAsk)}
	<div
		class="halo-composer-card -mx-1 -mt-1 mb-1 flex min-w-0 flex-col gap-2 rounded-t-[1.35rem] border-b border-[var(--surface-border)] bg-gray-500/[0.04] px-3 py-2.5 dark:bg-white/[0.03]"
		role="group"
		aria-label="快捷回复，交回 {runner} 上次的任务"
		data-halo-quick-replies
	>
		{#if questions.length > 0}
			<RunQuestionCard
				{questions}
				{runner}
				{runId}
				{sending}
				onSend={(text) => send({ label: '', text }, true)}
			/>
		{:else if replies.length > 0 || suggestions.length > 0}
			{#if who >= 0 && suggestions.length > 0}
				<Speaker {who}>{offers[who]}</Speaker>
			{/if}
			<div class="flex min-w-0 flex-wrap items-center gap-1.5">
				{#if who < 0 || suggestions.length === 0}
					<span
						class="inline-flex items-center gap-1.5 rounded-full bg-gray-500/10 py-0.5 pr-2 text-[11px] font-medium text-gray-600 dark:bg-white/[0.07] dark:text-gray-300 {who >=
						0
							? 'pl-0.5'
							: 'pl-2'}"
					>
						{#if who >= 0}
							<img class="size-5 rounded-full object-cover" src={artUrl(`face-${who}`)} alt="" />
						{:else}
							<span class="size-1.5 rounded-full bg-primary-500/80" aria-hidden="true"></span>
						{/if}
						接着上次 · {runner}
					</span>
				{/if}
				{#if suggestions.length > 0}
					<button
						type="button"
						class="workspace-chip quick-reply"
						aria-expanded={open}
						aria-controls="halo-run-suggestions"
						on:click={toggleList}
						data-halo-suggestions-toggle
						>{open
							? '收起清单'
							: `挑一挑（已选 ${chosen.length}/${suggestions.length}${note.trim() ? '，有补充' : ''}）`}</button
					>
				{/if}
				{#each actions as reply (reply.label)}
					<button
						type="button"
						class="{reply.release ? 'quick-reply-release' : ''} workspace-chip quick-reply max-w-full"
						title={reply.hint ??
							`发送「${reply.text}」${reply.release ? '：等于同意按发布流程发布' : ''}`}
						aria-label={reply.hint ??
							`发送「${reply.text}」${reply.release ? '（同意发布）' : ''}`}
						data-release={reply.release ? '' : undefined}
						disabled={sending || (suggestions.length > 0 && chosen.length === 0 && !reply.all)}
						aria-busy={sending}
						on:click={() => send(reply, suggestions.length > 0)}
					>
						<span class="truncate">{reply.label}</span>
					</button>
				{/each}
			</div>
			{#if suggestions.length > 0 && open}
				<div
					class="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-overlay)]/80 p-2 dark:bg-white/[0.025]"
				>
					<ul
						id="halo-run-suggestions"
						class="max-h-[min(16rem,30dvh)] w-full space-y-1 overflow-y-auto overscroll-contain"
						aria-label="建议清单，勾选要做的"
					>
						{#each suggestions as item (item.n)}
							<li>
								<label
									class="quick-reply flex min-h-8 cursor-pointer items-start gap-2 text-sm leading-5 transition hover:bg-gray-500/10 has-checked:bg-primary-500/8 {who >=
									0
										? 'rounded-xl border border-[var(--surface-border-strong)] px-3 py-2 has-checked:border-primary-500/60'
										: 'rounded-lg px-2 py-1.5'}"
								>
									<input
										type="checkbox"
										class="mt-0.5 size-4 shrink-0 rounded accent-sky-600"
										checked={ticks.includes(item.n)}
										disabled={sending}
										on:change={(event) => tick(item.n, event.currentTarget.checked)}
									/>
									<span class="min-w-0 flex-1 break-words text-gray-800 dark:text-gray-100">
										<span class="font-medium">{item.n}. {item.title}</span>{#if who >= 0 && item.on}<span
												class="ml-1.5 inline-block rounded-full bg-primary-500/12 px-1.5 py-px text-[11px] font-medium text-primary-700 dark:bg-primary-400/15 dark:text-primary-300"
												>推荐</span
											>{/if}{#if who >= 0 && item.detail}<span
												class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{item.detail}</span
											>{:else if item.detail}<span
												class="text-gray-500 dark:text-gray-400">：{item.detail}</span
											>{/if}
									</span>
								</label>
							</li>
						{/each}
					</ul>
					<textarea
						class="workspace-field max-h-28 w-full resize-none"
						rows="2"
						maxlength="2000"
						aria-label="补充要求，和选中的一起发出"
						placeholder="补充要求（可不填）：例如第 2 项只改手机端"
						disabled={sending}
						bind:value={note}
						on:input={() => saveSuggestionDraft(runId, { note })}
						data-halo-suggestions-note
					></textarea>
					<div
						class="flex w-full min-w-0 flex-wrap items-center gap-1.5"
						role="group"
						aria-label="谁来做"
					>
						<span class="px-1 text-xs text-gray-500 dark:text-gray-400">谁来做</span>
						{#each ['', ...hermesHandoffRunners(runner)] as to (to)}
							<button
								type="button"
								class="workspace-chip quick-reply"
								aria-pressed={doer === to}
								title={to
									? '换人接手：带上选中的条目、补充要求和原报告'
									: '接着写这份报告的那次任务做'}
								disabled={sending}
								on:click={() => choose(to)}
								>{#if who >= 0 && pilotOf(to || runner) >= 0}<img
										class="-ml-1 mr-1 size-5 rounded-full object-cover"
										src={artUrl(`face-${pilotOf(to || runner)}`)}
										alt=""
									/>{/if}{dispatchLabel(to || runner)}</button
							>
						{/each}
						<span class="ml-auto px-1 text-[11px] text-gray-500 dark:text-gray-400">
							没选的会留着，发 /ideas 找回来。
						</span>
					</div>
				</div>
			{/if}
		{/if}
		{#if reviews.length > 0 || links.length > 0 || onAsk}
			<div
				class="flex w-full min-w-0 flex-wrap items-center gap-1.5 {questions.length > 0 ||
				replies.length > 0 ||
				suggestions.length > 0
					? 'border-t border-[var(--surface-border)]/70 pt-2'
					: ''}"
				data-halo-report-extras
			>
				{#if questions.length === 0 && replies.length === 0 && suggestions.length === 0 && runner}
					<span
						class="inline-flex items-center gap-1.5 rounded-full bg-gray-500/10 px-2 py-0.5 text-[11px] font-medium text-gray-600 dark:bg-white/[0.07] dark:text-gray-300"
					>
						{runner} 报告
					</span>
				{/if}
				{#each links as link (link.url)}
					<a
						class="workspace-chip quick-reply quick-reply-quiet max-w-full"
						href={link.url}
						target="_blank"
						rel="noopener noreferrer"
						title={link.url}
					>
						<span class="truncate">打开：{link.title}</span>
					</a>
				{/each}
				{#each reviews as reply (reply.text)}
					<button
						type="button"
						class="workspace-chip quick-reply quick-reply-quiet"
						title="发送「{reply.text}」：只读，不会改东西"
						disabled={sending}
						aria-busy={sending}
						on:click={() => send(reply)}>{reply.label}</button
					>
				{/each}
				{#if onAsk}
					<button
						type="button"
						class="workspace-chip quick-reply quick-reply-quiet"
						title="在旁边问这次任务的事，不会交给 {runner} 去做"
						on:click={onAsk}
						data-halo-report-ask>旁聊</button
					>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.quick-reply {
		min-height: 2rem;
		padding-block: 0.3rem;
	}
	.quick-reply-release {
		border-color: color-mix(in srgb, var(--color-primary-500, #3b82f6) 38%, transparent);
		background: color-mix(in srgb, var(--color-primary-500, #3b82f6) 10%, var(--surface-overlay));
		color: var(--color-primary-700, #1d4ed8);
	}
	:global(.dark) .quick-reply-release {
		border-color: color-mix(in srgb, var(--color-primary-400, #60a5fa) 38%, transparent);
		background: color-mix(in srgb, var(--color-primary-400, #60a5fa) 14%, transparent);
		color: var(--color-primary-200, #bfdbfe);
	}
	.quick-reply-quiet {
		background: transparent;
	}
	/* 40px to tap on touch screens. Scoped, so it outranks .workspace-chip's own min-h-9 (an
	   unlayered class in app.css that a Tailwind min-h-10 utility cannot override). */
	@media (hover: none) and (pointer: coarse) {
		.quick-reply {
			min-height: 2.5rem;
		}
	}
</style>
