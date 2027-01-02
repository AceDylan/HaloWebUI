<script lang="ts">
	import { onDestroy } from 'svelte';
	import {
		answerQuestionsText,
		recommendedPicks,
		type RunQuestion
	} from '$lib/utils/run-questions';
	import { readSuggestionDraft, saveSuggestionDraft } from '$lib/utils/suggestion-drafts';
	import { foeAt } from '$lib/components/orbit/battle';
	import { lastLegOf } from '$lib/components/orbit/flight-log';
	import { playOn } from '$lib/components/orbit/on';
	import { pilotOf } from '$lib/components/orbit/pilots';
	import Speaker from '$lib/components/orbit/Speaker.svelte';

	/** What the run asked before it can go on (parseRunQuestions on its report). */
	export let questions: RunQuestion[] = [];
	export let runner = '';
	export let runId = '';
	export let sending = false;
	export let onSend: (text: string) => void = () => {};
	/** Inside a card that already says who asks (协作台): no header of its own, always open, and
	 * nothing to release — the answer goes to the member. */
	export let embedded = false;
	/** Start unfolded even on narrow viewports (e.g. inside an explicit in-port answer dialog). */
	export let startOpen = false;

	let picks: number[][] = [];
	/** The user's own words per question, in place of a choice or besides several. */
	let own: string[] = [];
	let note = '';
	let open = true;
	let restoredKey = '';
	$: questionsKey = `${runId}:${questions.map((item) => `${item.n}:${item.options.length}`).join(',')}`;
	$: if (questionsKey !== restoredKey) {
		restoredKey = questionsKey;
		restore(runId, questions);
	}
	/** With the games' touches on, the pilot asks in person, one question at a time. */
	$: who = !embedded && $playOn ? pilotOf(runner) : -1;
	let page = 0;
	let seen: number[] = [];
	$: if (who >= 0 && open && !seen.includes(page)) seen = [...seen, page];
	$: unseen = who >= 0 && open ? questions.length - seen.length : 0;
	$: missing = questions.filter((_, i) => !picks[i]?.length && !own[i]?.trim());

	// What was chosen before (typing hides the card, a reload drops the page), else what the run
	// recommends. Folded on a phone, where the card would push the report off the screen.
	function restore(run: string, items: RunQuestion[]) {
		const draft = readSuggestionDraft(run);
		const kept = draft.picks?.length === items.length ? draft.picks : recommendedPicks(items);
		picks = items.map((item, i) => kept[i].filter((pick) => pick < item.options.length));
		own = items.map((_, i) => draft.own?.[i] ?? '');
		note = draft.note ?? '';
		page = 0;
		seen = [];
		open = embedded || startOpen || (draft.open ?? !window.matchMedia?.('(max-width: 599px)').matches);
	}

	function pick(index: number, choice: number) {
		const chosen = picks[index];
		picks[index] = !questions[index].multi
			? [choice]
			: chosen.includes(choice)
				? chosen.filter((other) => other !== choice)
				: [...chosen, choice].sort((a, b) => a - b);
		// One answer per question: a choice takes the place of the words, and the words of a choice.
		if (!questions[index].multi) own[index] = '';
		saveSuggestionDraft(runId, { picks, own });
	}

	/** An answer given: on to the next question, once the choice was seen to take. */
	let turning: ReturnType<typeof setTimeout>;
	function goOn(index: number) {
		if (who < 0 || questions[index].multi || index + 1 >= questions.length) return;
		clearTimeout(turning);
		turning = setTimeout(() => page === index && (page = index + 1), 320);
	}
	onDestroy(() => clearTimeout(turning));

	function write(index: number) {
		if (!questions[index].multi && own[index].trim()) picks[index] = [];
		saveSuggestionDraft(runId, { picks, own });
	}

	const chosen = (item: RunQuestion, picked: number[], words = '') => {
		const parts = picked.map((index) => item.options[index]?.title).filter(Boolean);
		if (words.trim()) parts.push('自己写的');
		return parts.join('、') || '自己写的';
	};

	function toggle() {
		open = !open;
		saveSuggestionDraft(runId, { open });
	}
