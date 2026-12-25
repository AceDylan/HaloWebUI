<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';

	import { runnerSideChatThread, type RunnerSideChat } from '$lib/apis/hermes';
	import XMark from '$lib/components/icons/XMark.svelte';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import { chatId, runnerSideChat } from '$lib/stores';
	import { backgroundRunnerLabel } from '$lib/utils/runner-stop';
	import { listenViewport } from './MessageInput/composer-panel';

	// 旁聊: questions about a background run while it works. Hermes answers from the run's own
	// record (gateway/runner_sidechat.py) without telling it, and keeps the conversation with the
	// run, so it is still here after a reload and in the task's next round.
	//
	// Beside the chat where there is room for both (the Fold's inner screen has), a sheet over its
	// lower part on a phone, above the keyboard.

	/** How much of the chat's width the panel takes; 0 when it is a sheet or closed. */
	export let dockWidth = 0;

	const DOCK_FROM = 700;
	const POLL_MS = 3000;
	const STARTERS = ['现在做到哪一步了？', '用大白话说说它在做什么', '会影响我现有的数据吗？'];

	let list: HTMLElement | null = null;
	let field: HTMLTextAreaElement | null = null;
	let available = 0;
	let sheet = '';

	let thread: RunnerSideChat | null = null;
	let loading = false;
	/** The question on its way, until Hermes' own copy of it is here. */
	let asking = '';
	let draft = '';
	let problem = '';
	let shownFor = '';
	/** Whose thread and draft these are: kept while the panel is closed. */
	let lastRun = '';
	let poll: ReturnType<typeof setTimeout> | null = null;

	$: run = $runnerSideChat && $runnerSideChat.chat_id === $chatId ? $runnerSideChat : null;
	$: docked = available >= DOCK_FROM;
	$: dockWidth = run && docked ? Math.round(Math.min(400, Math.max(300, available * 0.36))) : 0;
	$: if ((run?.run_id ?? '') !== shownFor) void show(run?.run_id ?? '');
	$: exchanges = thread?.exchanges ?? [];
	$: waiting = Boolean(asking) || unanswered(thread);

	async function show(runId: string) {
		shownFor = runId;
		if (poll) clearTimeout(poll);
		if (!runId) return;
		if (runId !== lastRun) {
			thread = null;
			asking = draft = '';
		}
		lastRun = runId;
		problem = '';
		await load();
		place();
		await toEnd();
		// Not on a touch screen: the keyboard would cover what was asked before.
		if (!touch()) field?.focus();
	}

	const touch = () => window.matchMedia?.('(hover: none) and (pointer: coarse)').matches ?? false;

	async function load() {
		const target = run;
		if (!target) return;
		loading = !thread;
		try {
			const read = await runnerSideChatThread(localStorage.token, target);
			if (target.run_id !== shownFor) return;
			const grown = said(read) !== said(thread);
			thread = read;
			problem = '';
			if (grown) await toEnd();
		} catch (error) {
			if (target.run_id === shownFor) problem = String(error);
		} finally {
			if (target.run_id === shownFor) {
				loading = false;
				follow();
			}
		}
	}

	const unanswered = (of: RunnerSideChat | null) =>
		(of?.exchanges ?? []).some((entry) => !entry.answer && !entry.error);
	const said = (of: RunnerSideChat | null) =>
		(of?.exchanges ?? []).filter((entry) => entry.answer || entry.error).length;

	// A question asked before a reload, or whose request broke off (a phone locking its screen), is
	// still answered over there.
	function follow() {
		if (poll) clearTimeout(poll);
		if (!asking && unanswered(thread)) poll = setTimeout(() => void load(), POLL_MS);
	}

	async function ask(question: string) {
		const target = run;
		const text = question.trim();
		if (!target || !text || waiting) return;
		if (poll) clearTimeout(poll);
		asking = text;
		draft = problem = '';
		await toEnd();
		let failed = '';
		try {
			const answered = await runnerSideChatThread(localStorage.token, target, text);
			if (target.run_id === lastRun) thread = answered;
		} catch (error) {
			failed = String(error);
		}
		if (target.run_id !== lastRun) return;
		asking = '';
		if (failed) {
			const before = thread?.exchanges.length ?? 0;
			await load();
			// Not taken: back in the field to send again.
			if ((thread?.exchanges.length ?? 0) <= before) {
				draft ||= text;
				problem = failed;
			}
		}
		await toEnd();
		if (!touch()) field?.focus();
	}

	async function toEnd() {
		await tick();
		if (list) list.scrollTop = list.scrollHeight;
	}

	const close = () => runnerSideChat.set(null);

	function onKey(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.stopPropagation();
			close();
		} else if (
			event.key === 'Enter' &&
			event.target === field &&
			!event.shiftKey &&
			!event.isComposing &&
			!touch()
		) {
			event.preventDefault();
			void ask(draft);
		}
	}

	// The sheet stands on the keyboard, not under it: the keyboard takes part of the visual
	// viewport and leaves the layout as it is.
	function place() {
		const view = window.visualViewport;
		const height = view?.height ?? window.innerHeight;
		const below = Math.max(0, window.innerHeight - height - (view?.offsetTop ?? 0));
		sheet = `bottom: ${Math.round(below)}px; height: ${Math.round(Math.min(height - 8, window.innerHeight * 0.68))}px;`;
	}

	let observer: ResizeObserver | null = null;
	onMount(() => {
		const container = document.getElementById('chat-container');
		const measure = () => {
			available = container?.getBoundingClientRect().width ?? window.innerWidth;
			place();
		};
		measure();
		if (container && typeof ResizeObserver !== 'undefined') {
			observer = new ResizeObserver(measure);
			observer.observe(container);
		}
		listenViewport(true, place);
	});
	onDestroy(() => {
		if (poll) clearTimeout(poll);
		observer?.disconnect();
		listenViewport(false, place);
	});
