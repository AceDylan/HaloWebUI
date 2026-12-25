<script context="module" lang="ts">
	// What was ticked and whether the list is open, by run: typing a message hides the row, and
	// it comes back as it was when the composer is emptied. Only for this page's lifetime.
	const ticksOf = new Map<string, number[]>();
	const openOf = new Map<string, boolean>();
</script>

<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { HermesQuickReply } from '$lib/utils/hermes';
	import {
		pickSuggestionsText,
		type RunCardLink,
		type RunSuggestion
	} from '$lib/utils/run-suggestions';

	/** From hermesQuickReplies: what to offer under the run's report. */
	export let replies: HermesQuickReply[] = [];
	/** The report's own suggestion list: tick some and send those, in place of 按推荐做. */
	export let suggestions: RunSuggestion[] = [];
	/** 「让 Codex 复核」: ask another model about this report, read-only. */
	export let reviews: HermesQuickReply[] = [];
	/** The pages the report's usage card says to open. */
	export let links: RunCardLink[] = [];
	/** The runner the reply goes back to (reclaude, codex, …). */
	export let runner = '';
	/** The run the replies belong to: a new run's replies are ready to send again. */
	export let runId = '';
	export let onSend: (text: string) => void = () => {};

	// One tap sends: a second tap before the message shows up would send it twice. Released
	// when the replies are for another run (the message went out and a new report came back)
	// or after a while, in case sending stopped short (no model picked, …).
	let sending = false;
	let releaseTimer: ReturnType<typeof setTimeout> | null = null;
	let sentFor = '';
	$: if (sending && runId !== sentFor) release();

	let ticks: number[] = [];
	let open = false;
	$: restore(runId, suggestions);
	$: chosen = suggestions.filter((item) => ticks.includes(item.n)).map((item) => item.n);
	$: actions = suggestions.length
		? [
				{ label: `做选中的 ${chosen.length} 项`, text: pickSuggestionsText(chosen) },
				{
					label: `做并发布 ${chosen.length} 项`,
					text: pickSuggestionsText(chosen, true),
					release: true
				}
			]
		: replies;

	// The recommended ones are ticked to begin with. Folded on a phone, where the list would
	// push the report off the screen.
	function restore(run: string, items: RunSuggestion[]) {
		ticks = ticksOf.get(run) ?? items.filter((item) => item.on).map((item) => item.n);
		open = openOf.get(run) ?? !window.matchMedia?.('(max-width: 599px)').matches;
	}

	function tick(n: number, on: boolean) {
		ticks = on ? [...ticks, n] : ticks.filter((other) => other !== n);
		ticksOf.set(runId, ticks);
	}

	function toggleList() {
		open = !open;
		openOf.set(runId, open);
	}

	function release() {
		sending = false;
		if (releaseTimer) clearTimeout(releaseTimer);
		releaseTimer = null;
	}

	function send(reply: HermesQuickReply) {
		if (sending) return;
		sending = true;
		sentFor = runId;
		releaseTimer = setTimeout(release, 5000);
		onSend(reply.text);
	}

	onDestroy(release);
</script>

{#if replies.length > 0 || reviews.length > 0 || links.length > 0}
	<div
		class="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pt-2"
		role="group"
		aria-label="快捷回复，交回 {runner} 上次的任务"
		data-halo-quick-replies
	>
		<span class="text-xs text-gray-500 dark:text-gray-400">接着上次 · {runner}</span>
		{#if suggestions.length > 0}
			<button
				type="button"
				class="workspace-chip quick-reply"
				aria-expanded={open}
				aria-controls="halo-run-suggestions"
				on:click={toggleList}
				data-halo-suggestions-toggle
				>{open ? '收起清单' : `挑一挑（已选 ${chosen.length}/${suggestions.length}）`}</button
			>
		{/if}
		{#each actions as reply (reply.label)}
			<button
				type="button"
				class="workspace-chip quick-reply max-w-full"
				title="发送「{reply.text}」{reply.release ? '：等于同意按发布流程发布' : ''}"
				aria-label="发送「{reply.text}」{reply.release ? '（同意发布）' : ''}"
				data-release={reply.release ? '' : undefined}
				disabled={sending || (suggestions.length > 0 && chosen.length === 0)}
				aria-busy={sending}
				on:click={() => send(reply)}
			>
				<span class="truncate">{reply.label}</span>
			</button>
		{/each}
		{#if suggestions.length > 0 && open}
			<ul
				id="halo-run-suggestions"
				class="max-h-[min(16rem,30dvh)] w-full space-y-0.5 overflow-y-auto overscroll-contain"
				aria-label="建议清单，勾选要做的"
			>
				{#each suggestions as item (item.n)}
					<li>
						<label
							class="quick-reply flex min-h-8 cursor-pointer items-start gap-2 rounded-lg px-1.5 py-1.5 text-sm leading-5 hover:bg-gray-500/10"
						>
							<input
								type="checkbox"
								class="mt-0.5 size-4 shrink-0 rounded accent-sky-600"
								checked={ticks.includes(item.n)}
								disabled={sending}
								on:change={(event) => tick(item.n, event.currentTarget.checked)}
							/>
							<span class="min-w-0 flex-1 break-words text-gray-800 dark:text-gray-100">
								{item.n}. {item.title}{#if item.detail}<span
										class="text-gray-500 dark:text-gray-400">：{item.detail}</span
									>{/if}
							</span>
						</label>
					</li>
				{/each}
			</ul>
			<p class="w-full px-1.5 text-xs text-gray-500 dark:text-gray-400">
				没选的会留着，发 /ideas 找回来。
			</p>
		{/if}
		{#if reviews.length > 0 || links.length > 0}
			<div class="flex w-full min-w-0 flex-wrap items-center gap-1.5" data-halo-report-extras>
				{#each links as link (link.url)}
					<a
						class="workspace-chip quick-reply max-w-full"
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
						class="workspace-chip quick-reply"
						title="发送「{reply.text}」：另一个模型独立判断这份报告，只读，不会改东西"
						disabled={sending}
						aria-busy={sending}
						on:click={() => send(reply)}>{reply.label}</button
					>
				{/each}
			</div>
		{/if}
	</div>
{/if}

<style>
	/* 40px to tap on touch screens. Scoped, so it outranks .workspace-chip's own min-h-9 (an
	   unlayered class in app.css that a Tailwind min-h-10 utility cannot override). */
	@media (hover: none) and (pointer: coarse) {
		.quick-reply {
			min-height: 2.5rem;
		}
	}
</style>
