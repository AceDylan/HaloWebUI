<script lang="ts">
	// 实时语音（Gemini Live）浮层：边说边听、随时打断，需要动手时模型交给 Hermes。
	// 每说完一轮就把转写（和 Hermes 的完整结果）写进当前对话，挂断后可以接着打字聊。
	import { onDestroy, onMount, tick } from 'svelte';
	import { fade } from 'svelte/transition';
	import { toast } from 'svelte-sonner';
	import {
		ArrowDown,
		AudioLines,
		CircleAlert,
		CircleCheck,
		LoaderCircle,
		Mic,
		MicOff,
		PhoneOff,
		SwitchCamera,
		Video,
		VideoOff,
		X
	} from 'lucide-svelte';
	import Tooltip from '$lib/components/common/Tooltip.svelte';
	import { chatId } from '$lib/stores';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import { lockBodyScroll, unlockBodyScroll } from '$lib/utils/body-scroll-lock';
	import { rememberFocus, trapTab } from '$lib/utils/focus-trap';
	import { flyAndScale } from '$lib/utils/transitions';
	import {
		LiveVoiceSession,
		hasMultipleCameras,
		liveSocketUrl,
		type LiveServerEvent,
		type LiveStatus
	} from '$lib/utils/live-voice/session';
	import {
		addTranscript,
		detachRunningJobs,
		emptyTranscript,
		finishTurn,
		upsertJob,
		type HermesJob,
		type LiveTurn
	} from '$lib/utils/live-voice/turns';

	export let getContext: () => { role: string; content: string }[];
	export let onTurn: (turn: LiveTurn) => Promise<void> | void;
	export let onEnsureChat: (() => Promise<string | null> | string | null) | undefined = undefined;
	export let onClose: () => void;

	type Approval = {
		ref: string;
		description: string;
		command: string;
		choices: string[];
		expiresAt: number;
	};

	const APPROVAL_TIMEOUT_MS = 300_000;
	const STATUS_TEXT: Record<LiveStatus, string> = {
		connecting: '正在连接…',
		listening: '在听，直接说',
		speaking: '正在说，随时可以打断',
		reconnecting: '正在续接…',
		ended: '通话已结束'
	};
	const CHOICE_TEXT: Record<string, string> = {
		once: '允许一次',
		session: '本对话都允许',
		always: '始终允许',
		deny: '拒绝'
	};

	let status: LiveStatus = 'connecting';
	let transcript = emptyTranscript();
	let approvals: Approval[] = [];
	let submittingApprovals = new Set<string>();
	let endedReason = '';
	let muted = false;
	let cameraOn = false;
	let canFlipCamera = false;
	let facing: 'user' | 'environment' = 'environment';
	let inputLevel = 0;
	let outputLevel = 0;
	let session: LiveVoiceSession | null = null;
	let dialogEl: HTMLDivElement;
	let listEl: HTMLDivElement;
	let videoEl: HTMLVideoElement;
	let saving: Promise<void> = Promise.resolve();
	let stickToBottom = true;
	let hasUnreadBelow = false;
	let connectedAt: number | null = null;
	let elapsedSeconds = 0;
	let nowMs = Date.now();
	let clockTimer: ReturnType<typeof setInterval> | null = null;
	let escArmed = false;
	let escTimer: ReturnType<typeof setTimeout> | null = null;
	let ensuredChat = false;
	let restoreFocus: ((dialog?: HTMLElement | null) => void) | null = null;

	const formatDuration = (totalSeconds: number): string => {
		const mins = Math.floor(totalSeconds / 60);
		const secs = totalSeconds % 60;
		return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
	};

	const startClock = () => {
		if (clockTimer) return;
		clockTimer = setInterval(() => {
			nowMs = Date.now();
			if (connectedAt !== null && session) {
				elapsedSeconds = Math.max(0, Math.floor((nowMs - connectedAt) / 1000));
			}
		}, 1000);
	};

	const stopClock = () => {
		if (clockTimer) {
			clearInterval(clockTimer);
			clockTimer = null;
		}
	};

	const clearEscArm = () => {
		escArmed = false;
		if (escTimer) {
			clearTimeout(escTimer);
			escTimer = null;
		}
	};

	$: runningJobsCount = transcript.feed.filter(
		(item) => item.kind === 'job' && item.job.state === 'running'
	).length;
	$: activeLevel = status === 'speaking' ? outputLevel : muted ? 0 : inputLevel;
	$: orbScale = 1 + Math.min(0.32, activeLevel * 0.32);
	$: statusLabel = endedReason
		? '通话已结束'
		: session && muted && status === 'listening'
			? '已静音，点麦克风继续说'
			: session && muted && status === 'speaking'
				? '正在说（已静音）'
				: STATUS_TEXT[status];
	$: statusShortLabel =
		session && muted && status === 'listening'
			? '已静音'
			: status === 'speaking'
				? '正在说'
				: status === 'reconnecting'
					? '续接中…'
					: status === 'connecting'
						? '连接中…'
						: '在听';
	$: statusDotClass =
		!session || status === 'ended'
			? 'bg-gray-400 dark:bg-gray-500'
			: status === 'reconnecting' || status === 'connecting'
				? 'bg-amber-500'
				: status === 'speaking'
					? 'bg-emerald-500'
					: muted
						? 'bg-red-500'
						: 'bg-primary-500';
	$: orbToneClass =
		!session || status === 'connecting' || status === 'reconnecting' || status === 'ended'
			? 'bg-gray-500/10 text-gray-500 ring-gray-500/15 dark:text-gray-400'
			: status === 'speaking'
				? 'bg-emerald-500/15 text-emerald-600 ring-emerald-500/25 dark:text-emerald-400'
				: muted
					? 'bg-red-500/10 text-red-500 ring-red-500/20 dark:text-red-400'
					: 'bg-primary-500/15 text-primary-600 ring-primary-500/25 dark:text-primary-400';

	const ensureChatCreated = () => {
		if (ensuredChat || $chatId || !onEnsureChat) return;
		ensuredChat = true;
		void Promise.resolve(onEnsureChat()).catch(() => {
			ensuredChat = false;
		});
	};

	const commit = () => {
		const { turn, state } = finishTurn(transcript);
		transcript = state;
		if (!turn) return;
		saving = saving
			.then(() => onTurn(turn))
			.catch(() => {
				toast.error('这一轮通话内容没能写进对话');
			});
	};

	const onFeedScroll = () => {
		if (!listEl) return;
		const nearBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight <= 48;
		stickToBottom = nearBottom;
		if (nearBottom) hasUnreadBelow = false;
	};

	const scrollToEnd = async (force = false) => {
		await tick();
		if (!listEl) return;
		if (force || stickToBottom) {
			listEl.scrollTop = listEl.scrollHeight;
			stickToBottom = true;
			hasUnreadBelow = false;
		} else {
			hasUnreadBelow = true;
		}
	};

	const onEvent = (event: LiveServerEvent) => {
		switch (event.type) {
			case 'ready':
				if (connectedAt === null) {
					connectedAt = Date.now();
					elapsedSeconds = 0;
					startClock();
				}
				break;
			case 'transcript':
				ensureChatCreated();
				// 打断时若新一段用户语音抢在 turn_complete 之前到达，先封存上一轮再开启新轮。
				if (event.role === 'user' && transcript.current.assistant.trim()) {
					commit();
				}
				transcript = addTranscript(transcript, event.role, event.text);
				void scrollToEnd();
				break;
			case 'interrupted':
				if (transcript.current.assistant.trim()) {
					commit();
				}
				break;
			case 'turn_complete':
				commit();
				break;
			case 'hermes': {
				ensureChatCreated();
				const job: HermesJob = {
					id: event.id,
					task: event.task,
					state: event.state,
					output: event.output
				};
				transcript = upsertJob(transcript, job);
				void scrollToEnd();
				break;
			}
			case 'approval':
				approvals = [
					...approvals.filter((item) => item.ref !== event.ref),
					{ ...event, expiresAt: Date.now() + APPROVAL_TIMEOUT_MS }
				];
				nowMs = Date.now();
				startClock();
				break;
			case 'approval_done':
				approvals = approvals.filter((item) => item.ref !== event.ref);
				if (submittingApprovals.has(event.ref)) {
					submittingApprovals.delete(event.ref);
					submittingApprovals = new Set(submittingApprovals);
				}
				if (event.choice === 'timeout') toast.warning('审批等待超时，Hermes 不会执行这条命令');
				else if (!event.accepted) toast.warning('审批没有送达 Hermes，请在对话里查看任务状态');
				break;
		}
	};

	const start = async () => {
		endedReason = '';
		status = 'connecting';
		muted = false;
		connectedAt = null;
		elapsedSeconds = 0;
		clearEscArm();
		stopClock();
		const next = new LiveVoiceSession(
			liveSocketUrl(window.location, WEBUI_BASE_URL),
			{ token: localStorage.token ?? '', chat_id: $chatId || null, context: getContext() },
			{
				onStatus: (value) => (status = value),
				onEvent,
				onLevel: (input, output) => {
					inputLevel = input;
					outputLevel = output;
				},
				onEnded: (reason) => {
					commit();
					transcript = detachRunningJobs(transcript);
					cameraOn = false;
					canFlipCamera = false;
					approvals = [];
					submittingApprovals = new Set();
					clearEscArm();
					stopClock();
					if (session === next) session = null;
					if (reason) {
						endedReason = reason;
					} else {
						void saving.then(onClose);
					}
				}
			}
		);
		session = next;
		try {
			await next.open();
		} catch (error) {
			const name = (error as { name?: string })?.name;
			next.hangUp(
				name === 'NotAllowedError'
					? '没有麦克风权限：请在浏览器地址栏的网站设置里允许使用麦克风'
					: name === 'NotFoundError'
						? '没有找到麦克风'
						: '实时语音启动失败，请重试'
			);
		}
	};

	const hangUp = () => {
		clearEscArm();
		if (session) session.hangUp();
		else void saving.then(onClose);
	};

	const toggleMute = () => {
		if (!session) return;
		muted = !muted;
		session.setMuted(muted);
	};

	const toggleCamera = async () => {
		if (!session || status === 'connecting') return;
		if (cameraOn) {
			session.stopCamera(videoEl);
			cameraOn = false;
			canFlipCamera = false;
			return;
		}
		cameraOn = true;
		await tick();
		try {
			await session.startCamera(videoEl, facing);
			if (cameraOn && session) {
				canFlipCamera = await hasMultipleCameras();
			}
		} catch {
			session?.stopCamera(videoEl);
			cameraOn = false;
			canFlipCamera = false;
			toast.error('打不开摄像头，请检查浏览器权限');
		}
	};

	const flipCamera = async () => {
		if (!session || !cameraOn) return;
		const previous = facing;
		const nextFacing = facing === 'environment' ? 'user' : 'environment';
		facing = nextFacing;
		try {
			await session.startCamera(videoEl, nextFacing);
		} catch {
			facing = previous;
			try {
				await session.startCamera(videoEl, previous);
				toast.error('切换摄像头失败，已恢复原镜头');
			} catch {
				session.stopCamera(videoEl);
				cameraOn = false;
				canFlipCamera = false;
				toast.error('切换摄像头失败，已关闭摄像头');
			}
		}
	};

	const answer = (approval: Approval, choice: string) => {
		if (submittingApprovals.has(approval.ref)) return;
		submittingApprovals.add(approval.ref);
		submittingApprovals = new Set(submittingApprovals);
		session?.send({ type: 'approval', ref: approval.ref, choice });
	};

	const remainingApprovalSeconds = (approval: Approval, currentMs: number): number =>
		Math.max(0, Math.ceil((approval.expiresAt - currentMs) / 1000));

	const onKeydown = (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			if (!session || status === 'connecting') {
				hangUp();
				return;
			}
			if (approvals.length > 0) {
				return;
			}
			if (escArmed) {
				hangUp();
			} else {
				escArmed = true;
				toast.info('再按一次 Esc 挂断通话');
				escTimer = setTimeout(clearEscArm, 2500);
			}
		} else if (dialogEl) {
			trapTab(event, dialogEl);
		}
	};

	// 新对话第一次写入后才有对话 ID：补告诉服务器，Hermes 用它当会话。
	$: if (session && $chatId) session.send({ type: 'chat', chat_id: $chatId });

	onMount(() => {
		restoreFocus = rememberFocus();
		lockBodyScroll();
		dialogEl?.focus({ preventScroll: true });
		void start();
	});

	onDestroy(() => {
		clearEscArm();
		stopClock();
		unlockBodyScroll();
		// 离开对话页时挂断，并收起浮层，免得回到对话页又自动开始通话。
		session?.hangUp();
		onClose();
		restoreFocus?.(dialogEl);
	});
