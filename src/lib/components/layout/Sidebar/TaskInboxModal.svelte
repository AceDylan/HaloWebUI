<script lang="ts">
	import { launch } from '$lib/components/orbit/launch';
	import { askErrand } from '$lib/components/orbit/ui';
	import { playOn } from '$lib/components/orbit/on';
	import { book, stampOfTask, stamps } from '$lib/components/orbit/records';
	import { STAMP_KINDS } from '$lib/components/orbit/stamps';
	import StampView from '$lib/components/orbit/StampView.svelte';
	import { loadVoyages, recallVoyages, voyages } from '$lib/components/orbit/voyages';
	import { runnerModelLabel } from '$lib/utils/run-activity';
	import StatusChip from '$lib/components/teams/StatusChip.svelte';
	import { inboxChipStatus } from '$lib/utils/status-chip-map';
	import { createEventDispatcher, getContext, onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import dayjs from 'dayjs';
	import relativeTime from 'dayjs/plugin/relativeTime';

	import {
		user,
		hermesBackgroundRuns,
		mobile,
		showHermesSessions,
		showSidebar
	} from '$lib/stores';
	import {
		getTaskInbox, markHermesChatRead, restoreHidden,
		importHermesSession,
		actOnTaskInboxItem,
		type TaskInboxAction,
		type InboxSource,
		type TaskInboxItem,
		type TaskInboxResponse
	} from '$lib/apis/hermes';
	import { refreshHermesActivitySoon } from '$lib/utils/hermes-activity';
	import Modal from '$lib/components/common/Modal.svelte';
	import TaskWindowButton from '$lib/components/layout/TaskWindowButton.svelte';
	import { importResultNotice } from '$lib/utils/hermes-session-link';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import XMark from '$lib/components/icons/XMark.svelte';

	dayjs.extend(relativeTime);

	const dispatch = createEventDispatcher();
	const i18n = getContext('i18n');

	export let show = false;

	type TabKey = 'all' | 'attention' | 'running' | 'ended';
	type SourceFilter = 'all' | 'web' | 'telegram' | 'qqbot' | 'cli';

	const KIND_LABEL: Record<string, string> = {
		hermes: 'Hermes',
		runner: '后台执行',
		team: '协作',
		answer: '精答',
		discuss: '讨论',
		video: '视频',
		auto: '自动',
		chat: '对话',
		image: '生图',
		session: '会话'
	};

	const SOURCE_LABEL: Record<string, string> = {
		web: '网页',
		telegram: 'Telegram',
		qqbot: 'QQ',
		cli: 'CLI'
	};

	const UPSTREAM_SOURCES: InboxSource[] = ['telegram', 'qqbot', 'runner'];
	const upstreamLabel = (src: InboxSource) => src === 'runner' ? '后台执行记录' : SOURCE_LABEL[src];

	let inbox: TaskInboxResponse | null = null;
	// This modal has no persistent history. Only report successes actually seen
	// during this opening; never reuse a time across users or browser sessions.
	let lastSuccess: Partial<Record<InboxSource, number>> = {};
	$: unavailable = UPSTREAM_SOURCES.filter((src) => inbox?.source_status?.[src] === 'unavailable');
	$: unconfigured = UPSTREAM_SOURCES.filter((src) => inbox?.source_status?.[src] === 'not_configured');
	let loading = false;
	let error = '';
	let tab: TabKey = 'attention';
	let tabPickedManually = false;
	let sourceFilter: SourceFilter = 'all';
	let importingId: string | null = null;
	let loaded = false;
	let requestSeq = 0;

	let armedAction = '';
	let pendingAction: TaskInboxAction | null = null;
	let modalEpoch = 0;
	let destroyed = false;
	let uncertainIds = new Set<string>();
	let removingId: string | null = null;
	let armTimer: ReturnType<typeof setTimeout> | null = null;

	const clearArm = () => {
		if (armTimer) {
			clearTimeout(armTimer);
			armTimer = null;
		}
		armedAction = '';
	};

	onDestroy(() => {
		destroyed = true;
		modalEpoch++;
		clearArm();
	});

	let endedPage = 1;
	let days = 7;
	let keyword = '';
	let failedOnly = false;
	let unreadOnly = false;
	function pickTab(next: TabKey) {
		tab = next;
		tabPickedManually = true;
		hiddenOnly = failedOnly = unreadOnly = false;
		clearArm();
	}
	function clearFilters() {
		keyword = '';
		sourceFilter = 'all';
		pickTab('all');
	}
	let hiddenOnly = false;
	let saving = false;
	const updateInbox = async (restore?:TaskInboxItem) => {
		if (saving || stale) return;
		const epoch=modalEpoch, token=localStorage.token;
		saving=true;
		try {
			if(restore) await restoreHidden(token,restore);
			else for (const item of visibleItems.filter(i=>i.unread && i.chat_id)) {
				if(epoch!==modalEpoch || token!==localStorage.token) return;
				await markHermesChatRead(token,item.chat_id!);
			}
			refreshHermesActivitySoon();
		} catch(e) { toast.error(formatError(e)); }
		finally {
			saving=false;
			if(show && epoch===modalEpoch) void load();
		}
	};
	/** 集邮册: every finished task of an admin brings a stamp */
	$: collects = $playOn && $user?.role === 'admin';
	let pageError = false;
	let stale = false;
	const load = async (autoPickTab = false, page = endedPage) => {
		const seq = ++requestSeq;
		loading = true;
		pageError = false;
		error = '';
		try {
			const data = await getTaskInbox(localStorage.token, days, page);
			if (seq !== requestSeq) return;
			endedPage = page;
			inbox = data;
			stale = false;
			const seen = { ...lastSuccess };
			for (const src of UPSTREAM_SOURCES) {
				if (data.source_status?.[src] === 'ok') seen[src] = Date.now();
				else if (data.source_status?.[src] !== 'unavailable') delete seen[src];
			}
			lastSuccess = seen;
			if (autoPickTab && !tabPickedManually) {
				if (data.attention.length > 0) tab = 'attention';
				else if (data.running.length > 0) tab = 'running';
				else tab = 'ended';
			}
		} catch (e) {
			if (seq !== requestSeq) return;
			const expired = (e as Error)?.name === 'HermesSessionExpiredError';
			if (expired) inbox = null;
			if (page > endedPage && inbox) { pageError = true; return; }
			stale = !!inbox;
			clearArm();
			error = expired
				? '登录已过期，请重新登录。' : '没能读取任务收件箱，请重试。';
		} finally {
			if (seq === requestSeq) loading = false;
		}
	};

	$: if (show && !loaded) {
		loaded = true;
		endedPage = 1;
		stale = false;
		tabPickedManually = false;
		keyword = ''; hiddenOnly = failedOnly = unreadOnly = false;
		sourceFilter = 'all';
		void load(true);
		if (collects) {
			recallVoyages($user?.id ?? '');
			void loadVoyages(60_000);
		}
	}
	$: if (!show && loaded) {
		loaded = false;
		modalEpoch++;
		importingId = null;
		removingId = null;
		pendingAction = null;
		requestSeq++;
		loading = false;
		error = '';
		inbox = null;
		lastSuccess = {};
		uncertainIds = new Set();
		clearArm();
	}

	// Telegram / QQ runners report no events here: while one is going and the inbox is open,
	// re-read it so its step and "在做" stay current (stops when it closes or nothing runs).
	const LIVE_REFRESH_MS = 15000;
	let liveTimer: ReturnType<typeof setInterval> | null = null;
	$: watchLive = show && Boolean(inbox?.running.some((item) => item.id.startsWith('runner-stat:')));
	$: if (watchLive && !liveTimer) {
		liveTimer = setInterval(() => {
			if (!loading && !saving && !removingId && document.visibilityState === 'visible') void load();
		}, LIVE_REFRESH_MS);
	} else if (!watchLive && liveTimer) {
		clearInterval(liveTimer);
		liveTimer = null;
	}
	onDestroy(() => {
		if (liveTimer) clearInterval(liveTimer);
	});

	$: allItems = inbox ? [...inbox.attention, ...inbox.running, ...inbox.ended, ...(inbox.hidden ?? [])] : [];
	$: availableSources = (['all', 'web', 'telegram', 'qqbot', 'cli'] as SourceFilter[]).filter(
		(src) => src === 'all' || src === sourceFilter || allItems.some((item) => item.source === src)
	);
	$: term = keyword.trim().toLowerCase();
	$: hasFilters = !!term || failedOnly || unreadOnly || hiddenOnly || sourceFilter !== 'all';
	const matching = (items: TaskInboxItem[], source: SourceFilter, text: string) =>
		items.filter(i => (source === 'all' || i.source === source) && (!text ||
			[i.title, i.summary, i.activity, i.status_label, KIND_LABEL[i.kind], SOURCE_LABEL[i.source],
				i.kind === 'runner' ? i.model : '', i.reasoning_effort]
				.join(' ').toLowerCase().includes(text)));

	$: attentionItems = matching(inbox?.attention ?? [], sourceFilter, term);
	$: runningItems = matching(inbox?.running ?? [], sourceFilter, term);
	$: endedItems = matching(inbox?.ended ?? [], sourceFilter, term);
	$: hiddenItems = matching(inbox?.hidden ?? [], sourceFilter, term);
	$: combined = [...attentionItems, ...runningItems, ...endedItems];
	$: sweepCounts = inbox
		? {
				attention: inbox.attention.length,
				running: inbox.running.length,
				ended: inbox.ended.length,
				unread: [...inbox.running, ...inbox.ended].filter((i) => i.unread).length,
				failed: inbox.ended.filter((i) => i.status === 'failed').length
			}
		: null;
	$: visibleItems = hiddenOnly ? hiddenItems : unreadOnly ? combined.filter(i => i.unread) :
		failedOnly ? endedItems.filter(i => i.status === 'failed') :
		tab === 'all' ? combined : tab === 'attention' ? attentionItems : tab === 'running' ? runningItems : endedItems;
	$: showHistory = tab === 'ended' || tab === 'all' || hiddenOnly || unreadOnly;
	$: special = hiddenOnly || failedOnly || unreadOnly;

	const when = (ts: number) => {
		if (!ts) return '';
		const d = dayjs.unix(ts);
		return d.isValid() ? d.fromNow() : '';
	};

	const recoveryHint = (item: TaskInboxItem) => {
		if (item.recovery === 'continue') return item.kind === 'team' ? '可以接着做' : '可继续原任务';
		if (item.recovery === 'restart') return item.restart_href ? '' : '需重新发起';
		return '';
	};

	const dotClass = (item: TaskInboxItem) => {
		if (item.bucket === 'attention') return 'bg-amber-500';
		if (item.bucket === 'running') return 'bg-blue-500';
		if (item.unread) return 'bg-emerald-500';
		if (item.status === 'failed') return 'bg-red-500';
		if (item.status === 'stopped') return 'bg-gray-400';
		return 'bg-emerald-500/75';
	};

	const startAgain = async (href: string) => {
		show = false;
		if ($mobile) showSidebar.set(false);
		await goto(href);
	};
	const openItem = async (item: TaskInboxItem) => {
		if (importingId) return;
		if (item.href) {
			show = false;
			if ($mobile) showSidebar.set(false);
			await goto(item.href);
			return;
		}
		if (item.session_id) {
			const epoch = modalEpoch, token = localStorage.token;
			const sameLogin = () => !destroyed && localStorage.token === token;
			const stillOpen = () => sameLogin() && show && modalEpoch === epoch;
			importingId = item.id;
			let result: Awaited<ReturnType<typeof importHermesSession>>;
			try {
				result = await importHermesSession(token, item.session_id);
			} catch (e) {
				if (stillOpen()) toast.error(formatError(e));
				return;
			} finally {
				// Closing and reopening can start another import, even for this same row.
				if (modalEpoch === epoch) importingId = null;
			}
			if (!sameLogin()) return;
			// A completed import may still change the sidebar list. Closing the dialog
			// abandons only the intent to switch pages, not the server-side import.
			if (result.created || result.updated) dispatch('change');
			if (!stillOpen()) return;
			const notice = importResultNotice(result, 'Telegram / QQ');
			if (notice) toast.info(notice);
			show = false;
			if ($mobile) showSidebar.set(false);
			try {
				await goto(`/c/${result.chat_id}`);
			} catch (e) {
				if (sameLogin()) toast.error(formatError(e));
			}
			return;
		}
		// Non-web runner run without a direct chat link: open Hermes Sessions so user can pick the TG/QQ thread
		show = false;
		showHermesSessions.set(true);
	};

	const canStop = (item: TaskInboxItem) =>
		item.bucket !== 'ended' && (item.stop_ref || /^(runner|team|auto):/.test(item.id)) &&
		!item.id.startsWith('image:studio:') && item.kind !== 'session' &&
		!(item.bucket === 'attention' && item.kind === 'video');

	const actionKey = (item: TaskInboxItem, action: TaskInboxAction) =>
		JSON.stringify([action, item.id, action === 'stop' ? item.stop_ref : null]);

	const actOnItem = async (item: TaskInboxItem, action: TaskInboxAction) => {
		if (removingId || stale) return;
		const key = actionKey(item, action);
		if (armedAction !== key) {
			clearArm();
			armedAction = key;
			armTimer = setTimeout(clearArm, 5000);
			return;
		}
		clearArm();
		removingId = item.id;
		pendingAction = action;
		const token = localStorage.token;
		const epoch = modalEpoch;
		try {
			const res = action === 'stop' && item.stop_ref
				? await actOnTaskInboxItem(token, item.id, action, item.stop_ref)
				: await actOnTaskInboxItem(token, item.id, action);
			if (!show || modalEpoch !== epoch || localStorage.token !== token) return;
			if (action === 'hide') {
				if (!res.dismissed) throw new Error('未能保存隐藏设置');
				// Hide only inside this inbox. Keep the actual live run (and its chat banner).
				requestSeq++; // stale reads started before hiding mustn't put the row back
				loading = false;
				if (inbox) {
					const drop = (list: TaskInboxItem[]) => list.filter((entry) =>
						entry.id !== item.id && !(item.run_id && entry.run_id === item.run_id));
					const attention = drop(inbox.attention), running = drop(inbox.running), ended = drop(inbox.ended);
					inbox = { ...inbox, attention, running, ended, hidden:[item,...(inbox.hidden??[])],
						counts: { attention: attention.length, running: running.length, ended: ended.length } };
				}
				toast.success('仅从收件箱隐藏，未停止任务');
			} else if (res.outcome === 'stopped' || res.outcome === 'ended') {
				uncertainIds.delete(key);
				uncertainIds = new Set(uncertainIds);
				if (item.run_id) hermesBackgroundRuns.update((runs) => runs.filter((r) => r.run_id !== item.run_id));
				toast.success(res.outcome === 'ended' ? '任务已结束，无需停止' : '已确认停止');
				refreshHermesActivitySoon(100);
				await load(); // reload the truthful state, not an optimistic removal
			} else {
				uncertainIds = new Set([...uncertainIds, key]);
				toast.warning(res.outcome === 'unsupported' ? '请到发起端停止，或在这里只隐藏' : '停止尚未确认，任务已保留，可刷新或重试');
			}
		} catch (e) {
			if (!show || modalEpoch !== epoch || localStorage.token !== token) return;
			if (action === 'stop') uncertainIds = new Set([...uncertainIds, key]);
			toast.error(`${action === 'stop' ? '停止未确认' : '未能隐藏'}：${formatError(e)}`);
		} finally {
			if (modalEpoch === epoch) {
				removingId = null;
				pendingAction = null;
			}
		}
	};
</script>

<Modal size="lg" bind:show>
	<div class="flex max-h-[90dvh] flex-col" data-halo-task-inbox-modal>
		<div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-5 pt-4 pb-2 dark:text-gray-200">
			<div class="whitespace-nowrap text-base font-semibold text-gray-900 dark:text-gray-100">任务收件箱</div>
			<div class="ml-auto flex items-center sm:gap-1.5">
				{#if $user?.role === 'admin' || $playOn}
					<button
						type="button"
						class="inline-flex items-center gap-1 rounded-full border border-sky-500/25 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-700 transition hover:bg-sky-500/20 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300 dark:hover:bg-sky-400/20"
						data-halo-open-port
						on:click={() => {
							show = false;
							launch('port');
						}}
					>
						<svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
							<circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
							<ellipse cx="12" cy="12" rx="9.5" ry="4" transform="rotate(-24 12 12)" />
						</svg>
						<span>星港</span>
					</button>
				{/if}
				{#if $playOn && $user?.role === 'admin' && (inbox?.attention.length ?? 0) > 1}
					<button
						type="button"
						class="rounded-full px-2.5 py-1 text-xs font-medium text-gray-500 transition hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-850 dark:hover:text-gray-100"
						title="一张卡一件，办完一件再来一件"
						data-halo-inbox-one-by-one
						on:click={() => {
							show = false;
							askErrand.set(true);
							launch('port');
						}}
					>
						逐件处理
					</button>
				{/if}
				<TaskWindowButton
					class="rounded-full px-2.5 py-1 text-xs font-medium text-gray-500 transition hover:bg-gray-100 hover:text-gray-900 dark:text-gray-400 dark:hover:bg-gray-850 dark:hover:text-gray-100"
					onOpened={() => (show = false)}
				/>
				<button
					type="button"
					class="rounded-full px-2.5 py-1 text-xs font-medium text-gray-500 transition hover:bg-gray-100 hover:text-gray-900 disabled:opacity-50 dark:text-gray-400 dark:hover:bg-gray-850 dark:hover:text-gray-100"
					disabled={loading}
					on:click={() => load(false)}
					data-halo-task-inbox-refresh
				>
					{$i18n.t('Refresh')}
				</button>
				<button
					type="button"
					class="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-850 dark:hover:text-gray-200"
					aria-label={$i18n.t('Close')}
					on:click={() => {
						show = false;
					}}
				>
					<XMark className="size-5" />
				</button>
			</div>
			<p class="basis-full text-xs text-gray-500 dark:text-gray-400">
				汇总最近 {days} 天网页各工作台与 Telegram / QQ 的待处理、进行中与已结束任务
			</p>
		</div>

		<div class="flex flex-wrap items-center gap-2 px-5 pb-2 text-xs dark:text-gray-200">
			<input type="search" aria-label="搜索已加载任务" value={keyword}
				on:input={(e) => {
					const next = e.currentTarget.value;
					if (!keyword.trim() && next.trim() && !special) pickTab('all');
					keyword = next;
					clearArm();
				}}
				placeholder="在已加载任务中搜索" class="workspace-field basis-40 grow"/>
			<select class="bg-transparent py-2" aria-label="查询范围" bind:value={days} disabled={loading}
				on:change={(e)=>{days=Number(e.currentTarget.value); inbox=null; endedPage=1; void load(false,1)}}>
				<option value={7}>7 天</option><option value={30}>30 天</option>
			</select>
			<button class="py-2" aria-pressed={unreadOnly} on:click={() => {
				const next = !unreadOnly;
				pickTab('all');
				unreadOnly = next;
			}}>{unreadOnly ? '✓ ' : ''}只看未读</button>
			<button class="py-2" aria-pressed={failedOnly} on:click={() => {
				const next = !failedOnly;
				pickTab('ended');
				failedOnly = next;
			}}>{failedOnly ? '✓ ' : ''}只看失败</button>
			<button class="py-2" aria-pressed={hiddenOnly} on:click={() => {
				const next = !hiddenOnly;
				pickTab(tab);
				hiddenOnly = next;
			}}>{hiddenOnly ? '✓ ' : ''}已隐藏 {hiddenItems.length}</button>
			{#if collects}
				<button class="py-2 text-sky-700 dark:text-sky-300" data-halo-open-stamps on:click={() => {
					show = false;
					void launch('stamps');
				}}>集邮册 {$book.size}/{STAMP_KINDS}</button>
			{/if}
			{#if hasFilters}<button class="py-2 text-sky-700 dark:text-sky-300" on:click={clearFilters}>清除筛选</button>{/if}
			{#if !hiddenOnly && visibleItems.some(i=>i.unread && i.chat_id)}
				<button disabled={saving || stale} on:click={()=>updateInbox()}>本页标为已读</button>
			{/if}
		</div>
		<!-- Bucket tabs -->
		{#if $playOn && $user?.id && sweepCounts && !loading}
			{#await import('$lib/components/orbit/InboxSweepBar.svelte') then { default: InboxSweepBar }}
				<InboxSweepBar
					counts={sweepCounts}
					owner={$user.id}
					onFocusPending={() => {
						if (inbox?.attention.length) {
							pickTab('attention');
						} else {
							pickTab('all');
							unreadOnly = true;
						}
					}}
				/>
			{:catch}<!-- optional play layer -->{/await}
		{/if}
		<div class="flex flex-wrap items-center gap-1.5 px-5 pb-2">
			<button type="button" class="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium transition {!special && tab === 'all'
				? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)]'
				: 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-850 dark:text-gray-300 dark:hover:bg-gray-800'}"
				aria-pressed={!special && tab === 'all'} data-halo-task-inbox-tab="all"
				on:click={() => pickTab('all')}>全部 {combined.length}</button>
			<button
				type="button"
				class="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium transition {!special && tab ===
				'attention'
					? 'bg-amber-500/15 text-amber-800 ring-1 ring-inset ring-amber-500/30 dark:text-amber-300'
					: 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-850 dark:text-gray-300 dark:hover:bg-gray-800'}"
				aria-pressed={!special && tab === 'attention'}
				data-halo-task-inbox-tab="attention"
				on:click={() => pickTab('attention')}
			>
				<span>等我处理</span>
				{#if attentionItems.length > 0}
					<span
						class="rounded-full bg-amber-500 px-1.5 py-0.5 text-2xs font-semibold text-gray-950"
						>{attentionItems.length}</span
					>
				{/if}
			</button>

			<button
				type="button"
				class="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium transition {!special && tab ===
				'running'
					? 'bg-blue-500/15 text-blue-700 ring-1 ring-inset ring-blue-500/30 dark:text-blue-300'
					: 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-850 dark:text-gray-300 dark:hover:bg-gray-800'}"
				aria-pressed={!special && tab === 'running'}
				data-halo-task-inbox-tab="running"
				on:click={() => pickTab('running')}
			>
				<span>进行中</span>
				{#if runningItems.length > 0}
					<span class="rounded-full bg-blue-600 px-1.5 py-0.5 text-2xs font-semibold text-white"
						>{runningItems.length}</span
					>
				{/if}
			</button>

			<button
				type="button"
				class="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium transition {!special && tab ===
				'ended'
					? 'bg-[var(--sidebar-active-bg)] text-[var(--sidebar-active-fg)]'
					: 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-gray-850 dark:text-gray-300 dark:hover:bg-gray-800'}"
				aria-pressed={!special && tab === 'ended'}
				data-halo-task-inbox-tab="ended"
				on:click={() => pickTab('ended')}
			>
				<span>已结束</span>
				{#if endedItems.length > 0}
					<span
						class="rounded-full bg-gray-400/25 px-1.5 py-0.5 text-2xs font-semibold text-current"
						>{endedItems.length}</span
					>
				{/if}
			</button>

			{#if sourceFilter !== 'all' || availableSources.length > 2}
				<div class="ml-auto flex flex-wrap items-center gap-1">
					{#each availableSources as src (src)}
						<button
							type="button"
							class="rounded-full px-2 py-2 text-xs font-medium transition {sourceFilter === src
								? 'bg-gray-900 text-white dark:bg-gray-100 dark:text-gray-900'
								: 'text-gray-500 hover:bg-gray-100 dark:text-gray-400 dark:hover:bg-gray-850'}"
							aria-pressed={sourceFilter === src}
							data-halo-task-inbox-source={src}
							on:click={() => {
								sourceFilter = src;
								clearArm();
							}}
						>
							{src === 'all' ? '全部来源' : SOURCE_LABEL[src] ?? src}
						</button>
					{/each}
				</div>
			{/if}
		</div>

		<hr class="border-gray-100 dark:border-gray-850" />

		{#if inbox && stale}
			<div role="status" class="flex flex-wrap items-center gap-2 px-5 py-2 text-xs text-amber-700 dark:text-amber-300">
				<span>{error || '正在重试…'} 以下为上次读取的记录，刷新成功后可操作。</span>
				<button type="button" class="underline" disabled={loading} on:click={() => load()}>重试刷新</button>
			</div>
		{/if}
		{#if inbox && !error && unavailable.length}
			<div role="status" class="mx-3 mt-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-800 dark:text-amber-200" data-halo-task-inbox-partial>
				<div class="flex flex-wrap items-baseline justify-between gap-2">
					<span>部分来源未能读取，下方只显示已查到的任务。</span>
					<button type="button" class="font-medium underline disabled:opacity-50" disabled={loading} on:click={() => load(false)} data-halo-task-inbox-retry>重试</button>
				</div>
				{#each unavailable as src}
					<span class="mr-3 inline-block" data-halo-task-inbox-unavailable={src}>
						{upstreamLabel(src)}：暂不可用{#if lastSuccess[src]}（上次成功查询 {dayjs(lastSuccess[src]).format('MM-DD HH:mm')}）{/if}
					</span>
				{/each}
			</div>
		{/if}
		{#if inbox && !error && unconfigured.length}
			<p class="px-5 pt-2 text-xs text-gray-500 dark:text-gray-400" data-halo-task-inbox-unconfigured>
				{unconfigured.map(upstreamLabel).join('、')}：当前没有可用的 Hermes 连接，未纳入查询。
			</p>
		{/if}

		<div class="max-h-[55dvh] overflow-y-auto px-3 py-2.5 scrollbar-hidden dark:text-gray-200">
			{#if loading && !inbox}
				<div class="flex justify-center py-10"><Spinner className="size-5" /></div>
			{:else if error && !inbox}
				<div class="flex flex-col items-center gap-2 py-10 text-sm text-gray-500">
					<div class="max-w-full truncate">{error}</div>
					<button
						type="button"
						class="rounded-full bg-gray-100 px-3 py-1 text-xs font-medium hover:bg-gray-200 dark:bg-gray-850 dark:hover:bg-gray-800"
						on:click={() => load(false)}
					>
						重新加载
					</button>
				</div>
			{:else if visibleItems.length === 0}
				<div class="py-10 text-center text-sm text-gray-500 dark:text-gray-400" data-halo-task-inbox-empty>
					{#if unavailable.length || hasFilters}
						已查到的来源中，没有符合当前筛选的任务。
					{:else if tab === 'all'}
						最近 {days} 天没有任务记录
					{:else if tab === 'attention'}
						目前没有等你处理的任务
					{:else if tab === 'running'}
						当前没有进行中的任务
					{:else}
						最近 {days} 天没有已结束的任务记录
					{/if}
				</div>
			{:else}
				<div class="flex flex-col gap-1">
					{#each visibleItems as item (item.id)}
						<div
							class="group flex items-start gap-2 rounded-xl px-2.5 py-2 transition hover:bg-gray-50 dark:hover:bg-gray-850"
							data-halo-task-inbox-item={item.id}
							data-halo-task-inbox-bucket={item.bucket}
						>
							<button
								type="button"
								class="flex min-w-0 flex-1 items-start gap-2.5 text-left disabled:cursor-wait"
								disabled={importingId !== null}
								on:click={() => openItem(item)}
							>
								<span class="relative mt-1.5 flex h-2 w-2 shrink-0">
									{#if item.bucket === 'running' || item.bucket === 'attention'}
										<span
											class="absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 {dotClass(
												item
											)}"
										></span>
									{/if}
									<span class="relative inline-flex h-2 w-2 rounded-full {dotClass(item)}"></span>
								</span>

								<div class="min-w-0 flex-1">
									<div class="flex flex-wrap items-center gap-1.5">
										<span class="truncate text-sm font-medium text-gray-900 dark:text-gray-100">
											{item.title}
										</span>
										<span
											class="shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300"
										>
											{KIND_LABEL[item.kind] ?? item.kind}
										</span>
										{#if item.source !== 'web'}
											<span
												class="shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium bg-sky-500/10 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300"
												data-halo-task-inbox-source-badge={item.source}
											>
												{SOURCE_LABEL[item.source] ?? item.source}
											</span>
										{/if}
										<span class="inline-flex shrink-0"
											><StatusChip status={inboxChipStatus(item)} label={item.status_label} /></span
										>
									</div>

									<div
										class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500 dark:text-gray-400"
									>
										{#if when(item.timestamp)}
											<span class="shrink-0">{when(item.timestamp)}</span>
										{/if}
										{#if recoveryHint(item)}
											<span
												class="shrink-0 font-medium {item.recovery === 'continue'
													? 'text-sky-700 dark:text-sky-300'
													: 'text-amber-700 dark:text-amber-300'}"
												data-halo-task-inbox-recovery={item.recovery}
											>
												· {recoveryHint(item)}
											</span>
										{/if}
										{#if item.duration_s != null}<span>{Math.round(item.duration_s)} 秒</span>{/if}
										{#if item.cost_usd != null}<span>{item.cost_partial?'部分 ':''}{item.cost_estimated?'估算 ':''}${item.cost_usd.toFixed(3)}</span>{/if}
										{#if item.summary}
											<span class="min-w-0 truncate">· {item.summary}</span>
										{/if}
									</div>
									{#if item.kind === 'runner' && item.bucket === 'running'}
										<div class="mt-1 text-xs text-gray-600 dark:text-gray-300 [overflow-wrap:anywhere]" data-runner-model>
											{runnerModelLabel(item)}
										</div>
									{/if}
									{#if item.activity}
										<div
											class="mt-0.5 line-clamp-2 break-words text-xs text-gray-600 dark:text-gray-300"
											data-halo-task-inbox-activity
										>
											在做：{item.activity}
										</div>
									{/if}
								</div>

								{#if collects && item.run_id && item.status === 'done'}
									{@const stamp = stampOfTask($voyages, $stamps, item.run_id)}
									{#if stamp}<span class="shrink-0 rotate-3 px-1" data-halo-task-inbox-stamp={stamp.id}><StampView {stamp} width="34px" words={false} /></span>{/if}
								{/if}
								<span class="mt-0.5 shrink-0 text-xs text-gray-500 dark:text-gray-500">
									{#if importingId === item.id}
										<Spinner className="size-3.5" />
									{:else if item.session_id && !item.imported && item.kind === 'session'}
										导入并打开 →
									{:else if item.href || item.session_id}
										打开 →
									{:else}
										去会话查看 →
									{/if}
								</span>
							</button>

							{#if hiddenOnly}
								<button type="button" class="-mt-0.5 shrink-0 rounded-md px-2 py-1 text-xs text-sky-600 dark:text-sky-400" disabled={saving || stale} on:click={()=>updateInbox(item)}>恢复</button>
							{:else if item.restart_href}
								<button
									type="button"
									class="-mt-0.5 shrink-0 rounded-md px-2 py-1 text-xs font-medium text-amber-700 transition hover:bg-gray-100 dark:text-amber-300 dark:hover:bg-gray-800"
									title="把原来的目标带到协作台，改好再发"
									data-halo-task-inbox-restart={item.id}
									on:click={() => startAgain(item.restart_href ?? '')}>重新发起</button
								>
							{:else if item.bucket !== 'ended'}
								<!-- level with the title and 「打开 →」, whatever the row holds below -->
								<div class="-mt-0.5 flex shrink-0 flex-col items-end gap-1">
									{#if canStop(item)}
										<button type="button" data-halo-task-inbox-stop={item.id}
											aria-label={`停止 ${item.title}`}
											class="rounded-md px-2 py-1 text-2xs font-medium transition disabled:opacity-50 {armedAction ===
											actionKey(item, 'stop')
												? 'bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400'
												: 'text-gray-400 hover:bg-gray-100 hover:text-red-600 dark:hover:bg-gray-800 dark:hover:text-red-400'}"
											disabled={!!removingId || stale} on:click={() => actOnItem(item, 'stop')}>
											{pendingAction === 'stop' && removingId === item.id ? '停止中…' : armedAction === actionKey(item, 'stop') ? '确认停止' : uncertainIds.has(actionKey(item, 'stop')) ? '重试停止' : '停止'}
										</button>
									{:else if item.bucket === 'running' && !item.stop_ref && ['chat', 'hermes', 'answer', 'discuss', 'video'].includes(item.kind)}
										<span class="px-2 py-1 text-2xs text-gray-500">打开任务后再停止</span>
									{/if}
									<button type="button" data-halo-task-inbox-hide={item.id}
										aria-label={`仅隐藏 ${item.title}`}
										class="rounded-md px-2 py-1 text-2xs font-medium transition disabled:opacity-50 {armedAction ===
										actionKey(item, 'hide')
											? 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-200'
											: 'text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-gray-800 dark:hover:text-gray-200'}"
										disabled={!!removingId || stale} on:click={() => actOnItem(item, 'hide')}>
										{pendingAction === 'hide' && removingId === item.id ? '隐藏中…' : armedAction === actionKey(item, 'hide') ? '确认仅隐藏' : '仅隐藏'}
									</button>
								</div>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
			{#if showHistory && inbox?.has_more_ended}
				<div class="flex justify-center py-3">
					<button
						type="button"
						class="rounded-full px-3 py-1.5 text-xs text-gray-500 transition hover:bg-gray-500/10 hover:text-gray-800 disabled:opacity-60 dark:text-gray-400 dark:hover:text-gray-200"
						disabled={loading || stale}
						on:click={() => load(false, endedPage + 1)}
						data-inbox-more>{loading ? '正在加载…' : pageError ? '加载失败，重试' : '加载更早记录'}</button
					>
				</div>
			{:else if showHistory && inbox?.ended_window_full}
				<p class="py-3 text-center text-2xs text-gray-500 dark:text-gray-500">已达本次查询上限，更早记录可到对应工作台或会话查看。</p>
			{/if}
		</div>
	</div>
</Modal>