</script>

<div class="flex w-full min-w-0 flex-col gap-2.5" data-halo-run-questions>
	{#if who >= 0}
		<Speaker {who} foe={foeAt(runId, lastLegOf(runId)).art}>
			<svelte:fragment slot="side">
				{#if open && questions.length > 1}
					<span class="text-xs tabular-nums text-gray-500 dark:text-gray-400">{page + 1}/{questions.length}</span>
				{/if}
				<button
					type="button"
					class="workspace-chip touch !min-h-8 !py-1"
					aria-expanded={open}
					aria-controls="halo-run-questions"
					on:click={toggle}>{open ? '收起' : '打开选项'}</button
				>
			</svelte:fragment>
			{#if open}
				{questions[page]?.text}{#if questions[page]?.multi}<span class="ml-1 text-xs font-normal">（可多选）</span>{/if}
			{:else}
				有 {questions.length} 个问题想当面问你
			{/if}
		</Speaker>
	{:else if !embedded}
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<span class="inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold text-gray-900 dark:text-gray-50">
			<span class="size-2 shrink-0 rounded-full bg-amber-500" aria-hidden="true"></span>
			<span class="truncate">{runner} 等你确认 {questions.length} 个问题</span>
		</span>
		<button
			type="button"
			class="workspace-chip touch ml-auto !min-h-8 !py-1"
			aria-expanded={open}
			aria-controls="halo-run-questions"
			on:click={toggle}>{open ? '收起' : '打开选项'}</button
		>
	</div>
	{/if}
	{#if open}
		<div
			id={embedded ? undefined : 'halo-run-questions'}
			class={embedded ? 'space-y-2' : 'max-h-[min(24rem,42dvh)] space-y-2.5 overflow-y-auto overscroll-contain pr-0.5'}
		>
			{#each questions as item, index (item.n)}
				<fieldset
					class="min-w-0 {who >= 0
						? ''
						: 'space-y-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-overlay)]/85 p-2.5 dark:bg-white/[0.025]'}"
					disabled={sending}
					hidden={who >= 0 && index !== page}
				>
					<legend class={who >= 0 ? 'sr-only' : 'float-left mb-1.5 w-full px-0.5 text-sm font-medium leading-5 text-gray-900 dark:text-gray-50'}>
						{questions.length > 1 ? `${item.n}. ` : ''}{item.text}{#if item.multi}<span
								class="ml-1 text-xs font-normal text-gray-500 dark:text-gray-400">（可多选）</span
							>{/if}
					</legend>
					<div class={who >= 0 ? 'space-y-1.5' : 'clear-both space-y-1'}>
						{#each item.options as choice, i (i)}
							<label
								class="touch flex min-h-8 cursor-pointer items-start gap-2 border text-sm leading-5 transition hover:bg-gray-500/10 {who >= 0
									? 'rounded-xl border-[var(--surface-border-strong)] bg-[var(--surface-overlay)] px-3 py-2 has-checked:border-primary-500/60'
									: 'rounded-lg border-transparent px-2 py-1.5 has-checked:border-primary-500/25'} has-checked:bg-primary-500/10"
							>
								<input
									type={item.multi ? 'checkbox' : 'radio'}
									name={`halo-question-${runId}-${item.n}`}
									class="mt-0.5 size-4 shrink-0 accent-primary-600"
									checked={picks[index]?.includes(i)}
									on:change={() => {
										pick(index, i);
										goOn(index);
									}}
								/>
								<span class="min-w-0 flex-1 break-words text-gray-800 dark:text-gray-100">
									<span class="font-medium">{choice.key ? `${choice.key}. ` : ''}{choice.title}</span>{#if choice.on}<span
											class="ml-1.5 inline-block rounded-full bg-primary-500/12 px-1.5 py-px text-[11px] font-medium text-primary-700 dark:bg-primary-400/15 dark:text-primary-300">推荐</span
										>{/if}{#if choice.detail}<span
											class="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">{choice.detail}</span
										>{/if}
								</span>
							</label>
						{/each}
					</div>
					<textarea
						class="workspace-field mt-1.5 max-h-28 w-full resize-none"
						rows="1"
						maxlength="2000"
						aria-label={`自己写第 ${item.n} 题的回答`}
						placeholder={!item.options.length
							? '写下你的回答'
							: item.multi
								? '还有别的？自己写'
								: '都不合适？自己写'}
						bind:value={own[index]}
						on:input={() => write(index)}
						data-halo-question-own={item.n}
					></textarea>
				</fieldset>
			{/each}
			{#if who >= 0 && questions.length > 1}
				<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="第几个问题">
					{#each questions as item, index (item.n)}
						<button
							type="button"
							class="workspace-chip touch !min-h-8 !py-1 tabular-nums"
							aria-pressed={index === page}
							aria-label={`第 ${item.n} 题${missing.includes(item) ? '，还没选' : ''}`}
							on:click={() => (page = index)}>{item.n}{missing.includes(item) ? '' : ' ✓'}</button
						>
					{/each}
				</div>
			{/if}
			<textarea
				class="workspace-field max-h-28 w-full resize-none"
				rows="1"
				maxlength="2000"
				aria-label="补充要求，和选择一起发出"
				placeholder="补充要求（可不填）"
				disabled={sending}
				bind:value={note}
				on:input={() => saveSuggestionDraft(runId, { note })}
			></textarea>
		</div>
	{/if}
	<div class="flex flex-wrap items-center gap-2">
		{#if unseen}
			<!-- what is not seen yet may hold a release: nothing is confirmed before -->
			<button
				type="button"
				class="workspace-primary-button touch !min-h-8 px-3 !py-1 text-xs"
				on:click={() => (page = questions.findIndex((_, i) => !seen.includes(i)))}>下一题</button
			>
		{:else}
			{#each embedded ? [false] : [false, true] as release (release)}
				<button
					type="button"
					class="{release ? 'workspace-chip !min-h-8 !py-1' : 'workspace-primary-button !min-h-8 px-3 !py-1 text-xs'} touch"
					data-release={release ? '' : undefined}
					title={embedded ? '发给提问的成员，它会接着做' : release ? '发回同一个会话接着做，等于同意按发布流程发布' : '发回同一个会话接着做'}
					aria-label={embedded ? '就这样回答' : release ? '确认并发布（同意按发布流程发布）' : '确认并继续'}
					disabled={sending || missing.length > 0}
					aria-busy={sending}
					on:click={() => onSend(answerQuestionsText(questions, picks, { release, own, note }))}
					>{embedded ? (sending ? '发送中…' : '就这样回答') : release ? '确认并发布' : '确认并继续'}</button
				>
			{/each}
		{/if}
		<!-- folded, this is all one sees of the choices: in full, before the buttons, for one may be a release -->
		<span
			class="min-w-0 text-xs text-gray-500 dark:text-gray-400 {!open && !missing.length ? 'order-first basis-full leading-5' : 'flex-1 truncate'}"
			role="status"
		>
			{#if unseen}
				还有 {unseen} 题没看
			{:else if missing.length}
				第 {missing.map((item) => item.n).join('、')} 题还没选
			{:else if !open}
				已选：{questions.map((item, i) => chosen(item, picks[i] ?? [], own[i] ?? '')).join('；')}
			{/if}
		</span>
	</div>
</div>

<style>
	/* 40px to tap on touch screens; scoped to outrank .workspace-chip's own min-h-9. */
	@media (hover: none) and (pointer: coarse) {
		.touch {
			min-height: 2.5rem;
		}
	}
</style>
