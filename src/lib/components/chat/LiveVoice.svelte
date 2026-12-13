<script lang="ts">
	// 实时语音（Gemini Live）浮层：边说边听、随时打断，需要动手时模型交给 Hermes。
	// 每说完一轮就把转写（和 Hermes 的完整结果）写进当前对话，挂断后可以接着打字聊。
	import { onDestroy, onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import {
		AudioLines,
		LoaderCircle,
		Mic,
		MicOff,
		PhoneOff,
		SwitchCamera,
		Video,
		VideoOff
	} from 'lucide-svelte';
	import { chatId } from '$lib/stores';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import { lockBodyScroll, unlockBodyScroll } from '$lib/utils/body-scroll-lock';
	import { trapTab } from '$lib/utils/focus-trap';
	import {
		LiveVoiceSession,
		liveSocketUrl,
		type LiveServerEvent,
		type LiveStatus
	} from '$lib/utils/live-voice/session';
	import {
		addFinishedJob,
		addTranscript,
		emptyTranscript,
		finishTurn,
		type HermesJob,
		type LiveTurn
	} from '$lib/utils/live-voice/turns';

	export let getContext: () => { role: string; content: string }[];
	export let onTurn: (turn: LiveTurn) => Promise<void> | void;
	export let onClose: () => void;

	type Approval = { ref: string; description: string; command: string; choices: string[] };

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
	let jobs: HermesJob[] = [];
	let approvals: Approval[] = [];
	let endedReason = '';
	let muted = false;
	let cameraOn = false;
	let facing: 'user' | 'environment' = 'environment';
	let inputLevel = 0;
	let outputLevel = 0;
	let session: LiveVoiceSession | null = null;
	let dialogEl: HTMLDivElement;
	let listEl: HTMLDivElement;
	let videoEl: HTMLVideoElement;
	let saving: Promise<void> = Promise.resolve();

	$: running = jobs.filter((job) => job.state === 'running');
	$: orbScale = 1 + Math.min(0.35, (status === 'speaking' ? outputLevel : inputLevel) * 0.35);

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

	const scrollToEnd = async () => {
		await tick();
		if (listEl) listEl.scrollTop = listEl.scrollHeight;
	};

	const onEvent = (event: LiveServerEvent) => {
		switch (event.type) {
			case 'transcript':
				transcript = addTranscript(transcript, event.role, event.text);
				void scrollToEnd();
				break;
			case 'turn_complete':
				commit();
				break;
			case 'hermes': {
				const job: HermesJob = {
					id: event.id,
					task: event.task,
					state: event.state,
					output: event.output
				};
				jobs = [...jobs.filter((item) => item.id !== job.id), job];
				if (job.state !== 'running') transcript = addFinishedJob(transcript, job);
				break;
			}
			case 'approval':
				approvals = [...approvals, event];
				break;
			case 'approval_done':
				approvals = approvals.filter((item) => item.ref !== event.ref);
				if (event.choice === 'timeout') toast.warning('审批等待超时，Hermes 不会执行这条命令');
				else if (!event.accepted) toast.warning('审批没有送达 Hermes，请在对话里查看任务状态');
				break;
		}
	};

	const start = async () => {
		endedReason = '';
		status = 'connecting';
		muted = false;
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
					cameraOn = false;
					approvals = [];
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
		if (session) session.hangUp();
		else void saving.then(onClose);
	};

	const toggleMute = () => {
		muted = !muted;
		session?.setMuted(muted);
	};

	const toggleCamera = async () => {
		if (!session) return;
		if (cameraOn) {
			session.stopCamera();
			cameraOn = false;
			return;
		}
		cameraOn = true;
		await tick();
		try {
			await session.startCamera(videoEl, facing);
		} catch {
			cameraOn = false;
			toast.error('打不开摄像头，请检查浏览器权限');
		}
	};

	const flipCamera = async () => {
		facing = facing === 'environment' ? 'user' : 'environment';
		if (session && cameraOn) {
			try {
				await session.startCamera(videoEl, facing);
			} catch {
				toast.error('切换摄像头失败');
			}
		}
	};

	const answer = (approval: Approval, choice: string) => {
		session?.send({ type: 'approval', ref: approval.ref, choice });
	};

	const onKeydown = (event: KeyboardEvent) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			hangUp();
		} else if (dialogEl) {
			trapTab(event, dialogEl);
		}
	};

	// 新对话第一次写入后才有对话 ID：补告诉服务器，Hermes 用它当会话。
	$: if (session && $chatId) session.send({ type: 'chat', chat_id: $chatId });

	onMount(() => {
		lockBodyScroll();
		dialogEl?.focus();
		void start();
	});

	onDestroy(() => {
		unlockBodyScroll();
		// 离开对话页时挂断，并收起浮层，免得回到对话页又自动开始通话。
		session?.hangUp();
		onClose();
	});