</script>

<svelte:window on:keydown={onKeydown} />

<div
	class="fixed inset-0 z-[60] flex items-stretch justify-center bg-black/35 backdrop-blur-[2px] dark:bg-black/60 min-[600px]:items-center min-[600px]:p-4"
	data-testid="live-voice"
	in:fade={{ duration: 120 }}
>
	<div
		bind:this={dialogEl}
		role="dialog"
		aria-modal="true"
		aria-label="实时语音"
		tabindex="-1"
		in:flyAndScale
		class="flex w-full flex-col bg-[var(--surface-overlay)] text-gray-800 outline-none dark:text-gray-100 h-[100dvh] min-[600px]:halo-modal min-[600px]:h-[min(760px,92dvh)] min-[600px]:max-w-xl min-[600px]:rounded-3xl"
	>
		<header
			class="flex items-center gap-2.5 border-b border-[var(--surface-border)] px-4 pt-[max(0.875rem,env(safe-area-inset-top))] pb-3 min-[600px]:pt-4"
		>
			<div
				class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary-500/10 text-primary-600 dark:text-primary-400"
				aria-hidden="true"
			>
				<AudioLines class="size-4" />
			</div>
			<div class="min-w-0 flex-1">
				<div class="flex items-center gap-2">
					<span class="text-sm font-semibold">实时语音</span>
					<span class="size-2 shrink-0 rounded-full {statusDotClass}" aria-hidden="true"></span>
				</div>
				<div class="truncate text-xs text-gray-500 dark:text-gray-400" aria-live="polite">
					{statusLabel}
				</div>
			</div>
			{#if connectedAt !== null || elapsedSeconds > 0}
				<div
					class="shrink-0 rounded-full bg-gray-100 px-2.5 py-0.5 font-mono text-xs tabular-nums text-gray-600 dark:bg-gray-800 dark:text-gray-300"
					aria-label="通话时长"
				>
					{formatDuration(elapsedSeconds)}
				</div>
			{/if}
			{#if !session}
				<Tooltip content="关闭">
					<button
						type="button"
						class="flex size-9 shrink-0 items-center justify-center rounded-full text-gray-500 transition hover:bg-gray-100 hover:text-gray-800 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-100"
						aria-label="关闭窗口"
						on:click={() => void saving.then(onClose)}
					>
						<X class="size-4" />
					</button>
				</Tooltip>
			{/if}
		</header>

		<div class="flex flex-col items-center gap-3 px-4 py-3">
			{#if cameraOn}
				<div
					class="relative w-full overflow-hidden rounded-2xl bg-black ring-1 ring-[var(--surface-border)]"
				>
					<video
						bind:this={videoEl}
						playsinline
						muted
						class="w-full max-h-[30dvh] object-contain {facing === 'user' ? '-scale-x-100' : ''}"
					></video>
					<div
						class="pointer-events-none absolute top-2 right-2 rounded-full bg-black/55 px-2.5 py-0.5 text-2xs font-medium text-white/90 backdrop-blur-sm"
					>
						{facing === 'user' ? '前置' : '后置'} · 1 fps
					</div>
					<div
						class="pointer-events-none absolute bottom-2 left-2 flex items-center gap-2 rounded-full bg-black/60 px-2.5 py-1 text-xs text-white backdrop-blur-sm"
					>
						<span
							class="size-2.5 rounded-full transition-transform duration-100 motion-reduce:transition-none {statusDotClass}"
							style="transform: scale({1 + Math.min(0.6, activeLevel * 0.6)})"
						></span>
						<span>{statusShortLabel}</span>
					</div>
				</div>
			{:else}
				<div class="relative flex size-28 items-center justify-center" aria-hidden="true">
					<div
						class="absolute inset-0 rounded-full ring-1 transition-transform duration-100 will-change-transform motion-reduce:transition-none {orbToneClass}"
						style="transform: scale({orbScale})"
					></div>
					<div
						class="relative flex size-20 items-center justify-center rounded-full {orbToneClass}"
					>
						{#if status === 'connecting' || status === 'reconnecting'}
							<LoaderCircle
								class="size-9 animate-spin motion-reduce:animate-none [@media(hover:none)_and_(pointer:coarse)]:animate-none"
							/>
						{:else if muted && session}
							<MicOff class="size-9" />
						{:else}
							<AudioLines class="size-9" />
						{/if}
					</div>
				</div>
			{/if}
		</div>

		<div class="relative min-h-0 flex-1">
			<div
				bind:this={listEl}
				on:scroll={onFeedScroll}
				class="h-full space-y-2.5 overflow-y-auto px-4 pb-3"
				aria-live="polite"
			>
				{#if endedReason}
					<div
						role="status"
						data-testid="live-voice-ended-reason"
						class="flex items-start gap-2.5 rounded-2xl border border-amber-300/70 bg-amber-50/80 px-3.5 py-3 text-sm leading-relaxed text-amber-950 dark:border-amber-700/60 dark:bg-amber-950/35 dark:text-amber-100"
					>
						<CircleAlert class="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
						<div class="min-w-0 flex-1 whitespace-pre-wrap break-words">{endedReason}</div>
					</div>
				{:else if transcript.feed.length === 0}
					<p class="pt-4 text-center text-sm leading-relaxed text-gray-500 dark:text-gray-400">
						直接开口说话。要查你的笔记、服务器或让它动手做事时，它会交给 Hermes。
						外放时建议戴耳机，避免把自己的声音当成打断。
					</p>
				{/if}

				{#each transcript.feed as item (item.kind === 'line' ? `l-${item.id}` : `j-${item.id}`)}
					{#if item.kind === 'line'}
						<div class="flex {item.role === 'user' ? 'justify-end' : 'justify-start'}">
							<div
								class="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed {item.role ===
								'user'
									? 'bg-gray-100 text-gray-900 dark:bg-gray-800 dark:text-gray-100'
									: 'bg-primary-500/10 text-gray-900 ring-1 ring-primary-500/15 dark:bg-primary-500/15 dark:text-gray-100 dark:ring-primary-400/20'}"
							>
								{item.text}
							</div>
						</div>
					{:else}
						{@const job = item.job}
						<div
							class="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-raised)] px-3.5 py-2.5 text-sm"
						>
							<div class="flex items-center gap-2">
								{#if job.state === 'running'}
									<LoaderCircle
										class="size-4 shrink-0 text-primary-600 dark:text-primary-400 animate-spin motion-reduce:animate-none [@media(hover:none)_and_(pointer:coarse)]:animate-none"
									/>
								{:else if job.state === 'done'}
									<CircleCheck class="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
								{:else if job.state === 'failed'}
									<CircleAlert class="size-4 shrink-0 text-red-500 dark:text-red-400" />
								{:else}
									<span class="size-2 shrink-0 rounded-full bg-gray-400" aria-hidden="true"></span>
								{/if}
								<span class="font-medium">
									{job.state === 'running'
										? 'Hermes 处理中'
										: job.state === 'done'
											? 'Hermes 已完成'
											: job.state === 'detached'
												? 'Hermes 后台继续处理中'
												: 'Hermes 未完成'}
								</span>
							</div>
							<div class="mt-1 text-gray-600 dark:text-gray-300">{job.task}</div>
							{#if job.state === 'detached'}
								<div class="mt-1 text-xs text-gray-500 dark:text-gray-400">
									通话已结束，结果会留在 Hermes 会话里
								</div>
							{:else if job.output}
								<details class="mt-1.5">
									<summary class="cursor-pointer text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200">
										查看结果（也已写进对话）
									</summary>
									<div class="mt-1.5 max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--surface-base)] p-2.5 text-xs">
										{job.output}
									</div>
								</details>
							{/if}
						</div>
					{/if}
				{/each}
			</div>

			{#if !stickToBottom && hasUnreadBelow}
				<button
					type="button"
					class="absolute bottom-2 left-1/2 -translate-x-1/2 inline-flex items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-overlay)] px-3 py-1 text-xs font-medium text-gray-700 shadow-md transition hover:bg-gray-100 dark:text-gray-200 dark:hover:bg-gray-800"
					on:click={() => void scrollToEnd(true)}
				>
					<ArrowDown class="size-3.5" />
					<span>回到底部</span>
				</button>
			{/if}
		</div>

		{#if approvals.length > 0}
			<div
				class="max-h-[38dvh] space-y-2 overflow-y-auto border-t border-amber-300/60 bg-amber-50/75 px-4 py-3 dark:border-amber-700/50 dark:bg-amber-950/30"
				data-testid="live-voice-approvals"
			>
				{#each approvals as approval (approval.ref)}
					{@const submitting = submittingApprovals.has(approval.ref)}
					{@const remaining = remainingApprovalSeconds(approval, nowMs)}
					<div
						class="rounded-2xl border border-amber-300 bg-white/85 px-3.5 py-2.5 text-sm shadow-xs dark:border-amber-700/70 dark:bg-gray-900/85"
						role="alertdialog"
						aria-label="Hermes 请求执行命令"
					>
						<div class="flex items-center justify-between gap-2">
							<span class="font-semibold text-gray-900 dark:text-gray-100">Hermes 请求执行命令</span>
							<span class="text-2xs tabular-nums text-amber-700 dark:text-amber-300">
								{remaining}s 后自动拒绝
							</span>
						</div>
						{#if approval.description}
							<div class="mt-1 text-gray-700 dark:text-gray-300">{approval.description}</div>
						{/if}
						{#if approval.command}
							<pre
								class="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-gray-200/70 bg-gray-50 p-2 font-mono text-xs text-gray-800 dark:border-gray-800 dark:bg-gray-950 dark:text-gray-200">{approval.command}</pre>
						{/if}
						<div class="mt-2.5 flex flex-wrap gap-2">
							{#each approval.choices as choice}
								<button
									type="button"
									disabled={submitting}
									class="min-h-10 rounded-full px-4 text-sm font-medium transition focus-visible:ring-2 focus-visible:ring-primary-500/50 disabled:cursor-not-allowed disabled:opacity-60 {choice ===
									'once'
										? 'bg-primary-600 text-white hover:bg-primary-700 dark:bg-primary-500 dark:hover:bg-primary-400'
										: choice === 'deny'
											? 'bg-gray-200 text-gray-800 hover:bg-gray-300 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600'
											: 'border border-amber-400/80 bg-white text-gray-800 hover:bg-amber-50 dark:border-amber-600/70 dark:bg-gray-900 dark:text-gray-100 dark:hover:bg-amber-950/50'}"
									on:click={() => answer(approval, choice)}
								>
									{submitting ? '发送中…' : (CHOICE_TEXT[choice] ?? choice)}
								</button>
							{/each}
						</div>
					</div>
				{/each}
			</div>
		{/if}

		{#if session && runningJobsCount > 0}
			<div class="px-4 pt-1.5 text-center text-xs text-gray-500 dark:text-gray-400">
				Hermes 正在处理 {runningJobsCount} 个任务，挂断后它会继续做完
			</div>
		{/if}

		<footer
			class="flex items-center justify-center gap-4 border-t border-[var(--surface-border)] px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]"
		>
			{#if session}
				<Tooltip content={muted ? '打开麦克风' : '静音'}>
					<button
						type="button"
						class="flex size-12 items-center justify-center rounded-full transition active:scale-95 focus-visible:ring-2 focus-visible:ring-primary-500/50 {muted
							? 'bg-red-100 text-red-600 hover:bg-red-200/80 dark:bg-red-950/60 dark:text-red-400 dark:hover:bg-red-950'
							: 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700'}"
						aria-label={muted ? '打开麦克风' : '静音'}
						aria-pressed={muted}
						on:click={toggleMute}
					>
						{#if muted}<MicOff class="size-5" />{:else}<Mic class="size-5" />{/if}
					</button>
				</Tooltip>
				<Tooltip content={cameraOn ? '关闭摄像头' : '打开摄像头'}>
					<button
						type="button"
						disabled={status === 'connecting'}
						class="flex size-12 items-center justify-center rounded-full transition active:scale-95 focus-visible:ring-2 focus-visible:ring-primary-500/50 disabled:cursor-not-allowed disabled:opacity-50 {cameraOn
							? 'bg-primary-600 text-white hover:bg-primary-700 dark:bg-primary-500 dark:hover:bg-primary-400'
							: 'bg-gray-100 text-gray-700 hover:bg-gray-200 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700'}"
						aria-label={cameraOn ? '关闭摄像头' : '打开摄像头'}
						aria-pressed={cameraOn}
						on:click={toggleCamera}
					>
						{#if cameraOn}<Video class="size-5" />{:else}<VideoOff class="size-5" />{/if}
					</button>
				</Tooltip>
				{#if cameraOn && canFlipCamera}
					<Tooltip content="切换前后摄像头">
						<button
							type="button"
							class="flex size-12 items-center justify-center rounded-full bg-gray-100 text-gray-700 transition hover:bg-gray-200 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary-500/50 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
							aria-label="切换前后摄像头"
							on:click={flipCamera}
						>
							<SwitchCamera class="size-5" />
						</button>
					</Tooltip>
				{/if}
				<Tooltip content="挂断">
					<button
						type="button"
						class="flex size-14 items-center justify-center rounded-full bg-red-600 text-white shadow-sm transition hover:bg-red-700 active:scale-95 focus-visible:ring-2 focus-visible:ring-red-500/50"
						aria-label="挂断"
						on:click={hangUp}
					>
						<PhoneOff class="size-6" />
					</button>
				</Tooltip>
			{:else}
				<button
					type="button"
					class="min-h-11 rounded-full bg-gray-100 px-5 text-sm font-medium text-gray-800 transition hover:bg-gray-200 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary-500/50 dark:bg-gray-800 dark:text-gray-100 dark:hover:bg-gray-700"
					on:click={() => void saving.then(onClose)}
				>
					关闭
				</button>
				<button
					type="button"
					class="min-h-11 rounded-full bg-primary-600 px-5 text-sm font-medium text-white transition hover:bg-primary-700 active:scale-95 focus-visible:ring-2 focus-visible:ring-primary-500/50 dark:bg-primary-500 dark:hover:bg-primary-400"
					on:click={start}
				>
					重新连接
				</button>
			{/if}
		</footer>
	</div>
</div>
