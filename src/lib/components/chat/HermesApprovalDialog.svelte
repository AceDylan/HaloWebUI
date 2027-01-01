<script lang="ts">
	import { createEventDispatcher, getContext, onDestroy, onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import { flyAndScale } from '$lib/utils/transitions';
	import { lockBodyScroll, unlockBodyScroll } from '$lib/utils/body-scroll-lock';
	import type { HermesApprovalRequest } from '$lib/utils/hermes';
	import { chatId, hermesBackgroundRuns } from '$lib/stores';
	import { playOn } from '$lib/components/orbit/on';
	import { artUrl } from '$lib/components/orbit/art';
	import { classifyApprovalRisk, inferApprovalPilot } from '$lib/components/orbit/approval-risk';
	import Speaker from '$lib/components/orbit/Speaker.svelte';
	import { save } from '$lib/components/orbit/save';
	import { play, setMuted } from '$lib/components/orbit/sfx';

	const i18n = getContext('i18n');
	const dispatch = createEventDispatcher<{ choose: string }>();

	export let show = false;
	export let request: HermesApprovalRequest | null = null;

	// Dialog order and wording for what hermes accepts on the approval endpoint.
	// "session" is the hermes session = this chat, so it reads as "this chat".
	const CHOICE_ORDER = ['deny', 'once', 'session', 'always'];
	const labelFor = (choice: string) =>
		({
			once: $i18n.t('Allow once'),
			session: $i18n.t('Allow for this chat'),
			always: $i18n.t('Always allow'),
			deny: $i18n.t('Deny')
		})[choice] ?? choice;

	$: choices = CHOICE_ORDER.filter((choice) =>
		(request?.choices ?? ['once', 'deny']).includes(choice)
	);

	// Countdown to the auto-deny so the person knows how long they have.
	let now = Date.now() / 1000;
	let clock: ReturnType<typeof setInterval> | null = null;
	$: remaining =
		request?.timeout && request?.requested_at
			? Math.max(0, Math.round(request.requested_at + request.timeout - now))
			: null;
	$: gatePct =
		remaining !== null && request?.timeout && request.timeout > 0
			? Math.max(0, Math.min(100, Math.round((remaining / request.timeout) * 100)))
			: null;

	$: risk = classifyApprovalRisk(request?.command, request?.description);
	$: chatAgents = ($hermesBackgroundRuns ?? [])
		.filter((r) => !$chatId || r.chat_id === $chatId)
		.map((r) => r.agent);
	$: pilot = inferApprovalPilot(request, chatAgents);

	let modalElement: HTMLDivElement | null = null;
	let dialogElement: HTMLDivElement | null = null;
	let mounted = false;
	let attached = false;

	// The dialog can open while the person is typing in the composer. Nothing
	// here answers from a stray key or click: Enter only activates the button
	// that has focus (focus starts on the dialog itself, not on a button),
	// clicks and keys in the first moment after opening are ignored, and the
	// backdrop does nothing.
	const ARMING_DELAY_MS = 600;
	let armedAt = 0;

	const choose = (choice: string) => {
		if (!show || Date.now() < armedAt) return;
		if ($playOn) {
			setMuted($save.pref.mute === true);
			play(choice === 'deny' ? 'tap' : 'snap');
		}
		show = false;
		dispatch('choose', choice);
	};

	const handleKeyDown = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' && event.key !== 'Enter') return;
		// Keep Enter/Esc from reaching the composer behind the dialog.
		event.stopPropagation();
		if (event.key === 'Escape') {
			event.preventDefault();
			if (!event.isComposing) choose('deny');
			return;
		}
		const onChoiceButton =
			event.target instanceof HTMLElement &&
			event.target.closest('[data-halo-hermes-approval-choice]') !== null;
		if (!onChoiceButton || event.isComposing || Date.now() < armedAt) {
			event.preventDefault();
		}
	};

	const attach = () => {
		if (!modalElement || attached) return;
		document.body.appendChild(modalElement);
		window.addEventListener('keydown', handleKeyDown, true);
		lockBodyScroll();
		attached = true;
		armedAt = Date.now() + ARMING_DELAY_MS;
		// Take focus away from the composer so typing does not continue into it.
		dialogElement?.focus({ preventScroll: true });
		now = Date.now() / 1000;
		clock = setInterval(() => {
			now = Date.now() / 1000;
		}, 1000);
	};

	const detach = () => {
		if (clock) {
			clearInterval(clock);
			clock = null;
		}
		if (!modalElement || !attached) return;
		window.removeEventListener('keydown', handleKeyDown, true);
		if (document.body.contains(modalElement)) {
			document.body.removeChild(modalElement);
		}
		unlockBodyScroll();
		attached = false;
	};

	onMount(() => {
		mounted = true;
	});

	$: if (mounted) {
		if (show && modalElement) {
			attach();
		} else if (modalElement) {
			detach();
		}
	}

	onDestroy(() => {
		show = false;
		detach();
	});