</script>

<svelte:window on:keydown={onKeydown} />

<div
	class="fixed inset-0 z-[60] flex items-stretch justify-center bg-black/50 min-[600px]:items-center min-[600px]:p-4"
	data-testid="live-voice"
>
	<div
		bind:this={dialogEl}
		role="dialog"
		aria-modal="true"
		aria-label="实时语音"
		tabindex="-1"
		class="flex w-full flex-col bg-white text-gray-800 outline-none dark:bg-gray-900 dark:text-gray-100 h-[100dvh] min-[600px]:h-[min(760px,92dvh)] min-[600px]:max-w-xl min-[600px]:rounded-3xl min-[600px]:shadow-xl"
	>
		<header class="flex items-center gap-2 px-4 pt-4 pb-2">
			<AudioLines class="size-5 shrink-0 text-primary-600 dark:text-primary-400" />
			<div class="min-w-0 flex-1">
				<div class="text-sm font-semibold">实时语音</div>
				<div class="truncate text-xs text-gray-500 dark:text-gray-400" aria-live="polite">
					{endedReason || STATUS_TEXT[status]}
				</div>
			</div>
		</header>

		<div class="flex flex-col items-center gap-3 px-4 py-3">
			{#if cameraOn}
				<video
					bind:this={videoEl}
					playsinline
					muted
					class="w-full max-h-[30dvh] rounded-2xl bg-black object-contain"
				></video>
			{:else}
				<div
					class="flex size-28 items-center justify-center rounded-full transition-transform duration-100 motion-reduce:transition-none {status ===
					'speaking'
						? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
						: status === 'listening'
							? 'bg-primary-500/15 text-primary-600 dark:text-primary-400'
							: 'bg-gray-500/10 text-gray-500'}"
					style="transform: scale({orbScale})"
					aria-hidden="true"
				>
					{#if status === 'connecting' || status === 'reconnecting'}
						<LoaderCircle
							class="size-10 animate-spin motion-reduce:animate-none [@media(hover:none)_and_(pointer:coarse)]:animate-none"
						/>
					{:else if muted}
						<MicOff class="size-10" />
					{:else}
						<AudioLines class="size-10" />
					{/if}
				</div>
			{/if}
		</div>

		<div bind:this={listEl} class="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-2" aria-live="polite">
			{#if transcript.lines.length === 0 && !endedReason}
				<p class="pt-4 text-center text-sm text-gray-500 dark:text-gray-400">
					直接开口说话。要查你的笔记、服务器或让它动手做事时，它会交给 Hermes。
					外放时建议戴耳机，避免把自己的声音当成打断。
				</p>
			{/if}
			{#each transcript.lines as line (line.id)}
				<div class="flex {line.role === 'user' ? 'justify-end' : 'justify-start'}">
					<div
						class="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm {line.role ===
						'user'
							? 'bg-gray-100 dark:bg-gray-800'
							: 'bg-primary-500/10'}"
					>
						{line.text}
					</div>
				</div>
			{/each}

			{#each jobs as job (job.id)}
				<div class="rounded-2xl border border-gray-200 px-3 py-2 text-sm dark:border-gray-700">
					<div class="flex items-center gap-2">
						{#if job.state === 'running'}
							<LoaderCircle
								class="size-4 shrink-0 animate-spin motion-reduce:animate-none [@media(hover:none)_and_(pointer:coarse)]:animate-none"
							/>
						{/if}
						<span class="font-medium">
							{job.state === 'running' ? 'Hermes 处理中' : job.state === 'done' ? 'Hermes 已完成' : 'Hermes 未完成'}
						</span>
					</div>
					<div class="mt-1 text-gray-600 dark:text-gray-300">{job.task}</div>
					{#if job.output}
						<details class="mt-1">
							<summary class="cursor-pointer text-xs text-gray-500">查看结果（也已写进对话）</summary>
							<div class="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-xs">
								{job.output}
							</div>
						</details>
					{/if}
				</div>
			{/each}

			{#each approvals as approval (approval.ref)}
				<div
					class="rounded-2xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-700 dark:bg-amber-950/40"
					role="alertdialog"
					aria-label="Hermes 请求执行命令"
				>
					<div class="font-medium">Hermes 请求执行命令</div>
					{#if approval.description}
						<div class="mt-1">{approval.description}</div>
					{/if}
					{#if approval.command}
						<pre
							class="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-white/70 p-2 font-mono text-xs dark:bg-black/30">{approval.command}</pre>
					{/if}
					<div class="mt-2 flex flex-wrap gap-2">
						{#each approval.choices as choice}
							<button
								type="button"
								class="min-h-10 rounded-full px-4 text-sm font-medium {choice === 'deny'
									? 'bg-gray-200 text-gray-800 dark:bg-gray-700 dark:text-gray-100'
									: 'bg-amber-500 text-white hover:bg-amber-600'}"
								on:click={() => answer(approval, choice)}
							>
								{CHOICE_TEXT[choice] ?? choice}
							</button>
						{/each}
					</div>
				</div>
			{/each}
		</div>

		{#if running.length}
			<div class="px-4 pb-1 text-xs text-gray-500 dark:text-gray-400">
				Hermes 正在处理 {running.length} 个任务，挂断后它会继续做完
			</div>
		{/if}

		<footer
			class="flex items-center justify-center gap-4 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]"
		>
			{#if session}
				<button
					type="button"
					class="flex size-12 items-center justify-center rounded-full {muted
						? 'bg-red-100 text-red-600 dark:bg-red-950/50 dark:text-red-400'
						: 'bg-gray-100 dark:bg-gray-800'}"
					aria-label={muted ? '打开麦克风' : '静音'}
					aria-pressed={muted}
					on:click={toggleMute}
				>
					{#if muted}<MicOff class="size-5" />{:else}<Mic class="size-5" />{/if}
				</button>
				<button
					type="button"
					class="flex size-12 items-center justify-center rounded-full {cameraOn
						? 'bg-primary-600 text-white'
						: 'bg-gray-100 dark:bg-gray-800'}"
					aria-label={cameraOn ? '关闭摄像头' : '打开摄像头'}
					aria-pressed={cameraOn}
					on:click={toggleCamera}
				>
					{#if cameraOn}<Video class="size-5" />{:else}<VideoOff class="size-5" />{/if}
				</button>
				{#if cameraOn}
					<button
						type="button"
						class="flex size-12 items-center justify-center rounded-full bg-gray-100 dark:bg-gray-800"
						aria-label="切换前后摄像头"
						on:click={flipCamera}
					>
						<SwitchCamera class="size-5" />
					</button>
				{/if}
				<button
					type="button"
					class="flex size-14 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-700"
					aria-label="挂断"
					on:click={hangUp}
				>
					<PhoneOff class="size-6" />
				</button>
			{:else}
				<button
					type="button"
					class="min-h-11 rounded-full bg-gray-100 px-5 text-sm font-medium dark:bg-gray-800"
					on:click={() => void saving.then(onClose)}
				>
					关闭
				</button>
				<button
					type="button"
					class="min-h-11 rounded-full bg-primary-600 px-5 text-sm font-medium text-white hover:bg-primary-700"
					on:click={start}
				>
					重新连接
				</button>
			{/if}
		</footer>
	</div>
</div>
