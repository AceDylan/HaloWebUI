<script lang="ts">
	// Hermes' own message gateway (Telegram, QQ…) on the 「消息网关」 page: each platform's
	// connection with a switch, a restart, the emergency stop (hermes pause / resume) and the
	// newest errors from Hermes' log. A switch acts at once (no save bar): hermes keeps it
	// in config.yaml and applies it to the running gateway (plugin gateway_ctl.py). api_server has
	// no switch — this page reaches Hermes through it.
	import { onDestroy, onMount } from 'svelte';
	import { slide } from 'svelte/transition';
	import { quintOut } from 'svelte/easing';
	import { toast } from 'svelte-sonner';
	import {
		getHermesGateway,
		restartHermesGateway,
		setHermesEstop,
		switchHermesGatewayPlatform,
		type HermesGateway,
		type HermesGatewayPlatform
	} from '$lib/apis/hermes';
	import {
		ESTOP_SCOPE,
		describeEstop,
		formatPlatformLabel,
		formatPlatformState,
		gatewayPlatformTone,
		gatewaySettling,
		gatewaySwitchOn
	} from '$lib/utils/hermes-admin';
	import { revealExpandedSection } from '$lib/utils/expanded-section-scroll';
	import Switch from '$lib/components/common/Switch.svelte';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import ChevronDown from '$lib/components/icons/ChevronDown.svelte';
	import HermesRecentErrors from './HermesRecentErrors.svelte';
	import HermesExtensions from './HermesExtensions.svelte';

	const POLL_MS = 3000;
	// A restart or a reconnect that takes longer than this is no longer watched.
	const SETTLE_LIMIT_MS = 120_000;

	let snapshot: HermesGateway | null = null;
	let loadError = '';
	let loading = false;
	/** the platform id being switched, or 'restart' */
	let busy: string | null = null;
	let expanded = true;
	let sectionEl: HTMLElement;

	let restartPending = false;
	let sawGatewayGo = false;
	let settleStarted = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let destroyed = false;

	let confirmOff: HermesGatewayPlatform | null = null;
	let showConfirmOff = false;
	let showConfirmRestart = false;
	let showConfirmPause = false;

	const toneDot: Record<string, string> = {
		ok: 'bg-green-500',
		warn: 'bg-amber-500',
		down: 'bg-red-500',
		off: 'bg-gray-300 dark:bg-gray-600'
	};

	$: restarting = restartPending || snapshot?.gateway.state === 'restarting';
	$: active = snapshot?.gateway.active ?? 0;
	$: stateChip = loadError
		? { tone: 'down', label: '连不上' }
		: restarting
			? { tone: 'warn', label: '重启中…' }
			: paused
				? { tone: 'warn', label: '已暂停新任务' }
				: snapshot
				? { tone: 'ok', label: '运行中' }
				: { tone: 'off', label: '读取中…' };
	$: offLabel = confirmOff ? formatPlatformLabel(confirmOff.id) : '';
	$: estop = loadError ? null : (snapshot?.estop ?? null);
	$: paused = !!estop?.engaged;

	const message = (e: unknown) => {
		if (typeof e === 'string') return e || '请求失败';
		const err = (e ?? {}) as { message?: string; detail?: string };
		return err.message || err.detail || '请求失败';
	};

	const stopTimer = () => {
		if (timer) clearTimeout(timer);
		timer = null;
	};

	function schedule() {
		stopTimer();
		if (destroyed) return;
		if (!restartPending && !gatewaySettling(snapshot)) {
			settleStarted = 0;
			return;
		}
		settleStarted ||= Date.now();
		if (Date.now() - settleStarted > SETTLE_LIMIT_MS) {
			settleStarted = 0;
			if (restartPending) {
				restartPending = false;
				if (!snapshot || loadError) loadError = '网关重启后一直没回来，去看看 Hermes 日志';
			}
			return;
		}
		timer = setTimeout(() => load(true), POLL_MS);
	}

	async function load(quiet = false) {
		if (!quiet) loading = true;
		try {
			const next = await getHermesGateway(localStorage.token);
			if (destroyed) return;
			snapshot = next;
			loadError = '';
			if (next.gateway.state === 'restarting') sawGatewayGo = true;
			if (restartPending && sawGatewayGo && next.gateway.state === 'running') {
				restartPending = false;
				toast.success('Hermes 网关已重启');
			}
		} catch (e) {
			if (destroyed) return;
			// Unreachable is expected while it restarts; otherwise say why.
			if (restartPending) sawGatewayGo = true;
			else loadError = message(e);
		} finally {
			loading = false;
			schedule();
		}
	}

	function onSwitch(platform: HermesGatewayPlatform, on: boolean) {
		if (on) {
			apply(platform, true);
			return;
		}
		confirmOff = platform;
		showConfirmOff = true;
	}

	// The Switch flips itself on click: reassigning puts every switch back to what hermes says.
	const revertSwitches = () => (snapshot = snapshot);

	async function apply(platform: HermesGatewayPlatform, on: boolean) {
		const label = formatPlatformLabel(platform.id);
		busy = platform.id;
		try {
			snapshot = await switchHermesGatewayPlatform(localStorage.token, platform.id, on);
			loadError = '';
			toast.success(on ? `${label} 已打开，正在连接` : `${label} 已关闭`);
		} catch (e) {
			revertSwitches();
			toast.error(message(e));
		} finally {
			busy = null;
			schedule();
		}
	}

	async function restart() {
		busy = 'restart';
		try {
			await restartHermesGateway(localStorage.token);
			restartPending = true;
			sawGatewayGo = false;
			settleStarted = 0;
			toast.success('Hermes 网关正在重启，回来后这里会自动刷新');
		} catch (e) {
			toast.error(message(e));
		} finally {
			busy = null;
			schedule();
		}
	}

	async function switchEstop(engaged: boolean, reason = '') {
		busy = 'estop';
		try {
			const next = await setHermesEstop(localStorage.token, engaged, reason);
			if (snapshot) snapshot = { ...snapshot, estop: next };
			toast.success(engaged ? 'Hermes 已暂停新任务' : 'Hermes 已恢复，下一轮就接着派发');
		} catch (e) {
			toast.error(message(e));
		} finally {
			busy = null;
		}
	}

	async function toggle() {
		expanded = !expanded;
		if (expanded) await revealExpandedSection(sectionEl);
	}

	onMount(() => load());
	onDestroy(() => {
		destroyed = true;
		stopTimer();
	});
