<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';

	import {
		getHermesRouting,
		runnerSideChatThread,
		saveHermesAuxTask,
		type HermesRoutingSnapshot,
		type RunnerSideChat
	} from '$lib/apis/hermes';
	import XMark from '$lib/components/icons/XMark.svelte';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import { chatId, runnerSideChat, user } from '$lib/stores';
	import { isOAuthModelId, modelLabel } from '$lib/utils/hermes-routing';
	import { backgroundRunnerLabel } from '$lib/utils/runner-stop';
	import { listenViewport } from './MessageInput/composer-panel';

	// 旁聊: questions about a background run while it works. Hermes answers from the run's own
	// record (gateway/runner_sidechat.py) without telling it, and keeps the conversation with the
	// run, so it is still here after a reload and in the task's next round.
	//
	// Responsive presentation across form factors:
	// - Phone (<600px): dimmed bottom sheet with grabber, rounded top, keyboard-aware height.
	// - Foldable / small tablet (600-959px): floating right overlay drawer so the chat stays wide.
	// - Compact & wide desktop (>=960px): docked right split pane beside the chat.

	/** How much of the chat's width the panel takes; 0 when it is a sheet, drawer or closed. */
	export let dockWidth = 0;

	const DRAWER_FROM = 600;
	const DOCK_FROM = 960;
	const POLL_MS = 3000;
	const STARTERS = ['现在做到哪一步了？', '用大白话说说它在做什么', '会影响我现有的数据吗？'];

	type LayoutMode = 'sheet' | 'drawer' | 'dock';

	let list: HTMLElement | null = null;
	let field: HTMLTextAreaElement | null = null;
	let available = 0;
	let sheet = '';
	let drawerStyle = '';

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

	// The model that answers: 设置 → Hermes → 后台任务 → 任务旁聊, changed from here. Hermes reads it
	// for every question, so the next one already goes to the new model.
	const TASK = 'runner_side_chat';
	let routing: HermesRoutingSnapshot | null = null;
	let picked = '';
	let switching = false;
	let switched = false;

	$: run = $runnerSideChat && $runnerSideChat.chat_id === $chatId ? $runnerSideChat : null;
	$: mode = (
		available >= DOCK_FROM ? 'dock' : available >= DRAWER_FROM ? 'drawer' : 'sheet'
	) as LayoutMode;
	$: docked = mode === 'dock';
	$: dockWidth = run && docked ? Math.round(Math.min(420, Math.max(320, available * 0.34))) : 0;
	$: if ((run?.run_id ?? '') !== shownFor) void show(run?.run_id ?? '');
	$: exchanges = thread?.exchanges ?? [];
	$: waiting = Boolean(asking) || unanswered(thread);
	$: slot = routing?.routing.auxiliary[TASK] ?? null;
	$: modelIds = (routing?.models ?? []).map((model) => model.id);
	$: gatewayModels = modelIds.filter((id) => !isOAuthModelId(id));
	$: accountModels = modelIds.filter(isOAuthModelId);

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
		void loadModels();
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

	// Read again on every opening: 设置 or another device may have changed it. Without it (not an
	// admin, an older Hermes) the panel has no picker and answers as before.
	async function loadModels() {
		switched = false;
		if ($user?.role !== 'admin' || switching) return;
		try {
			const read = await getHermesRouting(localStorage.token);
			if (!switching) adopt(read);
		} catch (error) {
			console.warn('side chat models:', error);
		}
	}

	function adopt(read: HermesRoutingSnapshot) {
		routing = read;
		picked = read.routing.auxiliary[TASK]?.model ?? '';
	}

	async function pickModel() {
		const before = slot;
		if (!before || switching || picked === before.model) return;
		switching = true;
		switched = false;
		problem = '';
		try {
			// A fallback that becomes the first choice trades places with it, so there still is one.
			const fallback = before.fallback
				.map((id) => (id === picked ? before.model : id))
				.filter(Boolean);
			adopt(
				await saveHermesAuxTask(localStorage.token, TASK, {
					model: picked,
					fallback: picked ? fallback : []
				})
			);
			switched = true;
		} catch (error) {
			picked = before.model;
			problem = `模型没换成：${error instanceof Error ? error.message : error}`;
		} finally {
			switching = false;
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
		if (!target || !text || waiting || switching) return;
		if (poll) clearTimeout(poll);
		asking = text;
		draft = problem = '';
		switched = false;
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

	// Keep the sheet and overlay drawer clear of the virtual keyboard on touch screens.
	function place() {
		const view = window.visualViewport;
		const height = view?.height ?? window.innerHeight;
		const below = Math.max(0, window.innerHeight - height - (view?.offsetTop ?? 0));
		const sheetMax = Math.round(Math.min(height - 20, window.innerHeight * 0.78));
		sheet = `bottom: ${Math.round(below)}px; height: ${Math.max(260, sheetMax)}px;`;
		const drawerWidth = Math.round(Math.min(420, Math.max(320, (available || window.innerWidth) - 48)));
		const drawerBottom = Math.round(below + 12);
		const drawerMaxH = Math.max(280, Math.round(height - 24));
		drawerStyle = `width: ${drawerWidth}px; bottom: ${drawerBottom}px; max-height: ${drawerMaxH}px;`;
	}

	let observer: ResizeObserver | null = null;
	let onWindowResize: (() => void) | null = null;
	onMount(() => {
		const container = document.getElementById('chat-container');
		const measure = () => {
			available = container?.getBoundingClientRect().width || window.innerWidth;
			place();
		};
		measure();
		onWindowResize = measure;
		window.addEventListener('resize', measure);
		if (container && typeof ResizeObserver !== 'undefined') {
			observer = new ResizeObserver(measure);
			observer.observe(container);
		}
		listenViewport(true, place);
	});
	onDestroy(() => {
		if (poll) clearTimeout(poll);
		observer?.disconnect();
		if (onWindowResize) window.removeEventListener('resize', onWindowResize);
		listenViewport(false, place);
	});
</script>

{#if run}
	{#if mode !== 'dock'}
		<button
			type="button"
			class="fixed inset-0 z-40 cursor-default bg-black/35 dark:bg-black/55"
			aria-label="关闭旁聊遮罩"
			data-halo-side-chat-backdrop
			on:click={close}
		></button>
	{/if}
	<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
	<section
		class="flex min-h-0 flex-col bg-[var(--surface-base)] dark:bg-[var(--surface-raised)] {mode === 'dock'
			? 'absolute inset-y-0 right-0 z-30 border-l border-[var(--surface-border-strong)]'
			: mode === 'drawer'
				? 'fixed top-3 right-3 z-50 overflow-hidden rounded-2xl border border-[var(--surface-border-strong)] shadow-2xl'
				: 'fixed inset-x-0 z-50 overflow-hidden rounded-t-[1.5rem] border-t border-[var(--surface-border-strong)] shadow-2xl'}"
		style={mode === 'dock' ? `width: ${dockWidth}px;` : mode === 'drawer' ? drawerStyle : sheet}
		aria-label="旁聊"
		data-halo-side-chat={mode}
		on:keydown={onKey}
	>
		{#if mode === 'sheet'}
			<div class="flex shrink-0 justify-center pt-2.5 pb-0.5" aria-hidden="true">
				<span class="h-1 w-10 rounded-full bg-gray-400/45 dark:bg-white/20"></span>
			</div>
		{/if}
		<header
			class="flex shrink-0 items-center gap-2.5 border-b border-[var(--surface-border)] px-4 {mode ===
			'sheet'
				? 'pt-1.5 pb-3'
				: 'py-3'}"
		>
			<div class="min-w-0 flex-1">
				<div class="flex items-center gap-2">
					<span
						class="size-2 shrink-0 rounded-full {thread
							? thread.running
								? 'bg-emerald-500'
								: 'bg-gray-400 dark:bg-gray-500'
							: 'bg-sky-500/80'}"
						aria-hidden="true"
					></span>
					<h2 class="font-display text-sm font-semibold text-gray-900 dark:text-gray-50">旁聊</h2>
					<span
						class="truncate rounded-full bg-gray-500/10 px-2 py-0.5 text-[11px] font-medium text-gray-600 dark:bg-white/[0.07] dark:text-gray-300"
					>
						{backgroundRunnerLabel(run.agent)}{thread
							? thread.running
								? ' 正在执行'
								: ' 这一轮已结束'
							: ''}
					</span>
				</div>
				<p class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
					这里说的话不会影响任务本身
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
			class="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-3.5"
			role="log"
			aria-live="polite"
			aria-busy={waiting}
		>
			{#each exchanges as entry (entry.id)}
				<article class="space-y-2.5">
					<p class="side-question">{entry.question}</p>
					{#if entry.answer}
						<div class="side-answer">
							<ReportMarkdown id={`side-${entry.id}`} content={entry.answer} />
						</div>
					{:else if entry.error}
						<div class="side-answer space-y-2">
							<p class="text-sm text-amber-700 dark:text-amber-300">{entry.error}</p>
							<button
								type="button"
								class="workspace-chip"
								disabled={waiting}
								on:click={() => ask(entry.question)}>再问一次</button
							>
						</div>
					{:else}
						<p class="side-pending">正在看任务的进度，马上回答…</p>
					{/if}
				</article>
			{/each}
			{#if asking && !unanswered(thread)}
				<article class="space-y-2.5">
					<p class="side-question">{asking}</p>
					<p class="side-pending">正在看任务的进度，马上回答…</p>
				</article>
			{:else if loading}
				<p class="side-pending">读取中…</p>
			{:else if !exchanges.length && !problem}
				<div
					class="rounded-2xl border border-[var(--surface-border)] bg-gray-500/[0.04] p-3.5 dark:bg-white/[0.03]"
				>
					<p class="text-sm leading-6 text-gray-700 dark:text-gray-200">
						想到什么就问，可以接着追问。回答依据这个任务的进度和报告；要改任务的要求，用「补充」或「马上改」。
					</p>
					<div class="mt-3 flex flex-wrap gap-1.5">
						{#each STARTERS as starter (starter)}
							<button type="button" class="workspace-chip side-starter" on:click={() => ask(starter)}
								>{starter}</button
							>
						{/each}
					</div>
				</div>
			{/if}
		</div>

		{#if problem}
			<p class="shrink-0 px-4 pt-2 text-xs text-red-600 dark:text-red-400" role="alert">
				{problem}
			</p>
		{/if}
		<form
			class="shrink-0 border-t border-[var(--surface-border)] px-3.5 pt-2.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]"
			on:submit|preventDefault={() => ask(draft)}
		>
			<div class="side-composer flex items-end gap-2 rounded-2xl border border-[var(--surface-border-strong)] bg-[var(--surface-overlay)] px-3 py-2 transition focus-within:border-primary-500/60 dark:bg-white/[0.04]">
				<textarea
					bind:this={field}
					bind:value={draft}
					class="max-h-28 min-h-6 flex-1 resize-none bg-transparent text-sm leading-6 text-gray-900 outline-none placeholder:text-gray-400 dark:text-gray-100 dark:placeholder:text-gray-500"
					rows={mode === 'sheet' ? 1 : 2}
					maxlength="4000"
					placeholder="问问这个任务…"
					aria-label="旁聊问题"
				></textarea>
				<button
					type="submit"
					class="workspace-primary-button side-send shrink-0 !rounded-xl !px-3 !py-1.5 text-xs"
					disabled={waiting || switching || !draft.trim()}
					aria-label="发送旁聊问题">{waiting ? '回答中' : '发送'}</button
				>
			</div>
			{#if slot}
				<div class="mt-2 flex items-center gap-2 px-1 text-xs text-gray-500 dark:text-gray-400">
					<label class="flex min-w-0 items-center gap-1.5">
						<span class="shrink-0">模型</span>
						<select
							class="side-model"
							bind:value={picked}
							disabled={switching}
							data-halo-side-model
							on:change={pickModel}
						>
							<option value="">跟随主模型</option>
							{#if slot.model && !modelIds.includes(slot.model)}
								<option value={slot.model}>{modelLabel(slot.model)}</option>
							{/if}
							{#each gatewayModels as id (id)}
								<option value={id}>{id}</option>
							{/each}
							{#if accountModels.length}
								<optgroup label="已登录模型">
									{#each accountModels as id (id)}
										<option value={id}>{modelLabel(id)}</option>
									{/each}
								</optgroup>
							{/if}
						</select>
					</label>
					<span class="shrink-0" role="status"
						>{switching ? '正在换…' : switched ? '已换，下个问题就用它' : ''}</span
					>
				</div>
			{/if}
		</form>
	</section>
{/if}

<style>
	.side-question {
		width: fit-content;
		max-width: 86%;
		margin-left: auto;
		padding: 0.55rem 0.85rem;
		border-radius: 1rem 1rem 0.35rem 1rem;
		background: color-mix(in srgb, var(--color-primary-500, #3b82f6) 11%, var(--surface-overlay));
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-primary-500, #3b82f6) 20%, transparent);
		color: var(--color-gray-900);
		font-size: 0.875rem;
		line-height: 1.5;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	:global(.dark) .side-question {
		background: color-mix(in srgb, var(--color-primary-400, #60a5fa) 16%, transparent);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-primary-400, #60a5fa) 24%, transparent);
		color: var(--color-gray-50);
	}
	.side-answer {
		padding: 0.75rem 0.9rem;
		border-radius: 0.4rem 1rem 1rem 1rem;
		border: 1px solid var(--surface-border);
		background: color-mix(in srgb, var(--surface-overlay) 75%, transparent);
	}
	:global(.dark) .side-answer {
		background: rgb(255 255 255 / 0.03);
	}
	.side-pending {
		font-size: 0.8125rem;
		color: var(--color-gray-500);
		padding-left: 0.25rem;
	}
	:global(.dark) .side-pending {
		color: var(--color-gray-400);
	}
	.side-starter {
		min-height: 2.125rem;
		font-size: 0.75rem;
	}
	.side-send {
		min-height: 2.125rem;
	}
	.side-model {
		min-width: 0;
		max-width: 13rem;
		min-height: 1.875rem;
		padding: 0.2rem 1.6rem 0.2rem 0.6rem;
		border: 1px solid var(--surface-border-strong);
		border-radius: 0.65rem;
		background-color: transparent;
		background-position: right 0.4rem center;
		background-size: 1em 1em;
		color: var(--color-gray-700);
		font-size: 0.75rem;
		text-overflow: ellipsis;
		cursor: pointer;
	}
	.side-model:disabled {
		opacity: 0.6;
		cursor: default;
	}
	:global(.dark) .side-model {
		color: var(--color-gray-200);
		color-scheme: dark;
	}
	:global(.dark) .side-model option,
	:global(.dark) .side-model optgroup {
		background-color: #0f172a;
		color: #e2e8f0;
	}
	@media (hover: none) and (pointer: coarse) {
		.side-model {
			min-height: 2.375rem;
		}
		.side-close {
			width: 2.5rem;
			height: 2.5rem;
		}
		.side-starter,
		.side-send {
			min-height: 2.375rem;
		}
	}
</style>
