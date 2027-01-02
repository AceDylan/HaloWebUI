<script lang="ts">
	// In-dialog command approval sheet rendered inside <dialog class="port"> (Top Layer).
	// Mirrors HermesApprovalDialog's safety invariants: 600ms arming delay, full command display,
	// classifyApprovalRisk grading, Esc = deny, and explicit click to allow.
	import { onDestroy, onMount } from 'svelte';
	import type { HermesApprovalRequest } from '$lib/utils/hermes';
	import { classifyApprovalRisk, inferApprovalPilot } from './approval-risk';
	import { artUrl } from './art';
	import { save } from './save';
	import { play, setMuted } from './sfx';
	import Speaker from './Speaker.svelte';

	export let request: HermesApprovalRequest;
	export let chatId = '';
	export let onAnswer: (choice: string) => void;
	export let onMinimize: () => void;
	export let onOpenChat: (href: string) => void;

	const CHOICE_ORDER = ['deny', 'once', 'session', 'always'] as const;
	const LABELS: Record<string, string> = {
		once: '仅本次允许',
		session: '本对话允许',
		always: '总是允许',
		deny: '拒绝'
	};
	const ARMING_DELAY_MS = 600;

	let armedAt = Date.now() + ARMING_DELAY_MS;
	let now = Date.now() / 1000;
	let sheetEl: HTMLDivElement | null = null;
	let lastId = '';

	$: if (request?.request_id && request.request_id !== lastId) {
		lastId = request.request_id;
		armedAt = Date.now() + ARMING_DELAY_MS;
		now = Date.now() / 1000;
	}

	$: choices = CHOICE_ORDER.filter((choice) =>
		(request?.choices ?? ['once', 'deny']).includes(choice)
	);
	$: risk = classifyApprovalRisk(request?.command, request?.description);
	$: pilot = inferApprovalPilot(request);
	$: remaining =
		request?.timeout && request?.requested_at
			? Math.max(0, Math.round(request.requested_at + request.timeout - now))
			: null;
	$: gatePct =
		remaining !== null && request?.timeout && request.timeout > 0
			? Math.max(0, Math.min(100, Math.round((remaining / request.timeout) * 100)))
			: null;
	$: targetHref = chatId || request?.chat_id ? `/c/${chatId || request.chat_id}` : '';

	const choose = (choice: string) => {
		// a tap meant for the game: the wait begins anew with it
		if (Date.now() < armedAt) return void (armedAt = Date.now() + ARMING_DELAY_MS);
		setMuted($save.pref.mute === true);
		play(choice === 'deny' ? 'tap' : 'snap');
		onAnswer(choice);
	};

	const onKeyDown = (event: KeyboardEvent) => {
		// no key reaches the game underneath: P would start it again
		event.stopPropagation();
		if (event.key !== 'Escape') return;
		event.preventDefault();
		if (!event.isComposing) choose('deny');
	};

	const clock = setInterval(() => {
		now = Date.now() / 1000;
	}, 1000);

	onMount(() => {
		sheetEl?.focus({ preventScroll: true });
		window.addEventListener('keydown', onKeyDown, true);
	});
	onDestroy(() => {
		clearInterval(clock);
		window.removeEventListener('keydown', onKeyDown, true);
	});
</script>