</script>

<ConfirmDialog
	bind:show={showConfirmOff}
	title={`关闭 ${offLabel}？`}
	message={`关闭后 Hermes 不再收发 ${offLabel} 消息（HaloWebUI 推到 ${offLabel} 的通知也会停），重启网关后仍保持关闭，直到在这里重新打开。`}
	confirmLabel="关闭"
	on:confirm={() => {
		if (confirmOff) apply(confirmOff, false);
		confirmOff = null;
	}}
	on:cancel={() => {
		confirmOff = null;
		revertSwitches();
	}}
/>

<ConfirmDialog
	bind:show={showConfirmRestart}
	title="重启 Hermes 网关？"
	message={`${active ? `进行中的 ${active} 个 Hermes 任务会先收尾或被打断（对话可以接着继续）。` : ''}网关一般半分钟左右回来，期间 Telegram、QQ 和网页里的 Hermes 都暂时用不了。`}
	confirmLabel="重启"
	on:confirm={restart}
/>

<ConfirmDialog
	bind:show={showConfirmPause}
	title="暂停 Hermes 新任务？"
	message={`和 hermes pause 一样：${ESTOP_SCOPE}Telegram / QQ 里发消息会收到“已暂停”的提示。随时可以在这里恢复，不用重启。`}
	input
	inputPlaceholder="原因（可不填，会显示在提示里）"
	confirmLabel="暂停"
	on:confirm={(e) => switchEstop(true, e.detail ?? '')}
/>

<section
	bind:this={sectionEl}
	class="glass-section scroll-mt-2 p-5 space-y-5 transition-all duration-300"
	data-hermes-gateway-section