</script>

{#if run}
	<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
	<section
		class="z-30 flex min-h-0 flex-col bg-[var(--surface-base)] dark:bg-[var(--surface-raised)] {docked
			? 'absolute inset-y-0 right-0 border-l border-[var(--surface-border-strong)]'
			: 'fixed inset-x-0 rounded-t-2xl border-t border-[var(--surface-border-strong)] shadow-2xl'}"
		style={docked ? `width: ${dockWidth}px;` : sheet}
		aria-label="旁聊"
		data-halo-side-chat={docked ? 'dock' : 'sheet'}
		on:keydown={onKey}
	>
		<header class="flex shrink-0 items-center gap-2 px-4 pb-2 pt-3">
			<div class="min-w-0 flex-1">
				<h2 class="font-display text-sm font-semibold text-gray-900 dark:text-gray-50">旁聊</h2>
				<p class="text-xs text-gray-500 dark:text-gray-400">
					{backgroundRunnerLabel(run.agent)}{thread
						? thread.running
							? ' 正在执行'
							: ' 这一轮已结束'
						: ''}，这里说的话不会影响任务
				</p>
			</div>
			<button
				type="button"
				class="side-close flex size-9 shrink-0 items-center justify-center rounded-xl text-gray-500 transition hover:bg-gray-500/10 hover:text-gray-900 dark:text-gray-400 dark:hover:text-gray-50"
				aria-label="关闭旁聊"
				on:click={close}
			>
				<XMark className="size-4" />
			</button>
		</header>

		<div
			bind:this={list}
			class="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-2"
			role="log"
			aria-live="polite"
			aria-busy={waiting}
		>
			{#each exchanges as entry (entry.id)}
				<article class="space-y-2">
					<p class="side-question">{entry.question}</p>
					{#if entry.answer}
						<ReportMarkdown id={`side-${entry.id}`} content={entry.answer} />
					{:else if entry.error}
						<p class="text-sm text-amber-700 dark:text-amber-300">{entry.error}</p>
						<button
							type="button"
							class="workspace-chip"
							disabled={waiting}
							on:click={() => ask(entry.question)}>再问一次</button
						>
					{:else}
						<p class="text-sm text-gray-500 dark:text-gray-400">正在看任务的进度，马上回答…</p>
					{/if}
				</article>
			{/each}
			{#if asking}
				<article class="space-y-2">
					<p class="side-question">{asking}</p>
					<p class="text-sm text-gray-500 dark:text-gray-400">正在看任务的进度，马上回答…</p>
				</article>
			{:else if loading}
				<p class="text-sm text-gray-500 dark:text-gray-400">读取中…</p>
			{:else if !exchanges.length && !problem}
				<p class="text-sm leading-6 text-gray-700 dark:text-gray-200">
					想到什么就问，可以接着追问。回答依据这个任务的进度和报告；要改任务的要求，用「补充」或「马上改」。
				</p>
				<div class="flex flex-wrap gap-1.5">
					{#each STARTERS as starter (starter)}
						<button type="button" class="workspace-chip" on:click={() => ask(starter)}
							>{starter}</button
						>
					{/each}
				</div>
			{/if}
		</div>

		{#if problem}
			<p class="shrink-0 px-4 pt-2 text-xs text-red-600 dark:text-red-400" role="alert">
				{problem}
			</p>
		{/if}
		<form
			class="flex shrink-0 items-end gap-2 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]"
			on:submit|preventDefault={() => ask(draft)}
		>
			<textarea
				bind:this={field}
				bind:value={draft}
				class="workspace-field max-h-32 min-h-10 flex-1 resize-none"
				rows="2"
				maxlength="4000"
				placeholder="问问这个任务…"
				aria-label="旁聊问题"
			></textarea>
			<button
				type="submit"
				class="workspace-primary-button min-h-10"
				disabled={waiting || !draft.trim()}>{waiting ? '回答中' : '问'}</button
			>
		</form>
	</section>
{/if}

<style>
	.side-question {
		width: fit-content;
		max-width: 88%;
		margin-left: auto;
		padding: 0.5rem 0.75rem;
		border-radius: 0.875rem;
		background: var(--surface-overlay);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		color: var(--color-gray-900);
		font-size: 0.875rem;
		line-height: 1.5;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	:global(.dark) .side-question {
		color: var(--color-gray-50);
	}
	@media (hover: none) and (pointer: coarse) {
		.side-close {
			width: 2.5rem;
			height: 2.5rem;
		}
	}
</style>
