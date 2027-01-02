<script lang="ts">
	// The games are what one does while anything runs (background runners, 精答, 讨论, 生图, 视频,
	// 协作, 普通对话, or a pending command approval): show what is running (compact mini ticker inside
	// a game, full chips in the hall), pause clock games when anything finishes or needs attention,
	// and handle live command approvals right inside 星港 without abandoning the current round.
	import { onDestroy, onMount } from 'svelte';
	import { steerHermesRun } from '$lib/apis/hermes';
	import { hermesActiveRuns, hermesBackgroundRuns, user, workActivity } from '$lib/stores';
	import { formatError } from '$lib/utils/format-error';
	import { createRunStopper } from '$lib/utils/runner-stop';
	import { orbitApproval, setOrbitApprovalMinimized } from './approval-bridge';
	import { artUrl } from './art';
	import { askDealtWith, askKeyOf, askOnCard, dealAsks, errandsFor, stock } from './errands';
	import { offPlays } from './off';
	import { lookForAsks, type PortAskItem } from './port-asks';
	import { save } from './save';
	import { buzz, play } from './sfx';
	import { getPackedTakeout, isTakeoutSettled, takeoutRevision } from './takeout-data';
	import {
		collectWatchItems,
		diffWatch,
		runningCaption,
		steerableRunsOf,
		type SteerableRunBrief,
		type WatchItem,
		type WatchNotice
	} from './task-watch';
	import { holdClose, resting, taskNews, type Place } from './ui';

	/** Accepts either a bare chatId or an in-app href ("/answer/...", "/teams/...", "/c/..."). */
	export let onOpen: (target: string) => void;
	export let onFinished: () => void = () => {};
	/** Open a pending QUESTION / inbox approval right inside 星港 without leaving the current game. */
	export let onOpenAsk: ((item: PortAskItem) => void) | null = null;
	/** Navigate to another room inside 星港 (e.g. Diner to pack a bento) when not inside a locked round. */
	export let onGo: ((place: Place) => void) | null = null;
	/** Current place inside 星港 so we don't offer jumping to the same room. */
	export let currentPlace: Place = 'port';
	/** Ask keys already answered during this 星港 session. */
	export let answeredAskKeys: ReadonlySet<string> = new Set();
	/** in a game: compact single-line live ticker instead of multi-row chips */
	export let quiet = false;

	let notices: WatchNotice[] = [];
	let live: WatchItem[] = [];
	let asks: PortAskItem[] = [];
	let seenAskKeys = new Set<string>();
	let dismissedAskKeys = new Set<string>();
	let lastAskScan = 0;
	let scanningAsks = false;
	let asksInitialized = false;
	let alive = true;
	let initialized = false;
	let expanded = false;
	let now = Date.now() / 1000;
	let armedStopId: string | null = null;
	let stoppingRunId: string | null = null;
	const stopper = createRunStopper((state) => {
		armedStopId = state.armed;
		stoppingRunId = state.stopping;
	});

	let steerOpen = false;
	let steerRunId = '';
	let steerText = '';
	let steerBusy = false;
	let steerNote = '';
	let steerError = '';
	$: steerable = steerableRunsOf(activeRuns);
	$: activeSteerRun = (steerable.find((r) => r.run_id === steerRunId) ?? steerable[0] ?? null) as SteerableRunBrief | null;
	$: if (!steerable.length && steerOpen) {
		steerOpen = false;
		steerError = '';
	}

	function toggleSteer(runId = '') {
		if (!steerable.length) return;
		if (runId) steerRunId = runId;
		steerOpen = !steerOpen;
		steerError = '';
		steerNote = '';
		play('tap');
	}

	async function sendSteer() {
		const target = activeSteerRun;
		const text = steerText.trim();
		if (!target || !text || steerBusy) return;
		steerBusy = true;
		steerError = '';
		steerNote = '';
		try {
			await steerHermesRun(localStorage.token, target.chat_id, target.message_id, target.run_id, text);
			steerText = '';
			steerNote = `✓ 已补话给「${target.title}」`;
			play('snap');
			buzz(18);
		} catch (error) {
			const ended = typeof error === 'object' && error !== null && (error as { runEnded?: boolean }).runEnded;
			steerError = ended ? '这条回复刚跑完了，直接去对话看结果吧' : formatError(error, '没能插上话，已保留输入内容');
			play('no');
		} finally {
			steerBusy = false;
		}
	}

	async function scanAsks(force = false) {
		if (!onOpenAsk || $user?.role !== 'admin' || $resting) return;
		const token = typeof localStorage !== 'undefined' ? localStorage.token : '';
		if (!token) return;
		const t = Date.now();
		if (scanningAsks || (!force && t - lastAskScan < 8000)) return;
		scanningAsks = true;
		lastAskScan = t;
		try {
			const skip = new Set([...answeredAskKeys, ...dismissedAskKeys]);
			const found = await lookForAsks(token, skip);
			if (!alive || !found) return;
			const fresh = found.some((item) => !seenAskKeys.has(item.key));
			for (const item of found) seenAskKeys.add(item.key);
			asks = found;
			dealAsks(found, dismissedAskKeys);
			if (!asksInitialized) {
				asksInitialized = true;
			} else if (fresh && found.length) {
				play('snap');
				buzz([45, 35, 45]);
				taskNews.update((n) => n + 1);
			}
		} finally {
			scanningAsks = false;
		}
	}

	onMount(() => {
		void scanAsks(true);
	});

	let runners = $hermesBackgroundRuns ?? [];
	let work = $workActivity ?? [];
	let activeRuns = $hermesActiveRuns ?? [];

	function sync() {
		const next = collectWatchItems(runners, work, activeRuns, now);
		if (!initialized) {
			initialized = true;
			live = next;
			// If an approval is already waiting the moment 星港 opens, surface it immediately.
			const urgent = next
				.filter((item) => item.kind === 'approval')
				.map((item) => ({
					key: `wait:${item.key}`,
					kind: item.kind,
					urgent: true,
					text: item.title ? `命令等你审批：${item.title.slice(0, 26)}` : '有一条命令等你审批',
					action: '去审批',
					href: item.href,
					icon: item.icon,
					requestId: item.requestId
				}));
			if (urgent.length) {
				notices = urgent;
			}
			return;
		}
		const fresh = diffWatch(live, next);
		live = next;
		if (!live.length) expanded = false;
		// Clear approval/waiting banners once the item is no longer waiting.
		const stillWaiting = new Set(next.filter((i) => i.state === 'waiting').map((i) => `wait:${i.key}`));
		notices = notices.filter((n) => !n.urgent || stillWaiting.has(n.key));
		if (!fresh.length) return;
		const existing = new Set(notices.map((n) => n.key));
		const added = fresh.filter((n) => !existing.has(n.key));
		if (!added.length) return;
		notices = [...notices, ...added];
		// put aside: the page one is on tells it itself
		if (!$resting) {
			play(added.some((n) => n.urgent) ? 'snap' : 'win');
			buzz(added.some((n) => n.urgent) ? [45, 35, 45] : [60, 60, 60]);
		}
		taskNews.update((n) => n + 1);
		if (added.some((n) => n.kind === 'runner')) {
			onFinished();
			// A runner just ended: check shortly whether its report ended with QUESTION: so it can be answered in-place.
			setTimeout(() => alive && void scanAsks(true), 1200);
		} else if (added.some((n) => n.urgent)) {
			void scanAsks(true);
		}
	}

	let askTick = 0;
	const clock = setInterval(() => {
		now = Date.now() / 1000;
		live = collectWatchItems(runners, work, activeRuns, now);
		askTick += 1;
		if (
			askTick % 4 === 0 &&
			(live.length > 0 || asks.length > 0) &&
			typeof document !== 'undefined' &&
			document.visibilityState === 'visible'
		) {
			void scanAsks(false);
		}
	}, 15_000);

	const offRunners = hermesBackgroundRuns.subscribe((rows) => {
		runners = rows ?? [];
		sync();
	});
	const offWork = workActivity.subscribe((rows) => {
		work = rows ?? [];
		sync();
	});
	const offActive = hermesActiveRuns.subscribe((rows) => {
		activeRuns = rows ?? [];
		sync();
	});

	onDestroy(() => {
		alive = false;
		clearInterval(clock);
		stopper.dispose();
		offRunners();
		offWork();
		offActive();
	});

	const dismiss = (key: string) => {
		notices = notices.filter((n) => n.key !== key);
	};
	const dismissAsk = (key: string) => {
		dismissedAskKeys = new Set([...dismissedAskKeys, key]);
		asks = asks.filter((a) => a.key !== key);
	};
	/** in the hall the card 真事 speaks of them, unless it is turned off or done for today */
	$: inHall = new Set(currentPlace === 'port' && !$offPlays.has('errand') ? errandsFor($save, $stock).map((one) => one.key) : []);
	$: visibleAsks = asks.filter(
		(a) =>
			!answeredAskKeys.has(a.key) &&
			!dismissedAskKeys.has(a.key) &&
			!askDealtWith($save, a.key) &&
			$askOnCard !== askKeyOf(a.key) &&
			!inHall.has(askKeyOf(a.key)) &&
			!(a.ask.type === 'approval' && $orbitApproval)
	);
	/** One command is asked about in one place: not here while its sheet is up or put away above, nor
	 * when it stands among `visibleAsks` already. */
	$: shownNotices = notices.filter(
		(n) =>
			n.kind !== 'approval' ||
			(!($orbitApproval && (!n.requestId || $orbitApproval.request.request_id === n.requestId)) &&
				!visibleAsks.some((a) => a.ask.type === 'approval' && !!a.href && a.href === n.href))
	);

	const canApproveInPlace = (requestId?: string) =>
		!!$orbitApproval && (!requestId || $orbitApproval.request.request_id === requestId);
	const canPackBento = (row: WatchItem) => {
		void $takeoutRevision;
		return (
			row.kind === 'runner' &&
			!$offPlays.has('takeout') &&
			!!row.runId &&
			!!onGo &&
			currentPlace !== 'diner' &&
			!$holdClose &&
			!getPackedTakeout(row.runId) &&
			!isTakeoutSettled($save, row.runId)
		);
	};

	const openInPlace = () => {
		play('tap');
		setOrbitApprovalMinimized(false);
	};
	const pressStop = (row: WatchItem) => {
		if (!row.runId) return;
		play(armedStopId === row.runId ? 'snap' : 'tap');
		void stopper.press({ run_id: row.runId, agent: row.agent || row.label });
	};

	$: head = live.find((item) => item.state === 'waiting' || (item.quietMinutes ?? 0) > 0) ?? live[0] ?? null;
	$: anyAlert = live.some((item) => item.state === 'waiting' || (item.quietMinutes ?? 0) > 0);
