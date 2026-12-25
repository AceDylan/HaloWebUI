<script lang="ts">
	import {
		answerQuestionsText,
		recommendedPicks,
		type RunQuestion
	} from '$lib/utils/run-questions';
	import { readSuggestionDraft, saveSuggestionDraft } from '$lib/utils/suggestion-drafts';

	/** What the run asked before it can go on (parseRunQuestions on its report). */
	export let questions: RunQuestion[] = [];
	export let runner = '';
	export let runId = '';
	export let sending = false;
	export let onSend: (text: string) => void = () => {};

	let picks: number[][] = [];
	/** The user's own words per question, in place of a choice or besides several. */
	let own: string[] = [];
	let note = '';
	let open = true;
	$: restore(runId, questions);
	$: missing = questions.filter((_, i) => !picks[i]?.length && !own[i]?.trim());

	// What was chosen before (typing hides the card, a reload drops the page), else what the run
	// recommends. Folded on a phone, where the card would push the report off the screen.
	function restore(run: string, items: RunQuestion[]) {
		const draft = readSuggestionDraft(run);
		const kept = draft.picks?.length === items.length ? draft.picks : recommendedPicks(items);
		picks = items.map((item, i) => kept[i].filter((pick) => pick < item.options.length));
		own = items.map((_, i) => draft.own?.[i] ?? '');
		note = draft.note ?? '';
		open = draft.open ?? !window.matchMedia?.('(max-width: 599px)').matches;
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

	function write(index: number) {
		if (!questions[index].multi && own[index].trim()) picks[index] = [];
		saveSuggestionDraft(runId, { picks, own });
	}

	const chosen = (item: RunQuestion, picked: number[]) =>
		picked.map((index) => item.options[index].title).join('、') || '自己写的';

	function toggle() {
		open = !open;
		saveSuggestionDraft(runId, { open });
	}
</script>

<div class="flex w-full min-w-0 flex-col gap-2" data-halo-run-questions>
	<div class="flex min-w-0 flex-wrap items-center gap-1.5">
		<span class="min-w-0 text-sm font-medium text-gray-900 dark:text-gray-50">
			{runner} 等你确认 {questions.length} 个问题
		</span>
		<button
			type="button"
			class="workspace-chip touch ml-auto"
			aria-expanded={open}
			aria-controls="halo-run-questions"
			on:click={toggle}>{open ? '收起' : '打开选项'}</button
		>
	</div>
	{#if open}
		<div
			id="halo-run-questions"
			class="max-h-[min(24rem,42dvh)] space-y-4 overflow-y-auto overscroll-contain"
		>
			{#each questions as item, index (item.n)}
				<fieldset class="min-w-0" disabled={sending}>
					<legend class="mb-1 px-1.5 text-sm leading-5 text-gray-900 dark:text-gray-50">
						{questions.length > 1 ? `${item.n}. ` : ''}{item.text}{#if item.multi}<span
								class="text-gray-500 dark:text-gray-400">（可多选）</span
							>{/if}
					</legend>
					{#each item.options as choice, i (i)}
						<label
							class="touch flex min-h-8 cursor-pointer items-start gap-2 rounded-lg px-1.5 py-1.5 text-sm leading-5 hover:bg-gray-500/10 has-checked:bg-primary-500/10"
						>
							<input
								type={item.multi ? 'checkbox' : 'radio'}
								name={`halo-question-${runId}-${item.n}`}
								class="mt-0.5 size-4 shrink-0 accent-primary-600"
								checked={picks[index]?.includes(i)}
								on:change={() => pick(index, i)}
							/>
							<span class="min-w-0 flex-1 break-words text-gray-800 dark:text-gray-100">
								{choice.key ? `${choice.key}. ` : ''}{choice.title}{#if choice.on}<span
										class="ml-1 text-xs text-primary-700 dark:text-primary-300">推荐</span
									>{/if}{#if choice.detail}<span
										class="block text-xs text-gray-500 dark:text-gray-400">{choice.detail}</span
									>{/if}
							</span>
						</label>
					{/each}
					<textarea
						class="workspace-field mt-1 max-h-28 w-full resize-none"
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
	<div class="flex flex-wrap items-center gap-1.5">
		{#each [false, true] as release (release)}
			<button
				type="button"
				class="{release ? 'workspace-chip' : 'workspace-primary-button px-3 text-xs'} touch"
				data-release={release ? '' : undefined}
				title={release ? '发回同一个会话接着做，等于同意按发布流程发布' : '发回同一个会话接着做'}
				aria-label={release ? '确认并发布（同意按发布流程发布）' : '确认并继续'}
				disabled={sending || missing.length > 0}
				aria-busy={sending}
				on:click={() => onSend(answerQuestionsText(questions, picks, { release, own, note }))}
				>{release ? '确认并发布' : '确认并继续'}</button
			>
		{/each}
		<span class="min-w-0 text-xs text-gray-500 dark:text-gray-400" role="status">
			{#if missing.length}
				第 {missing.map((item) => item.n).join('、')} 题还没选
			{:else if !open}
				已选：{questions.map((item, i) => chosen(item, picks[i])).join('；')}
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
