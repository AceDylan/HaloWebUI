<script lang="ts">
	import { createEventDispatcher } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { answerDiscussion, interjectDiscussion, type DiscussAsk } from '$lib/apis/discussions';

	/**
	 * 开聊前先问一句: at most two questions with options that would change the conclusion. One tap answers
	 * (and may be changed) while the models talk; nothing waits for it. Untapped, the discussion goes by
	 * the marked option and the conclusion says so. `withNote`: a line of the user's own as well, where
	 * the page has no box for it (the card in a chat).
	 */
	export let chatId: string;
	export let ask: DiscussAsk;
	export let withNote = false;

	const dispatch = createEventDispatcher<{ change: void }>();
	let busy = '';
	let note = '';

	$: questions = ask.clarify?.status === 'done' ? (ask.clarify.questions ?? []) : [];
	$: open = ask.status === 'running' && !!ask.executionId;
	$: notes = withNote ? (ask.interjections ?? []) : [];

	const send = async (what: string, work: () => Promise<unknown>) => {
		if (busy) return false;
		busy = what;
		try {
			await work();
			dispatch('change');
			return true;
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
			return false;
		} finally {
			busy = '';
		}
	};
	const pick = async (question: string, option: number) => {
		const ok = await send(`${question}.${option}`, () =>
			answerDiscussion(localStorage.token, chatId, ask.id, ask.executionId ?? '', question, option)
		);
		if (!ok) return;
		// shown at once; the next read of the discussion says the same
		const item = questions.find((q) => q.id === question);
		if (item) item.answer = option;
		ask = ask;
	};
	const add = async () => {
		const text = note.trim();
		if (!text) return;
		if (await send('note', () => interjectDiscussion(localStorage.token, chatId, text, ask.id, ask.executionId ?? ''))) note = '';
	};
</script>

{#if questions.length || (withNote && open)}
	<section class="cl {withNote ? '' : 'dc-section px-4 py-3'}" aria-label="讨论前问你的" data-discuss-clarify={open ? 'open' : 'closed'}>
		{#if questions.length && open}
			<p class="cl-head">想先问你一句，不耽误他们开始；不点就按标着「常见」的谈</p>
		{/if}
		{#each questions as q (q.id)}
			<div class="cl-q" data-clarify-question={q.id}>
				{#if open}
					<span class="cl-text">{q.text}</span>
					<div class="cl-options" role="radiogroup" aria-label={q.text}>
						{#each q.options as option, i}
							<button
								type="button"
								role="radio"
								aria-checked={q.answer === i}
								class="cl-option"
								disabled={!!busy}
								on:click={() => pick(q.id, i)}
								data-clarify-option="{q.id}.{i}"
								>{option}{#if i === q.usual && (q.answer === null || q.answer === undefined)}<em>常见</em>{/if}</button
							>
						{/each}
					</div>
				{:else}
					<span class="cl-text"
						>{q.text}
						{#if q.answer !== null && q.answer !== undefined}<b>{q.options[q.answer]}</b>{:else}<span class="cl-assumed"
								>你没选，按「{q.options[q.usual]}」谈的</span
							>{/if}</span
					>
				{/if}
			</div>
		{/each}
		{#each notes as item}
			<p class="cl-said"><span>你补充</span>{item.text}</p>
		{/each}
		{#if withNote && open}
			<form class="cl-note" on:submit|preventDefault={add}>
				<input bind:value={note} maxlength="1000" placeholder="补一句，他们下一轮会看到" aria-label="给讨论补一句话" data-clarify-note />
				<button type="submit" class="tm-btn-ghost !px-2.5 !py-1 !text-xs" disabled={!note.trim() || !!busy}
					>{busy === 'note' ? '发送中…' : '补充'}</button
				>
			</form>
		{/if}
	</section>
{/if}

<style>
	.cl {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.6rem;
		font-size: 12.5px;
		line-height: 1.55;
		color: hsl(var(--tm-ink) / 0.88);
		overflow-wrap: anywhere;
	}
	.cl p {
		margin: 0;
	}
	.cl-head {
		font-size: 11.5px;
		color: hsl(var(--tm-muted));
	}
	.cl-q {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}
	.cl-text {
		font-weight: 550;
		color: hsl(var(--tm-ink));
	}
	.cl-text b {
		font-weight: 650;
	}
	.cl-assumed {
		font-weight: 400;
		color: hsl(var(--tm-muted));
	}
	.cl-options {
		display: flex;
		flex-wrap: wrap;
		gap: 0.4rem;
	}
	.cl-option {
		min-height: 2.25rem;
		padding: 0.3rem 0.8rem;
		border: 1px solid hsl(var(--tm-line-strong));
		border-radius: 999px;
		background: hsl(var(--tm-surface));
		color: hsl(var(--tm-ink));
		text-align: left;
		transition:
			border-color 0.15s ease,
			background 0.15s ease;
	}
	.cl-option:hover {
		border-color: hsl(var(--tm-accent) / 0.6);
	}
	.cl-option[aria-checked='true'] {
		border-color: hsl(var(--tm-accent));
		background: hsl(var(--tm-accent) / 0.12);
		font-weight: 600;
	}
	.cl-option em {
		margin-left: 0.4rem;
		font-size: 10.5px;
		font-style: normal;
		color: hsl(var(--tm-muted));
	}
	.cl-said > span {
		margin-right: 0.4rem;
		color: hsl(var(--tm-muted));
	}
	.cl-note {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.cl-note input {
		min-width: 0;
		flex: 1;
		min-height: 2.25rem;
		padding: 0.3rem 0.75rem;
		border: 1px solid hsl(var(--tm-line));
		border-radius: 0.75rem;
		background: hsl(var(--tm-surface));
		font-size: 13px;
		outline: none;
	}
	.cl-note input:focus-visible {
		border-color: hsl(var(--tm-accent) / 0.6);
	}
</style>