<div class="g-veil appr-veil" data-halo-port-approval={request.request_id}>
	<div
		bind:this={sheetEl}
		class="g-sheet appr-sheet"
		role="dialog"
		aria-modal="true"
		aria-labelledby="port-approval-title"
		tabindex="-1"
	>
		<div class="appr-head">
			{#if pilot >= 0}
				<Speaker
					who={pilot}
					foe={risk.level === 'high' ? 'boss-3' : risk.level === 'medium' ? 'boss-1' : 'foe-4'}
				>
					<svelte:fragment slot="side">
						<span class="risk is-{risk.level}" data-halo-port-approval-risk={risk.level}>
							{risk.badge} · {risk.label}
						</span>
					</svelte:fragment>
					<div id="port-approval-title" class="appr-title">
						{request.title || 'Hermes 请求执行命令'}
					</div>
					<div class="appr-sub">{risk.summary}</div>
				</Speaker>
			{:else}
				<div class="plain-head">
					<img class="shield" src={artUrl('icon-shield')} alt="" />
					<div class="plain-copy">
						<div class="plain-row">
							<strong id="port-approval-title">{request.title || 'Hermes 请求执行命令'}</strong>
							<span class="risk is-{risk.level}" data-halo-port-approval-risk={risk.level}>
								{risk.badge} · {risk.label}
							</span>
						</div>
						<small>{risk.summary}</small>
					</div>
				</div>
			{/if}

			<div class="gate">
				<small>
					处理完直接回到当前游戏，不丢进度
					{#if remaining !== null}
						· <b>{remaining} 秒后自动拒绝</b>
					{/if}
				</small>
				{#if gatePct !== null}
					<span class="gate-bar" aria-hidden="true">
						<i class="is-{risk.level}" style:width={`${gatePct}%`}></i>
					</span>
				{/if}
			</div>
		</div>

		{#if request.description}
			<p class="appr-desc">{request.description}</p>
		{/if}

		{#if request.command}
			<pre class="appr-cmd is-{risk.level}" data-halo-port-approval-command>{request.command}</pre>
		{/if}

		<div class="appr-choices">
			{#each choices as choice (choice)}
				<button
					type="button"
					class="g-btn is-small {choice === 'once'
						? risk.level === 'high'
							? 'is-coral'
							: 'is-mint'
						: choice === 'deny'
							? ''
							: 'is-sky'}"
					data-halo-port-approval-choice={choice}
					on:click={() => choose(choice)}
				>
					{LABELS[choice] ?? choice}
				</button>
			{/each}
		</div>

		<div class="appr-foot">
			<button type="button" class="link-btn" data-halo-port-approval-minimize on:click={onMinimize}>
				先收起到顶部条
			</button>
			{#if targetHref}
				<button
					type="button"
					class="link-btn"
					data-halo-port-approval-goto
					on:click={() => onOpenChat(targetHref)}
				>
					离开星港去对话看上下文 ›
				</button>
			{/if}
		</div>
	</div>
</div>

<style>
	.appr-veil {
		z-index: 40;
	}
	.appr-sheet {
		width: min(540px, 100%);
		text-align: left;
	}
	.appr-head {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	.appr-title {
		font-size: 14px;
		font-weight: 850;
		color: var(--ink);
	}
	.appr-sub {
		margin-top: 2px;
		font-size: 12px;
		color: var(--soft);
	}
	.plain-head {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}
	.shield {
		width: 40px;
		height: 40px;
		flex: none;
		padding: 5px;
		border: 2.5px solid var(--ink);
		border-radius: 13px;
		background: #fff4d6;
		object-fit: contain;
	}
	.plain-copy {
		flex: 1;
		min-width: 0;
	}
	.plain-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.plain-row strong {
		font-size: 15px;
		font-weight: 900;
	}
	.risk {
		display: inline-flex;
		align-items: center;
		padding: 1px 8px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		font-size: 11px;
		font-weight: 850;
		white-space: nowrap;
	}
	.risk.is-low {
		background: #c8f5dc;
		color: #145339;
	}
	.risk.is-medium {
		background: #ffe9a8;
		color: #6b4200;
	}
	.risk.is-high {
		background: #ffccc7;
		color: #8c1914;
	}
	.gate {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.gate b {
		font-variant-numeric: tabular-nums;
	}
	.gate-bar {
		display: block;
		height: 7px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #e9dff4;
	}
	.gate-bar i {
		display: block;
		height: 100%;
		border-radius: 999px;
		transition: width 0.9s linear;
	}
	.gate-bar i.is-low {
		background: #30c27c;
	}
	.gate-bar i.is-medium {
		background: #f59e0b;
	}
	.gate-bar i.is-high {
		background: #ef4444;
	}
	.appr-desc {
		margin: 10px 0 0;
		font-size: 13px;
		line-height: 1.5;
		white-space: pre-wrap;
	}
	.appr-cmd {
		max-height: 180px;
		margin: 10px 0 0;
		padding: 10px 12px;
		overflow: auto;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		font-size: 12px;
		line-height: 1.45;
		white-space: pre-wrap;
		word-break: break-all;
		user-select: text;
	}
	.appr-cmd.is-high {
		border-color: #c6352b;
		background: #fff2f0;
		color: #6b1410;
	}
	.appr-choices {
		display: flex;
		flex-wrap: wrap;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 14px;
	}
	.appr-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 10px;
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
	@media (prefers-reduced-motion: reduce) {
		.gate-bar i {
			transition: none;
		}
	}
</style>