>
	<div class="flex items-center gap-3">
		<button
			type="button"
			class="flex min-w-0 flex-1 items-center text-left"
			aria-expanded={expanded}
			on:click={toggle}
		>
			<div class="flex min-w-0 items-center gap-3">
				<div class="glass-icon-badge bg-emerald-50 dark:bg-emerald-950/30">
					<svg
						xmlns="http://www.w3.org/2000/svg"
						fill="none"
						viewBox="0 0 24 24"
						stroke-width="1.75"
						stroke="currentColor"
						class="size-[18px] text-emerald-600 dark:text-emerald-400"
						aria-hidden="true"
					>
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							d="M8.25 3v1.5M4.5 8.25H3m18 0h-1.5M4.5 12H3m18 0h-1.5m-15 3.75H3m18 0h-1.5M8.25 19.5V21M12 3v1.5m0 15V21m3.75-18v1.5m0 15V21m-9-1.5h10.5a2.25 2.25 0 0 0 2.25-2.25V6.75a2.25 2.25 0 0 0-2.25-2.25H6.75A2.25 2.25 0 0 0 4.5 6.75v10.5a2.25 2.25 0 0 0 2.25 2.25Zm.75-12h9v9h-9v-9Z"
						/>
					</svg>
				</div>
				<div class="min-w-0">
					<div class="text-base font-semibold text-gray-800 dark:text-gray-100">
						Hermes 消息网关
					</div>
					<div class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
						<span class="inline-flex items-center gap-1.5" data-hermes-gateway-state>
							<span class="size-1.5 rounded-full {toneDot[stateChip.tone]}" aria-hidden="true"
							></span>{stateChip.label}
						</span>
						{#if active && !loadError}
							<span>· {active} 个任务进行中</span>
						{/if}
					</div>
				</div>
			</div>
		</button>
		{#if estop}
			<button
				type="button"
				class="shrink-0 px-3 py-1 text-xs font-medium rounded-full border transition disabled:cursor-not-allowed disabled:opacity-50 {paused
					? 'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-500/60 dark:bg-amber-500/10 dark:text-amber-200'
					: 'border-[var(--surface-border-strong)] text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/5'}"
				disabled={restarting || busy !== null}
				title={paused ? '恢复派发新任务' : ESTOP_SCOPE}
				on:click={() => (paused ? switchEstop(false) : (showConfirmPause = true))}
				data-hermes-estop
			>
				{busy === 'estop' ? '请求中…' : paused ? '恢复' : '暂停'}
			</button>
		{/if}
		<button
			type="button"
			class="shrink-0 px-3 py-1 text-xs font-medium rounded-full border border-[var(--surface-border-strong)] text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/5 transition disabled:cursor-not-allowed disabled:opacity-50"
			disabled={!snapshot || !!loadError || restarting || busy !== null}
			on:click={() => (showConfirmRestart = true)}
			data-hermes-gateway-restart
		>
			{busy === 'restart' ? '请求中…' : '重启'}
		</button>
		<button
			type="button"
			class="shrink-0 transform transition-transform duration-200 {expanded ? 'rotate-180' : ''}"
			aria-label={expanded ? '收起' : '展开'}
			on:click={toggle}
		>
			<ChevronDown className="size-5 text-gray-400" />
		</button>
	</div>

	{#if expanded}
		<div transition:slide={{ duration: 200, easing: quintOut }} class="space-y-3">
			{#if paused && estop}
				<div
					class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300/70 bg-amber-50/80 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100"
					role="status"
					data-hermes-estop-banner
				>
					<div class="min-w-0">
						<div class="font-medium break-words">{describeEstop(estop)}</div>
						<div class="mt-0.5 text-xs opacity-80">{ESTOP_SCOPE}</div>
					</div>
				</div>
			{/if}
			{#if loadError}
				<div
					class="glass-item flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
					role="alert"
				>
					<span class="min-w-0 break-words text-gray-500 dark:text-gray-400">{loadError}</span>
					<button
						type="button"
						class="px-3 py-1 text-xs font-medium rounded-full border border-[var(--surface-border-strong)] text-gray-700 hover:bg-gray-50 dark:text-gray-200 dark:hover:bg-white/5 transition"
						disabled={loading}
						on:click={() => load()}
						data-hermes-gateway-retry
					>
						{loading ? '重试中…' : '重试'}
					</button>
				</div>
			{:else if !snapshot}
				<div class="py-6 text-center text-gray-400">读取 Hermes 网关…</div>
			{:else if snapshot.platforms.length === 0}
				<div class="py-6 text-center text-gray-400">Hermes 没有接入任何聊天平台</div>
			{:else}
				<div class="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
					{#each snapshot.platforms as platform (platform.id)}
						{@const label = formatPlatformLabel(platform.id)}
						<div
							class="glass-item flex min-w-0 items-center justify-between gap-3 px-4 py-3"
							data-hermes-platform={platform.id}
						>
							<div class="flex min-w-0 items-center gap-3">
								<span
									class="size-2.5 shrink-0 rounded-full {toneDot[
										gatewayPlatformTone(platform.state)
									]}"
									aria-hidden="true"
								></span>
								<div class="min-w-0">
									<div class="truncate font-medium">{label}</div>
									<div class="truncate text-xs text-gray-500" data-hermes-platform-state>
										{formatPlatformState(platform.state)}{platform.error
											? ` · ${platform.error}`
											: ''}{platform.switchable ? '' : ' · HaloWebUI 经它连接 Hermes'}
									</div>
								</div>
							</div>
							{#if platform.switchable}
								<Switch
									state={gatewaySwitchOn(platform)}
									disabled={busy !== null || restarting}
									ariaLabel={`${label}：${gatewaySwitchOn(platform) ? '关闭' : '打开'}`}
									on:change={(e) => onSwitch(platform, e.detail)}
								/>
							{:else}
								<span class="shrink-0 text-xs text-gray-500">常开</span>
							{/if}
						</div>
					{/each}
				</div>
				<p class="text-xs text-gray-500">关掉的平台在网关重启后仍保持关闭。</p>
			{/if}
			<HermesRecentErrors />
			<HermesExtensions />
		</div>
	{/if}
</section>
