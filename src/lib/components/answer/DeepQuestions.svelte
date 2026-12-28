<script lang="ts">
	import { onMount, tick } from 'svelte';
	import type { AnswerRun } from '$lib/apis/answers';

	/**
	 * 深度研究 before it searches: the questions the subject was split into, for the user to edit,
	 * drop and add to. Nothing is searched until 「开始查」. What was edited stays with this tab, so
	 * coming back to the page (a phone drops a tab it does not show) does not lose it.
	 */
	export let chatId: string;
	export let run: AnswerRun;
	export let busy = false;
	export let onConfirm: (questions: string[]) => void | Promise<void>;

	type Row = { key: number; text: string };
	const store = `halo.deep-questions.${chatId}`;
	const QUESTION_CHARS = 200;
	let next = 0;
	const rowsOf = (texts: string[]): Row[] => texts.map((text) => ({ key: next++, text }));
	const kept = (): string[] | null => {
		try {
			const saved = JSON.parse(sessionStorage.getItem(store) || 'null');
			return Array.isArray(saved) && saved.every((t) => typeof t === 'string') ? saved : null;
		} catch {
			return null;
		}
	};

	let rows: Row[] = rowsOf(kept() ?? run.deep?.questions.map((q) => q.text) ?? []);
	let list: HTMLElement;

	$: limits = run.deep?.limits;
	$: most = limits?.questions ?? 6;
	$: wanted = rows.map((r) => r.text.replace(/\s+/g, ' ').trim()).filter(Boolean);
	$: keep(rows);

	const keep = (current: Row[]) => {
		try {
			sessionStorage.setItem(store, JSON.stringify(current.map((r) => r.text)));
		} catch {
			// storage unavailable: the page still works
		}
	};

	const grow = (node: HTMLTextAreaElement) => {
		const fit = () => {
			node.style.height = 'auto';
			node.style.height = `${node.scrollHeight}px`;
		};
		fit();
		node.addEventListener('input', fit);
		// folding or unfolding the phone changes how the lines break
		const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
		if (watch && node.parentElement) watch.observe(node.parentElement);
		return {
			destroy() {
				node.removeEventListener('input', fit);
				watch?.disconnect();
			}
		};
	};
	const focusLast = async () => {
		await tick();
		const fields = list?.querySelectorAll('textarea');
		fields?.[fields.length - 1]?.focus();
	};
	const add = () => {
		if (rows.length >= most) return;
		rows = [...rows, ...rowsOf([''])];
		focusLast();
	};
	const drop = (key: number) => (rows = rows.filter((r) => r.key !== key));
	const start = async () => {
		if (busy || !wanted.length) return;
		await onConfirm(wanted);
	};
	onMount(() => {
		if (!rows.length) rows = rowsOf(['']);
	});
</script>

<section class="tm-card tm-rise flex flex-col gap-3 p-4 sm:p-5" aria-labelledby="ad-deep-questions" data-deep-questions>
	<header class="flex flex-col gap-1">
		<h2 id="ad-deep-questions" class="tm-display text-base font-semibold text-gray-900 dark:text-gray-50">先看看要查的小问题</h2>
		<p class="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
			可以改、删、加，最多 {most} 个。你点「开始查」之前不会联网搜索。
		</p>
		{#if run.plan.note}
			<p class="text-xs leading-relaxed text-amber-600 dark:text-amber-300" data-deep-plan-note>{run.plan.note}</p>
		{/if}
	</header>

	<ol class="flex flex-col gap-2" bind:this={list}>
		{#each rows as row, i (row.key)}
			<li class="ad-question" data-deep-question>
				<span class="tm-num ad-question-n" aria-hidden="true">{i + 1}</span>
				<textarea
					rows="1"
					maxlength={QUESTION_CHARS}
					bind:value={row.text}
					use:grow
					disabled={busy}
					aria-label="第 {i + 1} 个小问题"
					placeholder="写一个要查清的问题"
					on:keydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
							e.preventDefault();
							start();
						} else if (e.key === 'Enter' && !e.isComposing) {
							e.preventDefault();
						}
					}}
				/>
				<button type="button" class="ad-question-drop" aria-label="删掉第 {i + 1} 个小问题" disabled={busy || rows.length === 1} on:click={() => drop(row.key)} data-deep-drop
					><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
						><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg
					></button
				>
			</li>
		{/each}
	</ol>

	<div class="flex flex-wrap items-center gap-2">
		<button type="button" class="tm-btn-ghost ad-touch" disabled={busy || rows.length >= most} on:click={add} data-deep-add>＋ 加一个</button>
		<button type="button" class="tm-btn-primary ad-touch ml-auto" disabled={busy || !wanted.length} on:click={start} data-deep-start>
			{#if busy}
				<span class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden="true" />开始中…
			{:else}
				开始查 {wanted.length} 个
			{/if}
		</button>
	</div>
	{#if limits}
		<p class="text-2xs leading-relaxed text-gray-500 dark:text-gray-500">
			最多分 {limits.rounds} 轮、搜 {limits.searches} 次、读 {limits.sources} 篇，查资料不超过 {Math.round(limits.seconds / 60)} 分钟。可以离开这个页面，写完会留在「我的精答」里。
		</p>
	{/if}
</section>
