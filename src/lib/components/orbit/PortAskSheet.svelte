<script lang="ts">
	// Top-layer in-dialog sheet inside <dialog class="port"> for answering runner QUESTION: prompts
	// and Agent Team member questions (via RunQuestionCard) without leaving an in-progress game.
	import { onDestroy, onMount } from 'svelte';
	import RunQuestionCard from '$lib/components/chat/MessageInput/RunQuestionCard.svelte';
	import { formatError } from '$lib/utils/format-error';
	import { refreshHermesActivitySoon } from '$lib/utils/hermes-activity';
	import { clearSuggestionDraft } from '$lib/utils/suggestion-drafts';
	import { classifyApprovalRisk } from './approval-risk';
	import { artUrl } from './art';
	import type { PortAskItem } from './port-asks';
	import { save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let item: PortAskItem;
	export let onAnswered: (key: string) => void;
	export let onClose: () => void;
	export let onOpenChat: (href: string) => void;

	const ARMING_DELAY_MS = 600;
	let armedAt = Date.now() + ARMING_DELAY_MS;
	let lastKey = '';
	let sending = false;
	let error = '';

	$: if (item?.key && item.key !== lastKey) {
		lastKey = item.key;
		armedAt = Date.now() + ARMING_DELAY_MS;
		error = '';
		sending = false;
	}

	$: risk =
		item.ask.type === 'approval'
			? classifyApprovalRisk(item.ask.command, item.ask.description)
			: null;

	async function submitQuestion(text: string) {
		if (sending || item.ask.type !== 'question') return;
		sending = true;
		error = '';
		try {
			await item.ask.send(text);
			clearSuggestionDraft(item.ask.draft);
			refreshHermesActivitySoon();
			setMuted($save.pref.mute === true);
			play('snap');
			buzz(30);
			onAnswered(item.key);
		} catch (e) {
			error = formatError(e) || '发送失败，请重试或去原对话处理';
		} finally {
			sending = false;
		}
	}

	/** What was cut off is not seen here, so it cannot be said yes to here either: only 拒绝 is left. */
	$: choices =
		item.ask.type === 'approval'
			? item.ask.choices.filter((choice) => !(item.ask.type === 'approval' && item.ask.cut) || choice.key === 'deny')
			: [];

	async function submitApproval(choice: string) {
		if (sending || item.ask.type !== 'approval') return;
		// a tap meant for the game: the wait begins anew with it
		if (Date.now() < armedAt) return void (armedAt = Date.now() + ARMING_DELAY_MS);
		sending = true;
		error = '';
		try {
			await item.ask.send(choice);
			refreshHermesActivitySoon();
			setMuted($save.pref.mute === true);
			play(choice === 'deny' ? 'tap' : 'snap');
			buzz(25);
			onAnswered(item.key);
		} catch (e) {
			error = formatError(e) || '提交审批失败，请去原对话处理';
		} finally {
			sending = false;
		}
	}

	/** What is typed here is not meant for the game underneath: a P in an answer would start it again. */
	let sheet: HTMLElement;
	const keepKeys = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' && !sheet?.contains(event.target as Node)) event.stopPropagation();
	};
	onMount(() => {
		sheet?.focus?.({ preventScroll: true });
		window.addEventListener('keydown', keepKeys, true);
	});
	onDestroy(() => window.removeEventListener('keydown', keepKeys, true));
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="g-veil ask-veil" data-halo-port-ask={item.id} on:keydown|stopPropagation on:keyup|stopPropagation>
	<div bind:this={sheet} tabindex="-1" class="g-sheet ask-sheet" role="dialog" aria-modal="true" aria-label={item.title}>
		<div class="ask-head">
			<img src={artUrl(item.ask.type === 'approval' ? 'icon-shield' : 'icon-paper')} alt="" />
			<div class="ask-title">
				<h3>{item.title}</h3>
				<small>
					{#if item.agent}{item.agent} · {/if}答完直接回到当前游戏，不丢进度
				</small>
			</div>
			<button type="button" class="g-x" aria-label="收起" on:click={onClose}>×</button>
		</div>

		{#if item.ask.type === 'question'}
			<div class="ask-body is-question" data-halo-port-ask-question>
				<RunQuestionCard
					embedded={item.ask.member}
					startOpen={true}
					questions={item.ask.questions}
					runner={item.ask.runner}
					runId={item.ask.draft}
					{sending}
					onSend={(text) => void submitQuestion(text)}
				/>
			</div>
		{:else if item.ask.type === 'approval'}
			<div class="ask-body" data-halo-port-ask-approval>
				{#if risk}
					<span class="risk is-{risk.level}">{risk.badge} · {risk.label}：{risk.summary}</span>
				{/if}
				{#if item.ask.description}<p class="ask-desc">{item.ask.description}</p>{/if}
				<pre class="ask-cmd">{item.ask.command}{item.ask.cut ? '\n…（后面还有）' : ''}</pre>
				{#if item.ask.cut}<p class="ask-desc" data-halo-port-ask-cut>命令太长，这里放不全。要允许，请去原页面看完再点；这里只能拒绝。</p>{/if}
				<div class="ask-choices">
					{#each choices as choice (choice.key)}
						<button
							type="button"
							class="g-btn is-small {choice.key === 'once' ? 'is-mint' : choice.key === 'deny' ? '' : 'is-sky'}"
							disabled={sending}
							data-halo-port-ask-choice={choice.key}
							on:click={() => void submitApproval(choice.key)}
						>
							{choice.label}
						</button>
					{/each}
				</div>
			</div>
		{/if}

		{#if error}
			<p class="ask-err" role="alert">{error}</p>
		{/if}

		<div class="ask-foot">
			<button type="button" class="link-btn" on:click={onClose}>先收起到顶部条</button>
			{#if item.href}
				<button type="button" class="link-btn" data-halo-port-ask-goto on:click={() => onOpenChat(item.href)}>
					离开星港去原页面看全文 ›
				</button>
			{/if}
		</div>
	</div>
</div>

<style>
	.ask-veil {
		z-index: 35;
	}
	.ask-sheet {
		width: min(560px, 100%);
		text-align: left;
		user-select: text;
	}
	.ask-head {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}
	.ask-head img {
		width: 38px;
		height: 38px;
		flex: none;
		padding: 4px;
		border: 2.5px solid var(--ink);
		border-radius: 12px;
		background: #fff4d6;
		object-fit: contain;
	}
	.ask-title {
		flex: 1;
		min-width: 0;
	}
	.ask-title h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
		line-height: 1.3;
	}
	.ask-body {
		margin-top: 12px;
	}
	.ask-body.is-question {
		padding: 10px 12px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
	}
	:global(.dark) .ask-body.is-question {
		background: #141720;
		color: #f3f4f6;
	}
	.risk {
		display: inline-flex;
		padding: 2px 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		font-size: 11.5px;
		font-weight: 800;
	}
	.risk.is-low {
		background: #c8f5dc;
	}
	.risk.is-medium {
		background: #ffe9a8;
	}
	.risk.is-high {
		background: #ffccc7;
	}
	.ask-desc {
		margin: 8px 0 0;
		font-size: 13px;
		white-space: pre-wrap;
	}
	.ask-cmd {
		max-height: 160px;
		margin: 8px 0 0;
		padding: 9px 11px;
		overflow: auto;
		border: 2.5px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		font-size: 12px;
		white-space: pre-wrap;
		word-break: break-all;
	}
	.ask-choices {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 12px;
	}
	.ask-err {
		margin: 8px 0 0;
		padding: 6px 10px;
		border: 2px solid #c6352b;
		border-radius: 10px;
		background: #fff0ee;
		color: #8c1914;
		font-size: 12.5px;
		font-weight: 700;
	}
	.ask-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 12px;
		padding-top: 8px;
		border-top: 2px dashed rgba(42, 20, 64, 0.16);
	}
	.link-btn {
		padding: 4px 2px;
		border: 0;
		background: none;
		color: var(--soft);
		font-size: 12px;
		font-weight: 750;
		text-decoration: underline;
		cursor: pointer;
	}
	.link-btn:hover {
		color: var(--ink);
	}
</style>