</script>

{#if show}
	<div
		bind:this={modalElement}
		data-halo-hermes-approval-dialog
		class="fixed inset-0 z-99999999 flex h-screen max-h-[100dvh] w-full justify-center overflow-hidden overscroll-contain bg-black/60"
		in:fade={{ duration: 10 }}
	>
		<div
			bind:this={dialogElement}
			class="m-auto mx-2 w-[36rem] max-w-full rounded-2xl border border-white bg-white/95 shadow-3xl backdrop-blur-sm outline-none dark:border-gray-900 dark:bg-gray-950/95"
			role="dialog"
			aria-modal="true"
			aria-labelledby="hermes-approval-title"
			tabindex="-1"
			in:flyAndScale
		>
			<div class="flex flex-col px-6 py-5 sm:px-7">
				{#if $playOn}
					<div class="approval-stage" data-halo-approval-stage>
						{#if pilot >= 0}
							<Speaker who={pilot}>
								<svelte:fragment slot="side">
									<span class="risk-stamp is-{risk.level}" data-halo-approval-risk={risk.level}>
										{risk.badge} · {risk.label}
									</span>
								</svelte:fragment>
								<div id="hermes-approval-title" class="text-sm font-semibold text-gray-900 dark:text-gray-100">
									{request?.title || $i18n.t('Hermes asks to run a command')}
								</div>
								<div class="mt-1 text-xs font-normal text-gray-500 dark:text-gray-400">
									{risk.summary}
								</div>
							</Speaker>
						{:else}
							<div class="flex items-start gap-3">
								<div class="shield-badge" aria-hidden="true">
									<img src={artUrl('icon-shield')} alt="" />
								</div>
								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-2">
										<div
											id="hermes-approval-title"
											class="text-base font-semibold text-gray-900 dark:text-gray-100"
										>
											{request?.title || $i18n.t('Hermes asks to run a command')}
										</div>
										<span class="risk-stamp is-{risk.level}" data-halo-approval-risk={risk.level}>
											{risk.badge} · {risk.label}
										</span>
									</div>
									<div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
										{risk.summary}
									</div>
								</div>
							</div>
						{/if}

						{#if remaining !== null}
							<div class="gate-row" data-halo-approval-gate>
								<span class="text-2xs text-gray-500 dark:text-gray-400">
									{$i18n.t('The task is paused until you answer.')}
									<span class="tabular-nums font-medium">
										· {$i18n.t('Auto-denied in {{seconds}}s', { seconds: remaining })}
									</span>
								</span>
								{#if gatePct !== null}
									<div class="gate-bar" aria-hidden="true">
										<i class="is-{risk.level}" style:width={`${gatePct}%`}></i>
									</div>
								{/if}
							</div>
						{/if}
					</div>
				{:else}
					<div class="flex items-start gap-3">
						<div
							class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
							aria-hidden="true"
						>
							<svg
								xmlns="http://www.w3.org/2000/svg"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								class="size-5"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="m6.75 7.5 3 2.25-3 2.25m4.5 0h3m-9 8.25h13.5A2.25 2.25 0 0 0 21 18V6a2.25 2.25 0 0 0-2.25-2.25H5.25A2.25 2.25 0 0 0 3 6v12a2.25 2.25 0 0 0 2.25 2.25Z"
								/>
							</svg>
						</div>
						<div class="min-w-0 flex-1">
							<div
								id="hermes-approval-title"
								class="text-base font-semibold text-gray-900 dark:text-gray-100"
							>
								{request?.title || $i18n.t('Hermes asks to run a command')}
							</div>
							<div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
								{$i18n.t('The task is paused until you answer.')}
								{#if remaining !== null}
									<span class="tabular-nums">
										· {$i18n.t('Auto-denied in {{seconds}}s', { seconds: remaining })}
									</span>
								{/if}
							</div>
						</div>
					</div>
				{/if}

				{#if request?.description}
					<p class="mt-4 whitespace-pre-wrap text-sm leading-6 text-gray-700 dark:text-gray-300">
						{request.description}
					</p>
				{/if}

				{#if request?.command}
					<pre
						data-halo-hermes-approval-command
						class="mt-3 max-h-56 overflow-auto rounded-xl border px-3.5 py-3 font-mono text-xsm leading-5 whitespace-pre-wrap break-all {$playOn && risk.level === 'high'
							? 'border-red-400/80 bg-red-50/70 text-red-950 dark:border-red-500/60 dark:bg-red-950/30 dark:text-red-100'
							: 'border-gray-200/70 bg-gray-50 text-gray-800 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-200'}">{request.command}</pre>
				{/if}

				<div class="mt-5 grid gap-2 sm:grid-cols-[auto_1fr] sm:items-center">
					<div class="flex flex-wrap justify-end gap-2 sm:col-span-2">
						{#each choices as choice (choice)}
							<button
								type="button"
								data-halo-hermes-approval-choice={choice}
								class="min-h-10 rounded-xl px-4 py-2 text-sm font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/50 {choice ===
								'once'
									? $playOn && risk.level === 'high'
										? 'bg-red-600 text-white hover:bg-red-700'
										: 'bg-primary-600 text-white hover:bg-primary-700'
									: choice === 'deny'
										? 'bg-gray-100 text-gray-800 hover:bg-gray-200 dark:bg-gray-850 dark:text-white dark:hover:bg-gray-800'
										: 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-200 dark:hover:bg-gray-800'}"
								on:click={() => choose(choice)}
							>
								{labelFor(choice)}
							</button>
						{/each}
					</div>
					<div class="text-2xs text-gray-500 dark:text-gray-500 sm:col-span-2 sm:text-right">
						{$i18n.t('Click a button to answer · Esc = deny')}
					</div>
				</div>
			</div>
		</div>
	</div>
{/if}

<style>
	.approval-stage {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.shield-badge {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: 44px;
		height: 44px;
		border-radius: 14px;
		background: #fff4d6;
		box-shadow: inset 0 0 0 2px #2a1440;
	}
	:global(.dark) .shield-badge {
		background: rgba(255, 200, 61, 0.16);
		box-shadow: inset 0 0 0 1.5px rgba(255, 200, 61, 0.45);
	}
	.shield-badge img {
		width: 28px;
		height: 28px;
		object-fit: contain;
	}
	.risk-stamp {
		display: inline-flex;
		align-items: center;
		padding: 2px 9px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 800;
		letter-spacing: 0.02em;
		white-space: nowrap;
	}
	.risk-stamp.is-low {
		background: #d5f7e4;
		color: #145339;
		box-shadow: inset 0 0 0 1.5px #1f8a5b;
	}
	.risk-stamp.is-medium {
		background: #fff0c7;
		color: #6b4200;
		box-shadow: inset 0 0 0 1.5px #d4890b;
	}
	.risk-stamp.is-high {
		background: #ffd9d6;
		color: #8c1914;
		box-shadow: inset 0 0 0 1.5px #d6362c;
	}
	:global(.dark) .risk-stamp.is-low {
		background: rgba(34, 197, 94, 0.18);
		color: #86efac;
	}
	:global(.dark) .risk-stamp.is-medium {
		background: rgba(245, 158, 11, 0.18);
		color: #fcd34d;
	}
	:global(.dark) .risk-stamp.is-high {
		background: rgba(239, 68, 68, 0.22);
		color: #fca5a5;
	}
	.gate-row {
		display: flex;
		flex-direction: column;
		gap: 5px;
	}
	.gate-bar {
		height: 6px;
		overflow: hidden;
		border-radius: 999px;
		background: rgba(128, 128, 128, 0.2);
	}
	.gate-bar i {
		display: block;
		height: 100%;
		border-radius: 999px;
		transition: width 0.9s linear;
	}
	.gate-bar i.is-low {
		background: #22c55e;
	}
	.gate-bar i.is-medium {
		background: #f59e0b;
	}
	.gate-bar i.is-high {
		background: #ef4444;
	}
	@media (prefers-reduced-motion: reduce) {
		.gate-bar i {
			transition: none;
		}
	}
</style>
