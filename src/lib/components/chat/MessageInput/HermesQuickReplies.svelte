<script lang="ts">
	import { onDestroy } from 'svelte';
	import type { HermesQuickReply } from '$lib/utils/hermes';

	/** From hermesQuickReplies: what to offer under the run's report. */
	export let replies: HermesQuickReply[] = [];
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

{#if replies.length > 0}
	<div
		class="flex min-w-0 flex-wrap items-center gap-1.5 px-3 pt-2"
		role="group"
		aria-label="快捷回复，交回 {runner} 上次的任务"
		data-halo-quick-replies
	>
		<span class="text-xs text-gray-500 dark:text-gray-400">接着上次 · {runner}</span>
		{#each replies as reply (reply.text)}
			<button
				type="button"
				class="workspace-chip quick-reply max-w-full"
				title="发送「{reply.text}」{reply.release ? '：等于同意按发布流程发布' : ''}"
				aria-label="发送「{reply.text}」{reply.release ? '（同意发布）' : ''}"
				data-release={reply.release ? '' : undefined}
				disabled={sending}
				aria-busy={sending}
				on:click={() => send(reply)}
			>
				<span class="truncate">{reply.label}</span>
			</button>
		{/each}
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