</script>

{#if $orbitApproval?.minimized}
	<div class="news is-urgent" role="status" data-halo-port-notice="approval-minimized">
		<img src={artUrl('icon-shield')} alt="" />
		<span>命令审批已收起：{$orbitApproval.request.command?.slice(0, 26) || '等你处理'}</span>
		<button type="button" class="g-btn is-small is-gold" data-halo-port-approve-here on:click={openInPlace}>原地审批</button>
	</div>
{/if}

{#each visibleAsks.slice(0, 2) as askItem (askItem.key)}
	<div
		class="news is-urgent"
		role="status"
		data-halo-port-notice={askItem.ask.type === 'question' ? 'question' : 'inbox-approval'}
	>
		<img src={artUrl(askItem.ask.type === 'approval' ? 'icon-shield' : 'icon-paper')} alt="" />
		<span>
			{askItem.ask.type === 'question'
				? `${askItem.ask.runner || askItem.agent || '任务'}有 ${askItem.ask.questions.length} 个问题等你确认：${askItem.title.slice(0, 20)}`
				: `命令等你审批：${askItem.ask.command.slice(0, 24)}`}
		</span>
		{#if onOpenAsk}
			<button
				type="button"
				class="g-btn is-small is-gold"
				data-halo-port-answer-here={askItem.id}
				on:click={() => onOpenAsk?.(askItem)}
			>
				{askItem.ask.type === 'question' ? '原地回答' : '原地审批'}
			</button>
		{/if}
		<button type="button" class="g-x" aria-label="知道了" on:click={() => dismissAsk(askItem.key)}>×</button>
	</div>
{/each}

{#each shownNotices as row (row.key)}
	<div class="news" class:is-urgent={row.urgent} role="status" data-halo-port-notice={row.kind}>
		<img src={artUrl(row.icon)} alt="" />
		<span>{row.text}</span>
		{#if row.href}
			<button type="button" class="g-btn is-small {row.urgent ? 'is-gold' : 'is-mint'}" on:click={() => onOpen(row.href)}>{row.action}</button>
		{/if}
		<button type="button" class="g-x" aria-label="知道了" on:click={() => dismiss(row.key)}>×</button>
	</div>
{/each}

{#if !quiet && (live.length || steerable.length)}
	<div class="now" data-halo-port-live>
		{#each live.slice(0, 4) as row (row.key)}
			<span class="now-chip">
				<button
					type="button"
					class:is-wait={row.state === 'waiting' || (row.quietMinutes ?? 0) > 0}
					title={row.activity || runningCaption(row, now)}
					on:click={() =>
						row.kind === 'approval' && canApproveInPlace(row.requestId)
							? openInPlace()
							: row.href && onOpen(row.href)}
				>
					<img src={artUrl(row.icon)} alt="" />
					<span>{runningCaption(row, now)}</span>
				</button>
				{#if row.kind === 'runner' && row.runId && $user?.role === 'admin'}
					<button
						type="button"
						class="now-stop"
						class:is-armed={armedStopId === row.runId}
						disabled={stoppingRunId === row.runId}
						data-halo-port-live-stop={row.runId}
						title={armedStopId === row.runId ? `再点一次停止 ${row.label}` : `原地停止 ${row.label}`}
						on:click={() => pressStop(row)}
					>
						{stoppingRunId === row.runId ? '停止中…' : armedStopId === row.runId ? '确认停' : '停'}
					</button>
				{/if}
			</span>
		{/each}
		{#if steerable.length}
			<button
				type="button"
				class="now-steer"
				aria-pressed={steerOpen}
				data-halo-port-steer-toggle
				on:click={() => toggleSteer()}
			>
				{steerOpen ? '收起插话' : `给对话插话${steerable.length > 1 ? ` (${steerable.length})` : ''}`}
			</button>
		{/if}
	</div>
	{#if steerOpen && activeSteerRun}
		<form class="steer-box" data-halo-port-steer-form on:submit|preventDefault={() => void sendSteer()}>
			{#if steerable.length > 1}
				<select
					aria-label="选择要插话的对话"
					data-halo-port-steer-select
					bind:value={steerRunId}
					on:keydown|stopPropagation
					on:keyup|stopPropagation
				>
					{#each steerable as run (run.run_id)}
						<option value={run.run_id}>{run.title}</option>
					{/each}
				</select>
			{/if}
			<input
				type="text"
				placeholder={`给「${activeSteerRun.title}」补充一句方向，不离开星港…`}
				aria-label="插话内容"
				data-halo-port-steer-input
				bind:value={steerText}
				on:keydown|stopPropagation
				on:keyup|stopPropagation
			/>
			<button type="button" class="g-btn is-small is-gold" disabled={steerBusy || !steerText.trim()} data-halo-port-steer-send on:click={() => void sendSteer()}>
				{steerBusy ? '发送中…' : '补一句'}
			</button>
			{#if steerNote}<small class="steer-ok" role="status" data-halo-port-steer-ok>{steerNote}</small>{/if}
			{#if steerError}<small class="steer-err" role="alert" data-halo-port-steer-err>{steerError}</small>{/if}
		</form>
	{/if}
{:else if quiet && (head || steerable.length)}
	<div class="mini-wrap" data-halo-port-mini>
		<button
			type="button"
			class="mini-bar"
			class:is-alert={anyAlert}
			aria-expanded={expanded}
			data-halo-port-mini-toggle
			on:click={() => (expanded = !expanded)}
		>
			<img src={artUrl(head ? head.icon : 'feat-chat')} alt="" />
			<span class="mini-text">
				<b>{head ? runningCaption(head, now) : `对话进行中：${steerable[0].title}`}</b>
				{#if head?.activity}<small>{head.activity}</small>{/if}
			</span>
			{#if live.length > 1}<em class="mini-more">+{live.length - 1}</em>{/if}
			<span class="mini-act">{expanded ? '收起' : '任务'}</span>
		</button>
		{#if expanded}
			<ul class="mini-list" data-halo-port-mini-list>
				{#each live.slice(0, 5) as row (row.key)}
					<li class:is-alert={row.state === 'waiting' || (row.quietMinutes ?? 0) > 0}>
						<img src={artUrl(row.icon)} alt="" />
						<div class="mini-row">
							<b>{runningCaption(row, now)}</b>
							{#if row.activity || row.title}
								<small>{row.activity || row.title}</small>
							{/if}
						</div>
						<span class="mini-btns">
							{#if row.kind === 'approval' && canApproveInPlace(row.requestId)}
								<button type="button" class="g-btn is-small is-gold" data-halo-port-approve-here on:click={openInPlace}>原地审批</button>
							{:else}
								{#if canPackBento(row)}
									<button
										type="button"
										class="g-btn is-small is-gold"
										data-halo-port-mini-bento={row.runId}
										on:click={() => {
											expanded = false;
											onGo?.('diner');
										}}
									>
										配便当
									</button>
								{/if}
								{#if row.kind === 'runner' && row.runId && $user?.role === 'admin'}
									<button
										type="button"
										class="g-btn is-small"
										class:is-coral={armedStopId === row.runId}
										disabled={stoppingRunId === row.runId}
										data-halo-port-mini-stop={row.runId}
										on:click={() => pressStop(row)}
									>
										{stoppingRunId === row.runId ? '停止中…' : armedStopId === row.runId ? '确认停止' : '停止'}
									</button>
								{/if}
								{#if row.href}
									<button type="button" class="g-btn is-small" on:click={() => onOpen(row.href)}>去看看</button>
								{/if}
							{/if}
						</span>
					</li>
				{/each}
				{#if steerable.length && activeSteerRun}
					<li class="mini-steer-row">
						<form class="steer-box is-mini" data-halo-port-steer-form on:submit|preventDefault={() => void sendSteer()}>
							{#if steerable.length > 1}
								<select
									aria-label="选择要插话的对话"
									data-halo-port-steer-select
									bind:value={steerRunId}
									on:keydown|stopPropagation
									on:keyup|stopPropagation
								>
									{#each steerable as run (run.run_id)}
										<option value={run.run_id}>{run.title}</option>
									{/each}
								</select>
							{/if}
							<input
								type="text"
								placeholder={`给「${activeSteerRun.title}」实时插话（不退出当前局）…`}
								aria-label="插话内容"
								data-halo-port-steer-input
								bind:value={steerText}
								on:keydown|stopPropagation
								on:keyup|stopPropagation
							/>
							<button type="button" class="g-btn is-small is-gold" disabled={steerBusy || !steerText.trim()} data-halo-port-steer-send on:click={() => void sendSteer()}>
								{steerBusy ? '发送中…' : '补一句'}
							</button>
							{#if steerNote}<small class="steer-ok" role="status" data-halo-port-steer-ok>{steerNote}</small>{/if}
							{#if steerError}<small class="steer-err" role="alert" data-halo-port-steer-err>{steerError}</small>{/if}
						</form>
					</li>
				{/if}
			</ul>
		{/if}
	</div>
{/if}

<style>
	.news,
	.now {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 12px;
	}
	.news {
		background: #d5f7e4;
		border-bottom: 3px solid var(--ink);
		font-weight: 700;
	}
	.news.is-urgent {
		background: #ffe7b8;
	}
	.news span {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.now {
		flex-wrap: wrap;
		padding: 8px 14px 0;
	}
	.now-chip {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		max-width: 100%;
	}
	.now button {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 34px;
		padding: 2px 12px 2px 3px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #fffdf8;
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 700;
		cursor: pointer;
	}
	.now button.now-stop {
		padding: 2px 9px;
		background: #ffe6df;
		font-size: 11.5px;
		font-weight: 850;
	}
	.now button.now-stop.is-armed {
		background: var(--coral);
	}
	.now button.now-steer {
		padding: 2px 11px;
		background: #dff2ff;
		font-size: 12px;
		font-weight: 850;
	}
	.now button.now-steer[aria-pressed='true'] {
		background: var(--gold);
	}
	.steer-box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin: 6px 14px 0;
		padding: 6px 8px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: #fff9e8;
	}
	.steer-box.is-mini {
		width: 100%;
		margin: 0;
		padding: 5px 7px;
	}
	.steer-box select {
		max-width: 150px;
		min-height: 32px;
		padding: 2px 6px;
		border: 2px solid var(--ink);
		border-radius: 9px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 12px;
		font-weight: 750;
	}
	.steer-box input {
		flex: 1 1 160px;
		min-width: 0;
		min-height: 32px;
		padding: 4px 9px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 13px;
	}
	.steer-ok {
		flex: 1 1 100%;
		color: #15803d;
		font-size: 12px;
		font-weight: 800;
	}
	.steer-err {
		flex: 1 1 100%;
		color: #b3261e;
		font-size: 12px;
		font-weight: 800;
	}
	.mini-steer-row {
		padding: 4px 0 2px;
	}
	.now button.is-wait {
		background: #fff0cc;
	}
	.mini-wrap {
		position: relative;
		border-bottom: 2.5px solid var(--ink);
		background: #f5ecff;
	}
	.mini-bar {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 7px;
		min-height: 34px;
		padding: 3px 10px;
		border: 0;
		background: transparent;
		color: var(--ink);
		font-size: 12px;
		text-align: left;
		cursor: pointer;
	}
	.mini-bar.is-alert {
		background: #ffeec2;
	}
	.mini-bar img,
	.mini-list img {
		width: 22px;
		height: 22px;
		flex: none;
		border-radius: 50%;
		border: 2px solid var(--ink);
		object-fit: cover;
	}
	.mini-text {
		display: flex;
		flex: 1;
		min-width: 0;
		align-items: baseline;
		gap: 6px;
	}
	.mini-text b {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		font-weight: 850;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.mini-text small {
		flex: 1 1 0;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.mini-more {
		flex: none;
		padding: 0 6px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-size: 11px;
		font-style: normal;
		font-weight: 900;
	}
	.mini-act {
		flex: none;
		padding: 1px 7px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		font-size: 11px;
		font-weight: 800;
	}
	.mini-list {
		margin: 0;
		padding: 6px 10px 8px;
		list-style: none;
		border-top: 2px dashed rgba(42, 20, 64, 0.2);
		background: var(--paper);
	}
	.mini-list li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		padding: 5px 4px;
	}
	.mini-list li + li {
		border-top: 1.5px dashed rgba(42, 20, 64, 0.14);
	}
	.mini-list li.is-alert {
		background: #fff7dd;
		border-radius: 10px;
	}
	.mini-row {
		flex: 1 1 140px;
		min-width: 0;
	}
	.mini-btns {
		display: inline-flex;
		flex: none;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		margin-left: auto;
	}
	.mini-row b,
	.mini-row small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.mini-row b {
		font-size: 12.5px;
		font-weight: 850;
	}
	img {
		width: 28px;
		height: 28px;
		border-radius: 50%;
		border: 2px solid var(--ink);
		object-fit: cover;
	}
</style>
