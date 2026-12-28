<script lang="ts">
	import { createEventDispatcher, onDestroy, tick } from 'svelte';
	import { toast } from 'svelte-sonner';

	import { retryTeamTask, sendTeamMessage } from '$lib/apis/teams';
	import RunQuestionCard from '$lib/components/chat/MessageInput/RunQuestionCard.svelte';
	import { parseMemberQuestions } from '$lib/utils/run-questions';
	import StatusChip from './StatusChip.svelte';
	import { formatClock, formatDuration, type TaskState } from './model';
	import {
		LEAD_LANE_ID,
		lanePalette,
		sectionStageIds,
		type LanePalette,
		type NarrativeItem,
		type NarrativeKind,
		type StageSegment,
		type ToolIcon
	} from './narrative';

	/**
	 * 航行日志: the team's record in time order, beside the mission track. A lifecycle ping (等待派发,
	 * 开始第 N 次执行, 已启动, 完成) is one quiet tick line; what has content — said, handed over, a
	 * batch of tool steps, a question, a failure, a retry, a milestone, a release step — is a card
	 * with its member's colour along its edge. Questions are answered and failures retried right in
	 * the log; a record picked here lights its task on the track, a task picked there filters this
	 * (`taskFilter`). The time of every row sits in one mono column on the left.
	 */
	export let teamId: string;
	export let items: NarrativeItem[] = [];
	export let members: { name: string; role?: string }[] = [];
	export let states: Map<string, TaskState> = new Map();
	export let lanePalettes: Map<string, LanePalette> | null = null;
	export let memberFilter: string | null = null;
	export let stageFilter: string | null = null;
	export let focusId: string | null = null;
	/** Source of the current focus ('track' + focusPin scrolls the record into view here). */
	export let focusSource: 'feed' | 'track' | null = null;
	export let focusPin = false;
	export let replay = false;
	export let teamStopped = false;
	export let autoFollow = true;
	export let stages: StageSegment[] = [];
	/** only this task's records (a pod picked on the track), and how to name it in the filter chip */
	export let taskFilter: string | null = null;
	export let taskLabel = '';
	/** the lead's name, for the filter chip when its coordination is picked */
	export let leadName = '负责人';

	const dispatch = createEventDispatcher<{
		focus: { id: string | null; source: 'feed'; pin?: boolean };
		selectTask: string;
		clearFilters: void;
		changed: void;
		scroll: void;
	}>();

	type Category = 'all' | 'key' | 'message' | 'tool';
	let order: 'asc' | 'desc' = 'asc';
	let category: Category = 'all';
	let expandedTools = new Set<string>();
	let expandedBodies = new Set<string>();
	/** Stage sections folded into a one-line summary (user-driven; nothing is folded by default). */
	let collapsedStages = new Set<string>();
	let listEl: HTMLOListElement | null = null;
	let manualScrollUntil = 0;
	let rafHover: number | null = null;

	// Inline quick-reply state keyed by item.id, busy state keyed by taskId
	let replyDrafts: Record<string, string> = {};
	let busyTasks = new Set<string>();

	const toggleTool = (id: string) => {
		if (expandedTools.has(id)) expandedTools.delete(id);
		else expandedTools.add(id);
		expandedTools = expandedTools;
	};
	const toggleBody = (id: string) => {
		if (expandedBodies.has(id)) expandedBodies.delete(id);
		else expandedBodies.add(id);
		expandedBodies = expandedBodies;
	};

	const setAllToolsExpanded = (open: boolean) => {
		if (!open) {
			expandedTools = new Set();
			return;
		}
		expandedTools = new Set(visible.filter((it) => it.kind === 'tool_group').map((it) => it.id));
	};

	const toggleStage = (id: string) => {
		if (collapsedStages.has(id)) collapsedStages.delete(id);
		else collapsedStages.add(id);
		collapsedStages = collapsedStages;
	};
	// Fold every section but the one the newest record is in; or unfold all.
	const setStagesCollapsed = (fold: boolean) => {
		const current = headId ? sectionById.get(headId) : null;
		collapsedStages = fold
			? new Set(visible.map((it) => sectionById.get(it.id) ?? it.stageId).filter((id) => id !== current))
			: new Set();
	};

	$: laneIndexMap = new Map<string, number>([
		[LEAD_LANE_ID, 0],
		...members.map((m, i): [string, number] => [m.name, i + 1])
	]);
	$: stageById = new Map(stages.map((stage) => [stage.id, stage]));
	$: sectionIds = sectionStageIds(items);
	$: sectionById = new Map(items.map((item, i) => [item.id, sectionIds[i]]));
	$: headId = items.at(-1)?.id;
	$: filtering = !!(memberFilter || stageFilter || taskFilter || category !== 'all');
	const clearAll = () => {
		category = 'all';
		dispatch('clearFilters');
	};
	// the time column: hours and minutes (the seconds on hover)
	const hm = (ts: number) => formatClock(ts).slice(0, 5);
	// a lifecycle ping is a tick line, not a card
	const isTick = (item: NarrativeItem) => item.kind === 'status' || item.kind === 'runner';
	const tickText = (item: NarrativeItem) =>
		item.kind === 'status' && item.badge && !item.title.includes(item.badge) && item.badge !== '开始'
			? `${item.badge} · ${item.title}`
			: item.title;
	const who = (item: NarrativeItem) =>
		item.lane === LEAD_LANE_ID ? (item.who === 'user' ? (item.author ?? '你') : '负责人') : (item.member ?? '');
	const sectionCode = (stage: StageSegment) => (stage.id === 'deploy' ? 'SHIP' : `W${stage.index + 1}`);
	const sectionLabel = (stage: StageSegment) =>
		stage.id === 'deploy' ? '审查与发布' : stage.shortLabel.replace(/^第\s*\d+\s*步\s*·\s*/, '');

	// Track the latest actionable item per task so historical fail/question items don't show stale controls.
	$: latestApprovalByTask = (() => {
		const m = new Map<string, string>();
		for (const it of items) if (it.actionable === 'reply' && it.taskId) m.set(it.taskId, it.id);
		return m;
	})();
	$: latestFailByTask = (() => {
		const m = new Map<string, string>();
		for (const it of items) if (it.actionable === 'retry' && it.taskId) m.set(it.taskId, it.id);
		return m;
	})();

	const canInlineReply = (
		item: NarrativeItem,
		liveStates: Map<string, TaskState>,
		latest: Map<string, string>,
		isReplay: boolean,
		stopped: boolean
	): boolean => {
		if (item.actionable !== 'reply' || !item.taskId || isReplay || stopped) return false;
		if (latest.get(item.taskId) !== item.id) return false;
		if (liveStates.size === 0) return true;
		const st = liveStates.get(item.taskId);
		return st?.sub_status === 'waiting_user' || st?.status === 'triage';
	};
	const canInlineRetry = (
		item: NarrativeItem,
		liveStates: Map<string, TaskState>,
		latest: Map<string, string>,
		isReplay: boolean,
		stopped: boolean
	): boolean => {
		if (item.actionable !== 'retry' || !item.taskId || isReplay || stopped) return false;
		if (latest.get(item.taskId) !== item.id) return false;
		if (liveStates.size === 0) return true;
		const st = liveStates.get(item.taskId);
		return ['failed', 'blocked'].includes(st?.sub_status ?? '');
	};

	const KEY_KINDS = new Set<NarrativeKind>([
		'message',
		'handoff',
		'approval',
		'fail',
		'retry',
		'milestone',
		'deploy'
	]);

	$: filtered = items.filter((it) => {
		if (category === 'key' && !KEY_KINDS.has(it.kind)) return false;
		if (category === 'message' && !['message', 'handoff', 'approval'].includes(it.kind))
			return false;
		if (category === 'tool' && it.kind !== 'tool_group') return false;
		if (memberFilter) {
			const hitLane = it.lane === memberFilter || it.member === memberFilter;
			const hitTarget =
				it.targetLane === memberFilter ||
				it.handoffTo.some((t) => t.member === memberFilter);
			if (!hitLane && !hitTarget) return false;
		}
		if (stageFilter && it.stageId !== stageFilter) return false;
		if (
			taskFilter &&
			it.taskId !== taskFilter &&
			!it.handoffTo.some((t) => t.task_id === taskFilter)
		)
			return false;
		return true;
	});

	$: visible = order === 'asc' ? filtered : filtered.slice().reverse();
	$: hasExpandedTools = visible.some((it) => it.kind === 'tool_group' && expandedTools.has(it.id));
	$: sectionSummary = (() => {
		const out = new Map<string, { total: number; handoff: number; fail: number; steps: number }>();
		for (const it of visible) {
			const id = sectionById.get(it.id) ?? it.stageId;
			const entry = out.get(id) ?? { total: 0, handoff: 0, fail: 0, steps: 0 };
			entry.total++;
			if (it.kind === 'handoff') entry.handoff++;
			if (it.kind === 'fail') entry.fail++;
			if (it.kind === 'tool_group') entry.steps += it.stepCount;
			out.set(id, entry);
		}
		return out;
	})();

	// Auto-scroll to bottom when new items arrive in chronological live mode.
	let prevCount = 0;
	$: if (visible.length !== prevCount) {
		const grew = visible.length > prevCount;
		prevCount = visible.length;
		if (grew && order === 'asc' && autoFollow && Date.now() > manualScrollUntil) {
			tick().then(() => {
				if (listEl) listEl.scrollTop = listEl.scrollHeight;
			});
		}
	}

	// Scroll a record into view within listEl only when the track asks (never the outer page).
	// A function, so this runs on focus changes only: folding a stage later must not re-open it.
	const revealPinned = (id: string) => {
		const folded = sectionById.get(id);
		if (folded && collapsedStages.has(folded)) {
			collapsedStages.delete(folded);
			collapsedStages = collapsedStages;
		}
		tick().then(() => {
			if (!listEl) return;
			const escaped =
				typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
					? CSS.escape(id)
					: id.replace(/["\\]/g, '\\$&');
			const el = listEl.querySelector(`[data-narrative-id="${escaped}"]`) as HTMLElement | null;
			if (!el) return;
			const box = listEl.getBoundingClientRect();
			const rect = el.getBoundingClientRect();
			const delta = rect.top - box.top - box.height * 0.35;
			const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
			listEl.scrollTo?.({
				top: Math.max(0, listEl.scrollTop + delta),
				behavior: reduced ? 'auto' : 'smooth'
			});
		});
	};
	$: if (focusId && focusSource === 'track' && focusPin && listEl) revealPinned(focusId);

	const onWheelOrTouch = () => {
		manualScrollUntil = Date.now() + 2000;
	};
	const onListScroll = () => {
		dispatch('scroll');
	};
	$: visible, expandedTools, expandedBodies, tick().then(onListScroll);

	const hoverItem = (id: string | null) => {
		if (typeof window === 'undefined') {
			dispatch('focus', { id, source: 'feed', pin: false });
			return;
		}
		if (rafHover !== null) cancelAnimationFrame(rafHover);
		rafHover = requestAnimationFrame(() => {
			rafHover = null;
			dispatch('focus', { id, source: 'feed', pin: false });
		});
	};

	onDestroy(() => {
		if (rafHover !== null && typeof cancelAnimationFrame === 'function')
			cancelAnimationFrame(rafHover);
	});

	/** The question as the member wrote it (the record shows it without its formatting). */
	const askedText = (item: NarrativeItem) =>
		item.sourceEvent?.text ?? item.body ?? '';

	const sendInlineReply = async (item: NarrativeItem, words?: string) => {
		if (!item.taskId || replay || teamStopped) return;
		const text = (words ?? replyDrafts[item.id] ?? '').trim();
		if (!text || busyTasks.has(item.taskId)) return;
		busyTasks.add(item.taskId);
		busyTasks = busyTasks;
		try {
			await sendTeamMessage(localStorage.token, teamId, item.taskId, text);
			replyDrafts[item.id] = '';
			replyDrafts = replyDrafts;
			toast.success('已发送回复，成员将继续执行');
			dispatch('changed');
		} catch (error) {
			toast.error(`${(error as any)?.message ?? error}`);
		} finally {
			busyTasks.delete(item.taskId);
			busyTasks = busyTasks;
		}
	};

	const retryInline = async (item: NarrativeItem) => {
		if (!item.taskId || replay || teamStopped || busyTasks.has(item.taskId)) return;
		busyTasks.add(item.taskId);
		busyTasks = busyTasks;
		try {
			await retryTeamTask(localStorage.token, teamId, item.taskId);
			toast.success(`已重新派发 #${item.taskKey ?? ''}`);
			dispatch('changed');
		} catch (error) {
			toast.error(`${(error as any)?.message ?? error}`);
		} finally {
			busyTasks.delete(item.taskId);
			busyTasks = busyTasks;
		}
	};

	const CATS: { value: Category; label: string; icon: string }[] = [
		{ value: 'all', label: '全部', icon: 'M3 4h10M3 8h10M3 12h10' },
		{ value: 'key', label: '关键节点', icon: 'm8 2 6 6-6 6-6-6Z' },
		{ value: 'message', label: '对话/交接', icon: 'M3 3.5h10v7H7l-3 2v-2H3Z' },
		{ value: 'tool', label: '步骤组', icon: 'm3 5 3 3-3 3m5 0h5' }
	];
	const TOOL_ICONS: Record<ToolIcon, string> = {
		search: 'M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 3 3.5 3.5',
		edit: 'm3 10 7.8-7.8 3 3L6 13H3Zm6.2-6.2 3 3',
		terminal: 'm3 5 3 3-3 3m5 0h5',
		image: 'M2.5 3.5h11v9h-11Zm0 7 3-3 2.5 2.5 2-2 3.5 3.5M10 6h.1',
		subagent: 'M6 2.5h4v4H6ZM3 10h3v3H3Zm7 0h3v3h-3ZM8 6.5V8m-3.5 2V8h7v2',
		generic: 'm8 2.5 5 2.75v5.5L8 13.5l-5-2.75v-5.5Zm-5 2.75L8 8l5-2.75M8 8v5.5'
	};
</script>
<div class="lg flex h-full min-h-0 flex-col" data-narrative-feed>
	<div class="dk-panel-head lg-head">
		<span class="dk-code">LOG · {String(items.length).padStart(2, '0')}</span>
		<span class="dk-panel-title shrink-0">航行日志</span>
		{#if filtering}
			<button
				type="button"
				class="lg-filter"
				on:click={clearAll}
				title="清除筛选，显示全部记录"
				data-clear-filters
				><span class="lg-filter-text"
					>{taskFilter
						? `只看 ${taskLabel || '这个任务'}`
						: memberFilter === LEAD_LANE_ID
							? `只看${leadName === '负责人' ? '负责人' : ` ${leadName}`}`
							: memberFilter
								? `只看 ${memberFilter}`
								: stageFilter
									? `只看 ${stageById.get(stageFilter)?.shortLabel ?? stageFilter}`
									: CATS.find((c) => c.value === category)?.label ?? '已筛选'}</span
				><svg class="size-3 shrink-0" viewBox="0 0 12 12" fill="none" aria-hidden="true"
					><path d="m3.5 3.5 5 5m0-5-5 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" /></svg
				><span class="sr-only">清除筛选</span></button
			>
		{/if}
		{#if visible.length !== items.length}<span class="lg-count ml-auto" title="显示条数 / 总条数">{visible.length}/{items.length}</span>{/if}
	</div>
	<div class="lg-bar tm-scroll tm-fade-x" role="toolbar" aria-label="日志筛选与显示">
		<div class="tm-segment lg-seg" role="radiogroup" aria-label="筛选日志">
			{#each CATS as opt}
				<button
					type="button"
					role="radio"
					aria-checked={category === opt.value}
					on:click={() => (category = opt.value)}
					data-log-category={opt.value}
				>
					<svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
						<path d={opt.icon} stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" />
					</svg>
					{opt.label}
				</button>
			{/each}
		</div>
		<span class="lg-sep" aria-hidden="true" />
		{#if stages.length > 1}
			<button
				type="button"
				class="lg-tool"
				on:click={() => setStagesCollapsed(collapsedStages.size === 0)}
				title="把之前的波次折叠成一行摘要，只展开最新的"
				data-stages-toggle
			>
				{collapsedStages.size ? '展开波次' : '折叠波次'}
			</button>
		{/if}
		<button
			type="button"
			class="lg-tool"
			on:click={() => setAllToolsExpanded(!hasExpandedTools)}
			title="一键展开或折叠所有工具步骤组"
		>
			{hasExpandedTools ? '折叠步骤' : '展开步骤'}
		</button>
		<button
			type="button"
			class="lg-tool"
			on:click={() => (order = order === 'asc' ? 'desc' : 'asc')}
			title="切换时间排序"
			data-order-toggle
		>
			{order === 'asc' ? '最早在上' : '最新在上'}
		</button>
	</div>

	{#if visible.length === 0}
		<div class="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center">
			<span class="size-2 rounded-full bg-gray-300 dark:bg-gray-600" aria-hidden="true" />
			<span class="text-sm text-gray-500 dark:text-gray-400">
				{items.length ? '当前筛选条件下没有记录' : '等待成员产生第一条协作记录…'}
			</span>
			{#if filtering}
				<button type="button" class="tm-btn-ghost mt-1" on:click={clearAll}>显示全部记录</button>
			{/if}
		</div>
	{:else}
		<ol
			bind:this={listEl}
			on:wheel|passive={onWheelOrTouch}
			on:touchstart|passive={onWheelOrTouch}
			on:scroll|passive={onListScroll}
			class="lg-list tm-scroll min-h-0 flex-1 overflow-y-auto"
			aria-label="航行日志"
			aria-live="polite"
		>
			{#each visible as item, i (item.id)}
				{@const section = sectionById.get(item.id) ?? item.stageId}
				{@const stage = stageById.get(section)}
				{@const pal =
					lanePalettes?.get(item.lane) ?? lanePalette(item.lane, laneIndexMap.get(item.lane) ?? 1)}
				{@const focused = focusId === item.id}
				{@const isToolOpen = expandedTools.has(item.id)}
				{@const isBodyOpen = expandedBodies.has(item.id)}
				{@const taskBusy = !!item.taskId && busyTasks.has(item.taskId)}
				{@const actionable = canInlineReply(item, states, latestApprovalByTask, replay, teamStopped)}
				{@const folded = collapsedStages.has(section)}
				{#if stage && (i === 0 || sectionById.get(visible[i - 1].id) !== section)}
					{@const summary = sectionSummary.get(section)}
					<li
						class="lg-sec"
						class:is-folded={folded}
						data-narrative-stage={stage.id}
						data-stage-status={stage.status}
					>
						<button
							type="button"
							class="lg-sec-toggle"
							aria-expanded={!folded}
							title={folded ? '展开这一段' : '折叠这一段'}
							on:click={() => toggleStage(section)}
							data-stage-toggle={stage.id}
						>
							<svg class="lg-chev size-3" class:rotate-90={!folded} viewBox="0 0 16 16" fill="none" aria-hidden="true"
								><path d="m6 4 4 4-4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg
							>
							<span class="lg-sec-code">{sectionCode(stage)}</span>
							<span class="lg-sec-label">{sectionLabel(stage)}</span>
						</button>
						<span class="lg-sec-count">{stage.done}/{stage.total}</span>
						{#if folded && summary}
							<span class="lg-sec-sum" data-stage-summary
								>{summary.total} 条{summary.handoff ? ` · 交接 ${summary.handoff}` : ''}{summary.steps
									? ` · ${summary.steps} 步`
									: ''}{#if summary.fail}<span class="lg-sec-fail"> · 失败 {summary.fail}</span>{/if}</span
							>
						{/if}
						<span class="lg-rule" aria-hidden="true" />
					</li>
				{/if}
				{#if !folded}
					{#if isTick(item)}
						<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
						<li
							class="lg-row lg-tick kind-{item.kind}"
							class:is-focused={focused}
							class:is-head={item.id === headId}
							style="--c:{pal.stroke}"
							data-narrative-id={item.id}
							data-narrative-kind={item.kind}
							data-focus={focused ? 'true' : undefined}
							title={item.body || null}
							on:mouseenter={() => hoverItem(item.id)}
							on:mouseleave={() => hoverItem(null)}
							on:click={() => dispatch('focus', { id: item.id, source: 'feed', pin: true })}
						>
							<time class="lg-time" datetime={new Date(item.ts * 1000).toISOString()} title={formatClock(item.ts)}>{hm(item.ts)}</time>
							<span class="lg-tick-body">
								<i class="lg-dot" aria-hidden="true" />
								{#if who(item)}<span class="lg-who">{who(item)}</span>{/if}
								<span class="lg-tick-text">{tickText(item)}</span>
								{#if item.taskKey && item.taskId}
									<button
										type="button"
										class="lg-key"
										title="打开 {item.taskKey} 的详情"
										on:click|stopPropagation={() => item.taskId && dispatch('selectTask', item.taskId)}>{item.taskKey}</button
									>
								{/if}
							</span>
						</li>
					{:else}
						<!-- svelte-ignore a11y-click-events-have-key-events a11y-no-noninteractive-element-interactions -->
						<li
							class="lg-row lg-card row-card kind-{item.kind}"
							class:is-focused={focused}
							class:is-actionable={actionable}
							class:is-head={item.id === headId}
							style="--c:{pal.stroke}"
							data-narrative-id={item.id}
							data-narrative-kind={item.kind}
							data-focus={focused ? 'true' : undefined}
							on:mouseenter={() => hoverItem(item.id)}
							on:mouseleave={() => hoverItem(null)}
							on:click={() => dispatch('focus', { id: item.id, source: 'feed', pin: true })}
						>
							<time class="lg-time" datetime={new Date(item.ts * 1000).toISOString()} title={formatClock(item.ts)}>{hm(item.ts)}</time>
							<div class="lg-box">
								{#if item.kind === 'tool_group'}
									<div class="lg-head-line">
										<button
											type="button"
											class="lg-tool-toggle"
											aria-expanded={isToolOpen}
											on:click|stopPropagation={() => {
												toggleTool(item.id);
												// Expanding must not toggle off a card that is already pinned.
												if (!(focused && focusPin)) dispatch('focus', { id: item.id, source: 'feed', pin: true });
											}}
											data-tool-group-toggle={item.id}
										>
											<svg class="lg-chev size-3" class:rotate-90={isToolOpen} viewBox="0 0 16 16" fill="none" aria-hidden="true"
												><path d="m6 4 4 4-4 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg
											>
											<svg class="lg-tool-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" role="img" aria-label={item.badge}>
												<path d={TOOL_ICONS[item.toolIcon ?? 'generic']} stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round" />
											</svg>
											<span class="lg-tool-title" title={item.title}>{item.title}</span>
											<span class="lg-tool-stats">{item.stepCount} 步{item.durationSec > 0 ? ` · ${formatDuration(item.durationSec)}` : ''}</span>
										</button>
										{#if item.taskKey && item.taskId}
											<button
												type="button"
												class="lg-key"
												title="打开 {item.taskKey} 的详情"
												on:click|stopPropagation={() => item.taskId && dispatch('selectTask', item.taskId)}>{item.taskKey}</button
											>
										{/if}
									</div>
									{#if isToolOpen}
										<div class="lg-tool-who">{item.member ?? '系统'}</div>
										{#if item.files.length}
											<div class="lg-files">
												{#each item.files as file}<span class="lg-file">{file}</span>{/each}
											</div>
										{/if}
										<div class="lg-term" data-tool-group-steps={item.id}>
											<ol>
												{#each item.steps as step, index (step.id)}
													<li>
														<span class="lg-term-n">{String(index + 1).padStart(2, '0')}</span>
														<span class="lg-term-tool"
															>{step.type === 'subagent'
																? step.data?.phase === 'start'
																	? 'subagent:start'
																	: 'subagent:end'
																: (step.data?.name ?? 'tool')}</span
														>
														<time class="lg-term-time">{formatClock(step.ts)}</time>
														{#if step.text}<code class="lg-term-cmd">{step.text}</code>{/if}
													</li>
												{/each}
											</ol>
										</div>
									{/if}
								{:else}
									<div class="lg-head-line">
										<span class="lg-tag tag-{item.kind}">{item.badge}</span>
										{#if item.kind === 'handoff'}
											<span class="lg-route">
												<b>{item.member ?? item.author ?? '负责人'}</b><span class="lg-arrow" aria-label="交接至">→</span>{#each item.handoffTo as to, n}{n
														? '、'
														: ''}<b>{to.member}</b>{#if to.key}<span class="lg-route-key">{to.key}</span>{/if}{:else}<b>下一阶段</b>{/each}
											</span>
										{:else}
											<span class="lg-title">{item.title}</span>
										{/if}
										{#if item.runnerMeta && item.kind !== 'runner'}
											<span class="lg-meta" class:lg-sha={item.stageId === 'deploy'}>{item.runnerMeta}</span>
										{/if}
										{#if item.taskKey && item.taskId}
											<button
												type="button"
												class="lg-key"
												title="打开 {item.taskKey} 的详情"
												on:click|stopPropagation={() => item.taskId && dispatch('selectTask', item.taskId)}>{item.taskKey}</button
											>
										{/if}
									</div>

									{#if item.body && !(item.kind === 'deploy' && item.body === item.runnerMeta)}
										{@const brief = item.kind === 'milestone' || item.kind === 'deploy'}
										{@const longBody = brief
											? item.body.length > 120 || item.body.split('\n').length > 2
											: item.body.length > 220 || item.body.split('\n').length > 4}
										<div class="lg-body {brief ? 'is-brief' : ''} {longBody && !isBodyOpen ? (brief ? 'line-clamp-2' : 'line-clamp-4') : ''}">
											{item.body}
										</div>
										{#if longBody}
											<button type="button" class="lg-more" on:click|stopPropagation={() => toggleBody(item.id)}>
												{isBodyOpen ? '收起' : '展开全文'}
											</button>
										{/if}
									{/if}

									{#if item.files.length}
										<div class="lg-files">
											{#each item.files as file}<span class="lg-file">{file}</span>{/each}
										</div>
									{/if}

									{#if item.delivery}
										<div class="mt-1.5">
											<StatusChip
												status={item.delivery.state === 'delivered'
													? 'done'
													: item.delivery.state === 'queued'
														? 'queued'
														: 'failed'}
												label={item.delivery.label}
											/>
										</div>
									{/if}

									<!-- Answer right here, while the task still waits for it -->
									{@const asked = actionable ? parseMemberQuestions(askedText(item)) : []}
									{#if actionable && asked.length}
										<div class="mt-2" role="presentation" on:click|stopPropagation data-inline-questions={item.id}>
											<RunQuestionCard
												embedded
												questions={asked}
												runner={item.member ?? '成员'}
												runId="team:{teamId}:{item.taskId}:{item.id}"
												sending={taskBusy}
												onSend={(text) => void sendInlineReply(item, text)}
											/>
										</div>
									{:else if actionable}
										<form
											class="lg-reply"
											on:click|stopPropagation
											on:submit|preventDefault={() => sendInlineReply(item)}
											data-inline-reply={item.id}
										>
											<input
												type="text"
												class="lg-reply-field"
												placeholder="直接在这里回复，成员会继续…"
												aria-label="回复 {item.member ?? '成员'} 的提问"
												bind:value={replyDrafts[item.id]}
												disabled={taskBusy}
											/>
											<button
												type="submit"
												class="tm-btn-primary !px-3 !py-1 !text-xs"
												disabled={taskBusy || !(replyDrafts[item.id] ?? '').trim()}
											>
												{taskBusy ? '发送中…' : '回复'}
											</button>
										</form>
									{/if}

									<!-- Retry right here, while the task is still failed / blocked -->
									{#if canInlineRetry(item, states, latestFailByTask, replay, teamStopped)}
										<div class="lg-actions" on:click|stopPropagation data-inline-retry={item.id}>
											<button
												type="button"
												class="tm-btn-ghost !py-1 !text-2xs"
												disabled={taskBusy}
												on:click={() => retryInline(item)}
											>
												{taskBusy ? '重派中…' : '重试任务'}
											</button>
											<button
												type="button"
												class="tm-btn-ghost !py-1 !text-2xs"
												on:click={() => item.taskId && dispatch('selectTask', item.taskId)}
											>
												查看日志 / 换执行器
											</button>
										</div>
									{/if}
								{/if}
							</div>
						</li>
					{/if}
				{/if}
			{/each}
		</ol>
	{/if}
	<slot name="foot" />
</div>

<style>
	.lg-head {
		gap: 0.5rem;
	}
	.lg-filter {
		display: inline-flex;
		min-width: 0;
		max-width: 55%;
		align-items: center;
		gap: 0.25rem;
		border-radius: 9999px;
		padding: 0.12rem 0.4rem 0.12rem 0.55rem;
		font-size: 11px;
		font-weight: 600;
		color: hsl(var(--sc-hue));
		background: hsl(var(--sc-hue) / 0.1);
		box-shadow: inset 0 0 0 1px hsl(var(--sc-hue) / 0.3);
	}
	.lg-filter:hover {
		background: hsl(var(--sc-hue) / 0.16);
	}
	.lg-filter:focus-visible,
	.lg-tool:focus-visible,
	.lg-key:focus-visible,
	.lg-sec-toggle:focus-visible,
	.lg-tool-toggle:focus-visible {
		outline: 2px solid hsl(var(--sc-hue) / 0.65);
		outline-offset: 1px;
	}
	.lg-filter-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.lg-count {
		flex: none;
		font: 600 10.5px/1 var(--font-mono);
		font-variant-numeric: tabular-nums;
		color: hsl(var(--tm-muted));
	}
	/* the filters and view switches: one line, scrolled sideways when it does not fit */
	.lg-bar {
		display: flex;
		flex: none;
		align-items: center;
		gap: 0.35rem;
		overflow-x: auto;
		white-space: nowrap;
		padding: 0.4rem 0.7rem;
		border-bottom: 1px solid hsl(var(--tm-line));
	}
	.lg-seg {
		flex: none;
		padding: 2px;
	}
	.lg-seg > button {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.2rem 0.5rem;
		font-size: 11px;
	}
	.lg-sep {
		flex: none;
		width: 1px;
		height: 14px;
		background: hsl(var(--tm-line-strong));
	}
	.lg-tool {
		flex: none;
		border-radius: 7px;
		padding: 0.25rem 0.45rem;
		font-size: 11px;
		color: hsl(var(--tm-muted));
		transition:
			color 0.15s ease,
			background 0.15s ease;
	}
	.lg-tool:hover {
		color: hsl(var(--tm-ink));
		background: hsl(var(--tm-line));
	}
	.lg-list {
		margin: 0;
		padding: 0.4rem 0.8rem 0.8rem 0.55rem;
		list-style: none;
	}
	.lg-list > li {
		margin: 0;
	}
	.lg-list > li::marker {
		content: none;
	}

	/* every row: the time in one mono column, then the record */
	.lg-row {
		display: grid;
		grid-template-columns: 2.55rem minmax(0, 1fr);
		column-gap: 0.45rem;
		align-items: start;
	}
	.lg-time {
		font: 500 10.5px/26px var(--font-mono);
		font-variant-numeric: tabular-nums;
		color: hsl(var(--tm-muted));
		text-align: right;
		white-space: nowrap;
	}
	.lg-card .lg-time {
		line-height: 1;
		padding-top: 0.62rem;
	}

	/* a lifecycle ping: one tick line */
	.lg-tick {
		min-height: 26px;
		border-radius: 7px;
		cursor: default;
	}
	.lg-tick-body {
		display: flex;
		min-width: 0;
		min-height: 26px;
		align-items: center;
		gap: 0.4rem;
		padding-right: 0.15rem;
		font-size: 12px;
		color: hsl(var(--tm-muted));
	}
	.lg-dot {
		flex: none;
		width: 6px;
		height: 6px;
		margin: 0 0.1rem 0 0.2rem;
		border-radius: 9999px;
		background: var(--c);
	}
	.lg-tick.is-head .lg-dot {
		box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 24%, transparent);
	}
	.lg-who {
		flex: none;
		max-width: 40%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 600;
		color: hsl(var(--tm-ink) / 0.82);
	}
	.lg-tick-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.lg-tick:hover,
	.lg-tick.is-focused {
		background: hsl(var(--tm-line) / 0.8);
	}
	.lg-tick + .lg-card,
	.lg-card + .lg-tick,
	.lg-card + .lg-card {
		margin-top: 0.4rem;
	}
	.lg-card + .lg-tick {
		margin-top: 0.3rem;
	}

	/* a record with content: a card, its member's colour along its edge */
	.lg-card {
		cursor: default;
	}
	.lg-box {
		position: relative;
		min-width: 0;
		border-radius: 10px;
		border: 1px solid hsl(var(--tm-line-strong));
		background: hsl(var(--tm-surface));
		padding: 0.45rem 0.65rem 0.5rem 0.8rem;
		transition:
			border-color 0.15s ease,
			box-shadow 0.15s ease;
	}
	:global(.dark) .lg-box {
		background: hsl(226 30% 11%);
	}
	.lg-box::before {
		content: '';
		position: absolute;
		left: -1px;
		top: 0.5rem;
		bottom: 0.5rem;
		width: 2px;
		border-radius: 2px;
		background: var(--c);
	}
	.lg-card.is-focused .lg-box {
		border-color: hsl(var(--sc-hue) / 0.6);
		box-shadow: 0 0 0 1px hsl(var(--sc-hue) / 0.35);
	}
	.kind-approval .lg-box {
		border-color: hsl(var(--tm-violet) / 0.4);
		background: linear-gradient(90deg, hsl(var(--tm-violet) / 0.07), transparent 70%), hsl(var(--tm-surface));
	}
	.kind-approval.is-actionable .lg-box {
		border-color: hsl(var(--tm-violet) / 0.7);
		box-shadow: 0 0 0 1px hsl(var(--tm-violet) / 0.18);
	}
	.kind-approval .lg-box::before {
		background: hsl(var(--tm-violet));
	}
	.kind-fail .lg-box {
		border-color: hsl(var(--tm-bad) / 0.38);
		background: linear-gradient(90deg, hsl(var(--tm-bad) / 0.06), transparent 70%), hsl(var(--tm-surface));
	}
	.kind-fail .lg-box::before {
		background: hsl(var(--tm-bad));
	}
	.kind-retry .lg-box::before {
		background: hsl(var(--tm-warn));
	}
	.kind-tool_group .lg-box {
		padding-top: 0.3rem;
		padding-bottom: 0.3rem;
		background: hsl(var(--sc-well, var(--tm-surface-2)) / 0.6);
	}
	:global(.dark) .kind-tool_group .lg-box {
		background: hsl(228 32% 9%);
	}
	.kind-milestone .lg-box,
	.kind-deploy .lg-box {
		padding-top: 0.35rem;
		padding-bottom: 0.35rem;
	}
	.kind-milestone .lg-box::before {
		background: hsl(var(--sc-hue));
	}
	.kind-deploy .lg-box::before {
		background: hsl(var(--tm-ok));
	}
	.lg-head-line {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.4rem;
		min-height: 1.3rem;
		font-size: 12px;
	}
	.lg-tag {
		flex: none;
		border-radius: 4px;
		padding: 0.12rem 0.35rem;
		font-size: 10.5px;
		font-weight: 600;
		line-height: 1.2;
		white-space: nowrap;
		color: hsl(var(--tm-ink) / 0.78);
		background: hsl(var(--tm-line-strong) / 0.7);
	}
	.tag-handoff,
	.tag-deploy {
		color: hsl(158 72% 26%);
		background: hsl(var(--tm-ok) / 0.13);
	}
	.tag-approval {
		color: hsl(262 60% 46%);
		background: hsl(var(--tm-violet) / 0.13);
	}
	.tag-fail {
		color: hsl(0 70% 42%);
		background: hsl(var(--tm-bad) / 0.12);
	}
	.tag-retry {
		color: hsl(32 88% 32%);
		background: hsl(var(--tm-warn) / 0.15);
	}
	.tag-milestone {
		color: hsl(212 90% 38%);
		background: hsl(var(--sc-hue) / 0.12);
	}
	:global(.dark) .tag-handoff,
	:global(.dark) .tag-deploy {
		color: hsl(var(--tm-ok));
	}
	:global(.dark) .tag-approval {
		color: hsl(var(--tm-violet));
	}
	:global(.dark) .tag-fail {
		color: hsl(var(--tm-bad));
	}
	:global(.dark) .tag-retry {
		color: hsl(var(--tm-warn));
	}
	:global(.dark) .tag-milestone {
		color: hsl(var(--sc-hue));
	}
	.lg-title {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-weight: 600;
		color: hsl(var(--tm-ink));
	}
	.lg-route {
		display: inline;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		color: hsl(var(--tm-ink) / 0.86);
	}
	.lg-route b {
		font-weight: 600;
	}
	.lg-arrow {
		margin: 0 0.3rem;
		color: hsl(var(--tm-ok));
	}
	.lg-route-key {
		margin-left: 0.25rem;
		font: 600 10.5px/1 var(--font-mono);
		color: hsl(var(--tm-muted));
	}
	.lg-meta {
		flex: none;
		max-width: 30%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font: 10.5px/1.3 var(--font-mono);
		color: hsl(var(--tm-muted));
	}
	.lg-key {
		flex: none;
		margin-left: auto;
		border-radius: 4px;
		padding: 0.12rem 0.3rem;
		font: 600 10.5px/1 var(--font-mono);
		color: hsl(var(--tm-muted));
		background: hsl(var(--tm-line));
		transition:
			color 0.15s ease,
			background 0.15s ease;
	}
	.lg-head-line > .lg-meta + .lg-key,
	.lg-head-line > .lg-title + .lg-key,
	.lg-head-line > .lg-route + .lg-key {
		margin-left: auto;
	}
	.lg-head-line > .lg-meta {
		margin-left: auto;
	}
	.lg-head-line > .lg-meta + .lg-key {
		margin-left: 0;
	}
	.lg-key:hover {
		color: hsl(var(--sc-hue));
		background: hsl(var(--sc-hue) / 0.12);
	}
	.lg-body {
		margin-top: 0.3rem;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 12.5px;
		line-height: 1.6;
		color: hsl(var(--tm-ink) / 0.84);
	}
	.lg-body.is-brief {
		margin-top: 0.15rem;
		font-size: 11.5px;
		color: hsl(var(--tm-muted));
	}
	.lg-more {
		margin-top: 0.2rem;
		font-size: 11px;
		font-weight: 600;
		color: hsl(var(--sc-hue));
	}
	.lg-more:hover {
		text-decoration: underline;
	}
	.lg-files {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
		margin-top: 0.35rem;
	}
	.lg-file {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		border-radius: 4px;
		padding: 0.1rem 0.35rem;
		font: 10.5px/1.4 var(--font-mono);
		color: hsl(var(--tm-muted));
		border: 1px solid hsl(var(--tm-line-strong));
	}
	/* a batch of tool steps: one line until opened */
	.lg-tool-toggle {
		display: flex;
		min-width: 0;
		flex: 1;
		align-items: center;
		gap: 0.35rem;
		min-height: 1.6rem;
		border-radius: 6px;
		text-align: left;
		color: hsl(var(--tm-ink) / 0.86);
	}
	.lg-chev {
		flex: none;
		color: hsl(var(--tm-muted));
		transition: transform 0.18s var(--tm-ease, ease);
	}
	.lg-tool-icon {
		flex: none;
		color: var(--c);
	}
	.lg-tool-title {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12px;
		font-weight: 500;
	}
	.lg-tool-stats {
		flex: none;
		margin-left: auto;
		font: 10.5px/1 var(--font-mono);
		font-variant-numeric: tabular-nums;
		color: hsl(var(--tm-muted));
	}
	.lg-tool-who {
		margin: 0.15rem 0 0 1.05rem;
		font-size: 11px;
		color: hsl(var(--tm-muted));
	}
	.lg-term {
		margin-top: 0.4rem;
		border-radius: 8px;
		padding: 0.2rem 0.55rem;
		background: hsl(var(--sc-well, var(--tm-surface-2)));
		box-shadow: inset 0 0 0 1px hsl(var(--tm-line));
	}
	.lg-term > ol {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.lg-term li {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		gap: 0.1rem 0.45rem;
		align-items: baseline;
		padding: 0.28rem 0;
		font: 10.5px/1.45 var(--font-mono);
	}
	.lg-term li + li {
		border-top: 1px solid hsl(var(--tm-line));
	}
	.lg-term-n,
	.lg-term-time {
		color: hsl(var(--tm-muted));
	}
	.lg-term-tool {
		justify-self: start;
		border-radius: 4px;
		padding: 0.02rem 0.3rem;
		overflow-wrap: anywhere;
		color: hsl(var(--sc-hue));
		background: hsl(var(--sc-hue) / 0.1);
	}
	.lg-term-cmd {
		grid-column: 2 / -1;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		color: hsl(var(--tm-ink) / 0.82);
	}
	.lg-reply {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		margin-top: 0.45rem;
	}
	.lg-reply-field {
		min-width: 0;
		flex: 1;
		border-radius: 8px;
		border: 1px solid hsl(var(--tm-violet) / 0.4);
		padding: 0.32rem 0.6rem;
		font-size: 12px;
		color: hsl(var(--tm-ink));
		background: hsl(var(--tm-surface));
	}
	.lg-reply-field:focus {
		border-color: hsl(var(--tm-violet));
		outline: 2px solid hsl(var(--tm-violet) / 0.22);
	}
	.lg-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
		margin-top: 0.45rem;
	}

	/* a wave's section: a hairline and a mono heading, foldable */
	.lg-sec {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.45rem;
		margin: 0.7rem 0 0.3rem !important;
		padding-left: 0.1rem;
	}
	.lg-list > .lg-sec:first-child {
		margin-top: 0.15rem !important;
	}
	.lg-sec-toggle {
		display: inline-flex;
		min-width: 0;
		align-items: center;
		gap: 0.4rem;
		border-radius: 6px;
		padding: 0.1rem 0.3rem 0.1rem 0.15rem;
		transition: background 0.15s ease;
	}
	.lg-sec-toggle:hover {
		background: hsl(var(--tm-line));
	}
	.lg-sec-code {
		flex: none;
		font: 700 10.5px/1 var(--font-mono);
		letter-spacing: 0.08em;
		color: hsl(var(--sc-hue));
	}
	.lg-sec[data-stage-status='done'] .lg-sec-code,
	.lg-sec[data-stage-status='pending'] .lg-sec-code {
		color: hsl(var(--tm-muted));
	}
	.lg-sec[data-stage-status='attention'] .lg-sec-code {
		color: hsl(var(--tm-violet));
	}
	.lg-sec-label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11.5px;
		font-weight: 600;
		color: hsl(var(--tm-ink) / 0.8);
	}
	.lg-sec-count,
	.lg-sec-sum {
		flex: none;
		font: 10.5px/1 var(--font-mono);
		font-variant-numeric: tabular-nums;
		color: hsl(var(--tm-muted));
	}
	.lg-sec-fail {
		color: hsl(var(--tm-bad));
	}
	.lg-rule {
		height: 1px;
		min-width: 0.75rem;
		flex: 1;
		background: hsl(var(--tm-line-strong));
	}
	@media (hover: none) and (pointer: coarse) {
		.lg-tool,
		.lg-seg > button {
			min-height: 32px;
		}
		.lg-key {
			position: relative;
		}
		.lg-key::after {
			content: '';
			position: absolute;
			inset: -9px -4px;
		}
	}
	@media (max-width: 479px) {
		.lg-row {
			grid-template-columns: 2.3rem minmax(0, 1fr);
			column-gap: 0.35rem;
		}
		.lg-list {
			padding-left: 0.35rem;
			padding-right: 0.55rem;
		}
	}
</style>
