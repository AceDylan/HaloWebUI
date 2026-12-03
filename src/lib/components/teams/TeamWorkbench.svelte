<script lang="ts">
	import AutoRouteNotice from '$lib/components/auto/AutoRouteNotice.svelte';
	import { getContext, onDestroy, onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import './teams.css';
	import './deck/deck.css';
	import { chatId as currentChatId, mobile, showSidebar, WEBUI_NAME } from '$lib/stores';
	import {
		approveTeam,
		cancelTeam,
		checkRunners,
		controlTeam,
		editTeamPlan,
		fillTeamGaps,
		getTeam,
		getTeamEvents,
		getTeamsMeta,
		replanTeam,
		type LiveSnapshot,
		type Team,
		type TeamEvent,
		type TeamStage,
		type TeamExecutor,
		type TeamsMeta
	} from '$lib/apis/teams';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import CommFeed from './CommFeed.svelte';
	import ConclusionView from './ConclusionView.svelte';
	import ChangesView from './ChangesView.svelte';
	import RunnerBadge from './RunnerBadge.svelte';
	import Inspector from './Inspector.svelte';
	import LeadDesk from './LeadDesk.svelte';
	import MemberStrip from './MemberStrip.svelte';
	import NarrativeFeed from './NarrativeFeed.svelte';
	import PlanReview from './PlanReview.svelte';
	import ReplayBar from './ReplayBar.svelte';
	import StatusChip from './StatusChip.svelte';
	import SwimlaneTree from './SwimlaneTree.svelte';
	import TeamBoard from './TeamBoard.svelte';
	import StageRail from './StageRail.svelte';
	import TeamAvatar from './TeamAvatar.svelte';
	import TeamRepeat from './TeamRepeat.svelte';
	import WorkbenchFilterBar from './WorkbenchFilterBar.svelte';
	import MissionHeader from './deck/MissionHeader.svelte';
	import {
		effortOf,
		layerPipeline,
		needsRunner,
		pausesOnFail,
		stepRunOf,
		strategyOf,
		strategySummary,
		switchReasonOf
	} from './deck/deck';
	import StrategyDetail from './deck/StrategyDetail.svelte';
	import { shortId } from '$lib/components/starcore/run-model';
	import { elapsed, now } from './clock';
	import {
		buildStages,
		groupNarrative,
		layoutSwimlanes,
		lanePalette,
		LEAD_LANE_ID,
		SWIMLANE_HEADER_HEIGHT,
		type LanePalette
	} from './narrative';
	import {
		countStates,
		etaSentence,
		foldStates,
		latestActivity,
		layoutTasks,
		leadStatus,
		liveStates,
		memberStatus,
		mergeEvents,
		openParents,
		PHASE_LABEL,
		phaseAt,
		statusLabel,
		taskRunner,
		toneOf,
		vaultArchivePending,
		vaultArchiveText,
		workflowLabel
	} from './model';

	export let teamId: string;

	const POLL_VISIBLE_MS = 2500;
	const POLL_PLANNING_MS = 2000;
	const POLL_HIDDEN_MS = 30000;
	const SNAPSHOT_EVERY = 4;

	let team: Team | null = null;
	let live: LiveSnapshot | null = null;
	/** 阶段: what happens now and about how long is left (HaloWebUI's view before the team starts,
	 *  Hermes' once it runs). */
	let stage: TeamStage | null = null;
	let liveError: string | null = null;
	let loadError: string | null = null;
	let events: TeamEvent[] = [];
	let after = 0;
	let reconcile: { key: string; history: string | null; live: string }[] = [];
	let truncated = false;
	let replayIndex: number | null = null;
	let selectedTask: string | null = null;
	let selectedMember: string | null = null;
	let mobileTab: 'tasks' | 'members' | 'feed' | 'conclusion' | 'changes' = 'tasks';
	let mobileTaskView: 'list' | 'swimlane' = 'list';
	let mobileFeedMode: 'narrative' | 'raw' = 'narrative';
	let asideTab: 'feed' | 'conclusion' | 'changes' = 'feed';
	let viewMode: 'stream' | 'board' | 'conclusion' | 'changes' = 'stream';
	let memberFilter: string | null = null;
	let stageFilter: string | null = null;
	let focusId: string | null = null;
	let focusSource: 'feed' | 'swimlane' | null = null;
	let focusPin = false;
	let autoFollow = true;
	let connectorEnabled = true;
	let swimlaneWide = false;
	let pageVisible = true;
	const LITE_MOTION_QUERY = '(prefers-reduced-motion: reduce), (hover: none) and (pointer: coarse)';
	let liteMotion = false;
	let splitEl: HTMLDivElement | null = null;
	let connector: { x1: number; y1: number; x2: number; y2: number; color: string } | null = null;
	let connectorRaf: number | null = null;
	// A team working on a git project has a 变更 tab (its branch, commits, diff, merge / push) —
	// unless it changed nothing and its branch was cleaned up.
	$: projectTeam = !!team?.plan?.project && !live?.team.project_cleaned;
	$: if (!projectTeam && asideTab === 'changes') asideTab = 'feed';
	$: if (!projectTeam && viewMode === 'changes') viewMode = 'stream';
	$: if (!projectTeam && mobileTab === 'changes') mobileTab = 'tasks';
	let asideTouched = false;
	let busy = false;
	let showStop = false;
	let disconnected = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let ticks = 0;
	let destroyed = false;
	let finishedFetches = 0;
	let refreshKey = 0;
	let registry: TeamsMeta['registry'] | null = null;
	let projects: NonNullable<TeamsMeta['projects']> = [];
	let hermesModels: NonNullable<TeamsMeta['hermes_models']> = [];
	let registryError = '';
	let checking = false;
	let metaRequested = false;
	let goalOpen = false;

	// --- derived view: live = authoritative snapshot, replay = fold of events up to the cursor ---
	$: tasks = live?.tasks ?? [];
	$: replay = replayIndex !== null;
	$: states = replay ? foldStates(tasks, events, replayIndex ?? 0) : liveStates(tasks);
	$: shownEvents = replay ? events.slice(0, (replayIndex ?? 0) + 1) : events;
	$: cursorSeq = replay ? (events[replayIndex ?? 0]?.seq ?? 0) : null;
	$: phase = replay
		? phaseAt(states, events, replayIndex ?? 0)
		: (live?.team.phase ?? team?.phase ?? 'running');
	$: counts = countStates(states);
	$: keyOf = new Map(tasks.map((t) => [t.id, t.key]));
	$: planMembers =
		live?.members ??
		(team?.plan?.members ?? []).map((m) => ({
			...m,
			status: 'idle',
			task_ids: [],
			current_task: null
		}));
	$: activity = latestActivity(
		shownEvents,
		planMembers.map((m) => m.name)
	);
	$: memberViews = planMembers.map((m) => {
		const mine = tasks.filter((t) => t.member === m.name);
		const mineStates = mine.map(
			(t) => states.get(t.id) ?? { status: 'pending', sub_status: 'pending' }
		);
		const running = mine.find((t) =>
			['running', 'review', 'quota_wait', 'waiting_user'].includes(
				states.get(t.id)?.sub_status ?? ''
			)
		);
		const waiting = mine.find((t) => states.get(t.id)?.sub_status === 'waiting_deps');
		const current =
			running ??
			mine.find((t) => !['done', 'archived'].includes(states.get(t.id)?.status ?? t.status)) ??
			mine[mine.length - 1];
		return {
			...m,
			status: memberStatus(mineStates),
			currentKey: running?.key ?? null,
			currentTitle: running?.title ?? null,
			waitingFor: waiting ? openParents(waiting, states).map((p) => `#${keyOf.get(p) ?? p}`) : [],
			// The member's chosen runner and the one on its current (or next / last) task — and, when
			// the task moved to another runner, why (its trail).
			chosenRunner: current ? taskRunner(current).chosen : m.executor,
			actualRunner: current?.executor ?? m.runner ?? m.executor,
			// who runs it on what: the run's own model (effort) once it ran, else what the /work step
			// is set to (planned, shown quieter); a Hermes member's model otherwise
			...((run) => ({
				model: run?.model || m.model,
				effort: run?.effort || effortOf(current),
				planned: !!run?.planned
			}))(stepRunOf(current, m)),
			pause: pausesOnFail(current ?? m),
			needsRunner: !!current && needsRunner(current, states.get(current.id)),
			switch_reason: current ? switchReasonOf(current) || taskRunner(current).reason : '',
			since: running?.started_at ?? null,
			activity: activity.get(m.name) ?? null
		};
	});
	$: lead = {
		name: live?.team.lead?.name ?? 'team-lead',
		role: '负责人',
		status:
			team?.status === 'running'
				? leadStatus(phase)
				: team?.status === 'planning'
					? 'running'
					: 'idle',
		note: PHASE_LABEL[phase] ?? '',
		model: leadModel,
		now:
			phase === 'completed'
				? conclusionBrief?.status === 'ready'
					? '结果已交付'
					: '整理结果中'
				: phase === 'stopped'
					? '已停止'
					: phase === 'paused'
						? '已暂停派发'
						: counts.total
							? `调度中 · ${counts.done}/${counts.total} 完成`
							: '调度中'
	};
	$: titles = new Map(tasks.map((t) => [t.id, t.key]));
	$: conclusionBrief = live?.team.conclusion;
	$: acceptance = conclusionBrief?.acceptance;
	$: archive = conclusionBrief?.vault_archive;
	$: deployBrief = live?.team.deploy ?? null;
	$: leadChange = live?.team.change ?? null;
	$: leadModel =
		live?.team.lead_model?.model ?? team?.plan?.lead_model?.model ?? team?.plan?.lead?.model ?? '';
	// moved to another runner (a step stopped for you to pick one is not a switch: the head asks for it)
	$: fallbacks = tasks.filter((t) => taskRunner(t).changed && !needsRunner(t, states.get(t.id))).length;
	// When the team finishes, the conclusion becomes the default view beside the board (once).
	$: if (!replay && phase === 'completed' && !asideTouched && asideTab !== 'conclusion')
		asideTab = 'conclusion';
	$: stopped = phase === 'stopped' || live?.team.state === 'stopped';
	// The rail while something is underway or waits for you; a finished team has its banner instead.
	$: showStage = !!stage && !replay && !['done', 'stopped'].includes(stage.key);
	$: finished = phase === 'completed' || stopped;
	$: running = team?.status === 'running';
	$: headerStatus = !team
		? null
		: team.status === 'running'
			? ({ completed: 'done', attention: 'waiting_user', paused: 'paused', stopped: 'stopped' }[
					phase
				] ?? 'running')
			: team.status === 'planning'
				? 'running'
				: team.status === 'plan_ready'
					? 'waiting_user'
					: team.status === 'cancelled'
						? 'stopped'
						: team.status.endsWith('failed')
							? 'failed'
							: 'queued';
	$: headerLabel = team
		? (PHASE_LABEL[team.status === 'running' ? phase : team.status] ?? team.status)
		: '';
	$: pageTitle = team
		? `${running && !finished && counts.total ? `(${counts.done}/${counts.total}) ` : ''}${team.title}`
		: '协作台';
	$: layers = (() => {
		const layout = layoutTasks(tasks);
		const out: (typeof tasks)[] = [];
		for (const t of tasks) {
			const d = layout.positions.get(t.id)?.depth ?? 0;
			(out[d] ??= []).push(t);
		}
		return out;
	})();
	$: stages = buildStages(tasks, states, replay ? null : deployBrief);
	$: stageIds = stages.map((s) => s.id);
	// 流程链: the team's real steps (its dependency layers), then shipping when it ships.
	$: ships = projectTeam && !!(live?.team.auto_deploy ?? team?.auto_deploy);
	$: workStrategy = strategyOf(live?.team, team?.plan, team);
	let strategyOpen = false;
	$: pipeNodes = layerPipeline(tasks, states, replay ? null : deployBrief, {
		ship: ships && !replay,
		strategy: workStrategy
	});
	$: workflow = team?.workflow ?? live?.team.workflow ?? team?.plan?.workflow ?? 'auto';
	$: workflowText = workflowLabel(
		workflow,
		team?.promoted_from ?? live?.team.promoted_from ?? team?.plan?.promoted_from ?? null,
		team?.work_preset ?? live?.team.work_preset ?? team?.plan?.work_preset ?? null
	);
	$: strategy = strategySummary(live?.team, team?.plan, team);
	// The head lights while the team works, violet while it waits for you.
	$: headerTone = !team
		? null
		: team.status === 'running' && !finished && !replay
			? phase === 'attention'
				? ('user' as const)
				: phase === 'paused'
					? null
					: ('run' as const)
			: team.status === 'planning' || team.status === 'starting'
				? ('run' as const)
				: team.status.endsWith('failed')
						? ('fail' as const)
						: null;
	// the task a member stopped on to ask you (the head's 「去回答」)
	$: askingTask = replay
		? null
		: (tasks.find((t) => states.get(t.id)?.sub_status === 'waiting_user' || states.get(t.id)?.status === 'triage') ?? null);
	// a /work step that stopped with no runner it may use: it waits for you to pick one (「去换执行来源」)
	$: runnerTask = replay || askingTask ? null : (tasks.find((t) => needsRunner(t, states.get(t.id))) ?? null);
	$: stageMoving = showStage && !!stage && !['approval', 'attention', 'paused'].includes(stage.key);
	$: spentFrom = stageMoving ? (stage?.started_at ?? team?.approved_at ?? null) : null;
	$: etaText = stageMoving ? etaSentence(stage?.eta, stage?.at, $now).replace(/^预计(还要)?/, '') : '';
	$: tookSeconds =
		team?.approved_at && finished && team.finished_at ? team.finished_at - team.approved_at : null;
	$: shortWorkspace = (live?.team.workspace ?? '').split('/').filter(Boolean).slice(-1)[0] ?? '';
	const copyWorkspace = async () => {
		try {
			await navigator.clipboard.writeText(live?.team.workspace ?? '');
			toast.success('已复制工作目录');
		} catch {
			toast.error('复制失败');
		}
	};
	$: narrativeItems = groupNarrative(shownEvents, tasks, {
		cursorSeq,
		deploy: deployBrief,
		includeDeploy: !replay
	});
	$: swimlaneLayout = layoutSwimlanes(narrativeItems, planMembers, { leadName: lead.name, stages });
	$: activeLanes = new Set([
		...(toneOf(lead.status) === 'run' ? [LEAD_LANE_ID] : []),
		...memberViews.filter((member) => toneOf(member.status) === 'run').map((member) => member.name)
	]);
	// Touch-only screens (foldable inner screens, tablets) are often ≥768px wide but must not run the
	// endless SVG paint animations: they repaint every frame and starve the embedding Hub's layers.
	$: swimlaneMotion = pageVisible && !liteMotion && !$mobile;
	$: laneMeta = new Map<string, { runner?: string | null; status?: string | null }>([
		[LEAD_LANE_ID, { runner: 'hermes', status: lead.status }],
		...memberViews.map((member): [string, { runner?: string | null; status?: string | null }] => [
			member.name,
			{ runner: member.actualRunner, status: member.status }
		])
	]);
	$: swimlaneFinished = phase === 'completed' && !replay;
	$: lanePalettes = new Map<string, LanePalette>(
		swimlaneLayout.lanes.map((l) => [l.id, l.palette])
	);

	const VIEWS: { id: 'stream' | 'board' | 'conclusion' | 'changes'; label: string; icon: string }[] = [
		{ id: 'stream', label: '泳道协作', icon: 'M4 2v12m8-12v12M4 5c0 4 8 2 8 6M2 4h4m4 8h4' },
		{ id: 'board', label: '依赖图', icon: 'M6 2h4v4H6ZM2 10h4v4H2Zm8 0h4v4h-4ZM8 6v2m-4 2V8h8v2' },
		{ id: 'conclusion', label: '结论', icon: 'M4 2h6l2 2v10H4Zm2 7 1.3 1.3L10 7.6' },
		{
			id: 'changes',
			label: '变更',
			icon: 'M4 6v4m0 0c0-4 8 0 8-4M6 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm0 8a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm8-8a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z'
		}
	];

	const escapeAttr = (value: string) =>
		typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
			? CSS.escape(value)
			: value.replace(/["\\]/g, '\\$&');

	const clamp = (val: number, min: number, max: number) => Math.max(min, Math.min(max, val));

	const scheduleConnector = () => {
		if (typeof window === 'undefined' || !pageVisible) return;
		if (connectorRaf !== null) cancelAnimationFrame(connectorRaf);
		connectorRaf = requestAnimationFrame(() => {
			connectorRaf = null;
			if (!connectorEnabled || !focusId || !splitEl || viewMode !== 'stream' || $mobile) {
				connector = null;
				return;
			}
			const esc = escapeAttr(focusId);
			const leftEl = splitEl.querySelector(`[data-narrative-id="${esc}"]`) as HTMLElement | null;
			const rightEl = splitEl.querySelector(`[data-swimlane-node="${esc}"] [data-swimlane-anchor]`);
			const leftBox = splitEl.querySelector('[data-narrative-feed] ol') as HTMLElement | null;
			const rightBox = splitEl.querySelector('[data-swimlane-scroll]') as HTMLElement | null;
			if (!leftEl || !rightEl || !leftBox || !rightBox) {
				connector = null;
				return;
			}
			const host = splitEl.getBoundingClientRect();
			const lr = leftEl.getBoundingClientRect();
			const rr = rightEl.getBoundingClientRect();
			const lb = leftBox.getBoundingClientRect();
			const rb = rightBox.getBoundingClientRect();
			const rightTopVisible = rb.top + SWIMLANE_HEADER_HEIGHT;
			const x2 = rr.left + rr.width / 2;
			const y2 = rr.top + rr.height / 2;
			if (
				!host.width ||
				lr.bottom < lb.top ||
				lr.top > lb.bottom ||
				x2 <= rb.left ||
				x2 >= rb.right ||
				y2 <= rightTopVisible ||
				y2 >= rb.bottom
			) {
				connector = null;
				return;
			}
			const item = narrativeItems.find((it) => it.id === focusId);
			const color = item
				? (lanePalettes.get(item.lane)?.stroke ?? lanePalette(item.lane, 1).stroke)
				: 'hsl(var(--tm-accent))';
			const rawY1 = lr.top + lr.height / 2;
			connector = {
				x1: lr.right - host.left,
				y1: clamp(rawY1, lb.top + 6, lb.bottom - 6) - host.top,
				x2: x2 - host.left,
				y2: y2 - host.top,
				color
			};
		});
	};

	$: focusId,
		connectorEnabled,
		viewMode,
		$mobile,
		narrativeItems,
		swimlaneWide,
		memberFilter,
		stageFilter,
		splitEl,
		scheduleConnector();
	const clearFocus = () => {
		focusId = null;
		focusSource = null;
		focusPin = false;
	};
	$: if (focusId && !narrativeItems.some((item) => item.id === focusId)) clearFocus();
	const onFocus = (
		e: CustomEvent<{ id: string | null; source: 'feed' | 'swimlane'; pin?: boolean }>
	) => {
		if (focusPin && !e.detail.pin) return;
		if (focusPin && focusId === e.detail.id && focusSource === e.detail.source) {
			clearFocus();
			return;
		}
		focusId = e.detail.id;
		focusSource = e.detail.id ? e.detail.source : null;
		focusPin = !!e.detail.pin;
		scheduleConnector();
	};

	// --- loading / polling -------------------------------------------------------------------
	const schedule = (ms?: number) => {
		if (timer) clearTimeout(timer);
		if (destroyed) return;
		const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
		const base =
			team?.status === 'planning' || team?.status === 'starting'
				? POLL_PLANNING_MS
				: POLL_VISIBLE_MS;
		const backoff = disconnected ? Math.min(30000, 2500 * 2 ** Math.min(disconnected, 4)) : 0;
		timer = setTimeout(poll, ms ?? (hidden ? POLL_HIDDEN_MS : Math.max(base, backoff)));
	};

	const fetchTeam = async () => {
		const data = await getTeam(localStorage.token, teamId);
		team = data.team;
		live = data.live ?? live;
		liveError = data.live_error;
		stage = data.stage ?? (data.live ? null : stage);
	};

	const fetchEvents = async () => {
		let got = 0;
		for (let page = 0; page < 20; page++) {
			const res = await getTeamEvents(
				localStorage.token,
				teamId,
				after,
				1000,
				typeof document !== 'undefined' && document.visibilityState === 'visible'
			);
			const before = events.length;
			events = mergeEvents(events, res.events);
			got += events.length - before;
			after = Math.max(after, res.next_after ?? after);
			reconcile = res.reconcile ?? [];
			truncated = !!res.truncated;
			if (!res.has_more) break;
		}
		return got;
	};

	const poll = async () => {
		try {
			if (!team || team.status !== 'running' || ticks % SNAPSHOT_EVERY === 0) {
				await fetchTeam();
			}
			if (team?.status === 'running') {
				const fresh = await fetchEvents();
				if (fresh > 0 && ticks % SNAPSHOT_EVERY !== 0) {
					await fetchTeam();
					refreshKey += 1;
				}
			}
			disconnected = 0;
			loadError = null;
		} catch (error) {
			disconnected += 1;
			if (!team) loadError = `${error?.message ?? error}`;
			if ((error as any)?.status === 404) {
				loadError = '协作任务不存在，或不属于你';
				return;
			}
		}
		ticks += 1;
		const settled =
			team && ['plan_ready', 'plan_failed', 'cancelled', 'start_failed'].includes(team.status);
		if (finished) finishedFetches += 1;
		// Nothing more happens on its own once finished — except the lead's conclusion being written.
		const conclusionPending =
			phase === 'completed' && !['ready', 'failed'].includes(live?.team.conclusion?.status ?? '');
		// … and the lead answering 对负责人说, or checking the result against the goal, or deploying.
		const acc = live?.team.conclusion?.acceptance;
		const autoDeployPending =
			phase === 'completed' &&
			projectTeam &&
			!!live?.team.auto_deploy &&
			!live?.team.deploy &&
			acc?.status === 'ready' &&
			acc?.verdict !== 'unmet' &&
			Date.now() / 1000 - Number(acc?.at ?? 0) < 45;
		const leadPending =
			live?.team.change?.status === 'thinking' ||
			acc?.status === 'checking' ||
			vaultArchivePending(live?.team.conclusion?.vault_archive) ||
			live?.team.deploy?.status === 'running' ||
			autoDeployPending;
		if (settled || (finished && finishedFetches > 2 && !conclusionPending && !leadPending)) return;
		schedule();
	};

	const restart = () => {
		ticks = 0;
		finishedFetches = 0;
		schedule(0);
	};

	const onVisibility = () => {
		pageVisible = document.visibilityState !== 'hidden';
		if (pageVisible) {
			schedule(0);
			scheduleConnector();
		} else if (connectorRaf !== null) {
			cancelAnimationFrame(connectorRaf);
			connectorRaf = null;
		}
	};

	// The team's chat is the one lit in the history while the team is on screen.
	let litChat = '';
	$: if (team?.chat_id && team.chat_id !== litChat) {
		litChat = team.chat_id;
		currentChatId.set(team.chat_id);
	}

	onMount(() => {
		pageVisible = document.visibilityState !== 'hidden';
		const media = window.matchMedia?.(LITE_MOTION_QUERY);
		const syncMotion = () => (liteMotion = media?.matches ?? false);
		syncMotion();
		media?.addEventListener?.('change', syncMotion);
		poll();
		document.addEventListener('visibilitychange', onVisibility);
		return () => media?.removeEventListener?.('change', syncMotion);
	});
	onDestroy(() => {
		destroyed = true;
		if (timer) clearTimeout(timer);
		if (connectorRaf !== null && typeof cancelAnimationFrame === 'function')
			cancelAnimationFrame(connectorRaf);
		if (typeof document !== 'undefined')
			document.removeEventListener('visibilitychange', onVisibility);
		if (litChat && $currentChatId === litChat) currentChatId.set('');
	});

	// --- actions -------------------------------------------------------------------------------
	const act = async (fn: () => Promise<unknown>, ok?: string) => {
		if (busy) return;
		busy = true;
		try {
			await fn();
			if (ok) toast.success(ok);
		} catch (error) {
			toast.error(`${error?.message ?? error}`);
		} finally {
			busy = false;
			restart();
		}
	};

	const approve = () => act(() => approveTeam(localStorage.token, teamId), '已批准，成员开始工作');
	const replan = (feedback: string, project?: string) =>
		act(() => replanTeam(localStorage.token, teamId, feedback, project));
	const cancel = () => act(() => cancelTeam(localStorage.token, teamId), '已取消');
	const setExecutor = (name: string, executor: TeamExecutor, source: 'user' | 'auto') =>
		act(async () => {
			team = await editTeamPlan(localStorage.token, teamId, [{ name, executor, source }]);
		});
	const setModel = (name: string, model: string, source: 'user' | 'auto') =>
		act(async () => {
			team = await editTeamPlan(localStorage.token, teamId, [
				source === 'auto' ? { name, model_source: 'auto' } : { name, model, model_source: 'user' }
			]);
		});

	// Runner availability for the plan review: loaded once, re-checked on request (which also lets
	// Hermes work out every member's runner again).
	const loadMeta = async () => {
		metaRequested = true;
		try {
			const meta = await getTeamsMeta(localStorage.token);
			registry = meta.registry;
			projects = meta.projects ?? [];
			hermesModels = meta.hermes_models ?? [];
			registryError = '';
		} catch (error) {
			registryError = `${error?.message ?? error}`;
		}
	};
	$: if (!metaRequested && team && ['planning', 'plan_ready', 'start_failed'].includes(team.status))
		loadMeta();

	const recheck = async () => {
		if (checking) return;
		checking = true;
		try {
			registry = await checkRunners(localStorage.token);
			registryError = '';
			if (team && ['plan_ready', 'start_failed'].includes(team.status)) {
				team = await editTeamPlan(localStorage.token, teamId, []);
			}
		} catch (error) {
			registryError = `${error?.message ?? error}`;
		} finally {
			checking = false;
		}
	};
	const pauseDispatch = () =>
		act(
			() => controlTeam(localStorage.token, teamId, 'pause'),
			'已暂停派发：正在执行的成员会做完手上的任务，不再开始新任务'
		);
	const resumeDispatch = () =>
		act(() => controlTeam(localStorage.token, teamId, 'resume'), '已恢复派发');
	const fillGaps = () =>
		act(() => fillTeamGaps(localStorage.token, teamId), '已交给负责人：它会按验收缺口提出补充计划');
	const stopAll = () =>
		act(
			() => controlTeam(localStorage.token, teamId, 'stop'),
			'已停止：正在执行的成员已结束，不会再自动启动'
		);

	const showConclusion = async () => {
		if ($mobile) {
			mobileTab = 'conclusion';
			selectedTask = null;
			selectedMember = null;
			return;
		}
		selectedTask = null;
		selectedMember = null;
		viewMode = 'conclusion';
		asideTab = 'conclusion';
		asideTouched = true;
	};
	const showChanges = async () => {
		if ($mobile) {
			mobileTab = 'changes';
			selectedTask = null;
			selectedMember = null;
			return;
		}
		selectedTask = null;
		selectedMember = null;
		viewMode = 'changes';
		asideTab = 'changes';
		asideTouched = true;
	};

	// On a phone the details open above the tab's content: bring them into view.
	const showInspector = async () => {
		if (!$mobile) return;
		await tick();
		document
			.getElementById('team-inspector')
			?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	};
	const selectTask = (id: string | null) => {
		selectedTask = id;
		if (id) {
			selectedMember = null;
			showInspector();
		}
	};
	const selectMember = (name: string | null) => {
		selectedMember = name;
		if (name) {
			selectedTask = null;
			showInspector();
		}
	};
	// Esc closes the task / member details (not while typing a note).
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Escape') return;
		const el = e.target as HTMLElement | null;
		if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)) return;
		if (selectedTask || selectedMember) {
			selectedTask = null;
			selectedMember = null;
		} else if (focusPin) {
			clearFocus();
		}
	};
	const seek = (index: number | null) => {
		replayIndex = index === null ? null : Math.max(0, Math.min(index, events.length - 1));
	};
</script>

<svelte:head>
	<title>{pageTitle} · 协作台 | {$WEBUI_NAME}</title>
</svelte:head>
<svelte:window on:keydown={onKey} on:resize={scheduleConnector} />

<div
	class="relative flex h-screen max-h-[100dvh] w-full max-w-full flex-col"
	data-team-workbench
	data-workbench-paused={pageVisible ? undefined : ''}
	data-teams-ui
	data-sc-kind="team"
>
	<div class="deck-head px-3 pt-2.5 sm:px-4">
		<div class={team && team.status !== 'running' ? 'mx-auto max-w-5xl' : ''}>
		<MissionHeader
			title={team?.title ?? ''}
			code={team ? shortId(team.id) : ''}
			status={team ? headerStatus : null}
			statusLabel={headerLabel}
			{workflow}
			workflowText={team?.status === 'running' || team?.plan ? workflowText : ''}
			telegram={team?.origin === 'telegram'}
			tone={headerTone}
		>
			<svelte:fragment slot="lead">
				{#if $mobile}
					<button
						class="-ml-1 cursor-pointer rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850"
						on:click={() => showSidebar.set(!$showSidebar)}
						aria-label="切换侧栏"><MenuLines /></button
					>
				{/if}
			</svelte:fragment>
			<svelte:fragment slot="actions">
				{#if running && (conclusionBrief?.status || finished)}
					<a
						href="/teams/{teamId}/conclusion"
						class="tm-btn-ghost hidden !text-[hsl(var(--tm-accent))] sm:inline-flex"
						data-header-conclusion
						><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path
								d="M4 1.8h5.2L12.5 5v9.2H4V1.8Z"
								stroke="currentColor"
								stroke-width="1.4"
								stroke-linejoin="round"
							/><path
								d="M6 8h4.5M6 10.8h3"
								stroke="currentColor"
								stroke-width="1.4"
								stroke-linecap="round"
							/></svg
						>结论</a
					>
				{/if}
				{#if team?.plan?.members?.length && team.status !== 'planning' && !replay}
					{#key team.id}<TeamRepeat {team} />{/key}
				{/if}
				{#if team?.chat_id}
					<a
						href="/c/{team.chat_id}"
						class="tm-btn-ghost"
						title="这个协作任务的对话：目标、进度卡片和发回的结果，可以接着追问"
						data-team-chat-link
						><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path
								d="M2.75 4.25a1.5 1.5 0 0 1 1.5-1.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-2.75 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5v-5Z"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linejoin="round"
							/></svg
						><span class="max-sm:sr-only">对话</span></a
					>
				{/if}
				{#if running && !finished && !replay}
					{#if phase === 'paused'}
						<button
							type="button"
							class="tm-btn-ghost"
							disabled={busy}
							on:click={resumeDispatch}
							title="让派发器继续开始新的任务"
							><svg class="size-3" viewBox="0 0 12 12" aria-hidden="true"
								><path d="M3 1.8v8.4L10 6 3 1.8Z" fill="currentColor" /></svg
							><span class="max-sm:sr-only">恢复派发</span></button
						>
					{:else}
						<button
							type="button"
							class="tm-btn-ghost"
							disabled={busy}
							on:click={pauseDispatch}
							title="不再开始新任务；正在执行的成员会继续做完手上的任务"
							><svg class="size-3" viewBox="0 0 12 12" aria-hidden="true"
								><path d="M3 2h2v8H3zM7 2h2v8H7z" fill="currentColor" /></svg
							><span class="max-sm:sr-only">暂停派发</span></button
						>
					{/if}
					<button
						type="button"
						class="tm-btn-ghost tm-btn-danger"
						disabled={busy}
						on:click={() => (showStop = true)}
						title="结束所有正在执行的成员，整个协作任务停止，不会被自动恢复"
						><svg class="size-3" viewBox="0 0 12 12" aria-hidden="true"
							><rect x="2.5" y="2.5" width="7" height="7" rx="1.5" fill="currentColor" /></svg
						><span class="max-sm:sr-only">停止执行</span></button
					>
				{/if}
			</svelte:fragment>
			<svelte:fragment slot="now">
				{#if team?.status === 'running' && showStage && stage}
					<i
						class="sc-lamp shrink-0"
						data-tone={stage.key === 'attention' ? 'attention' : stage.key === 'paused' ? 'paused' : 'moving'}
						aria-hidden="true"
					/>
					<span class="min-w-0 truncate" data-mission-now={stage.key}
						><b class="font-semibold">{stage.label ?? ''}</b>{#if stage.now}<span class="opacity-50"> · </span>{stage.now}{/if}</span
					>
					{#if askingTask}
						<button
							type="button"
							class="deck-ask shrink-0"
							on:click={() => selectTask(askingTask?.id ?? null)}
							data-mission-ask={askingTask.id}>去回答 #{askingTask.key}</button
						>
					{:else if runnerTask}
						<button
							type="button"
							class="deck-ask shrink-0"
							title={switchReasonOf(runnerTask)}
							on:click={() => selectTask(runnerTask?.id ?? null)}
							data-mission-runner={runnerTask.id}>换执行来源 #{runnerTask.key}</button
						>
					{/if}
				{:else if team?.status === 'running' && strategy}
					<span class="min-w-0 truncate text-gray-500 dark:text-gray-400" data-mission-strategy>{strategy}</span>
				{/if}
			</svelte:fragment>
			<svelte:fragment slot="readouts">
				{#if team?.status === 'running'}
					{#if counts.total}
						<span class="dk-readout" data-readout="tasks">任务<b>{counts.done}/{counts.total}</b></span>
					{/if}
					{#if spentFrom}
						<span class="dk-readout" data-readout="spent" data-stage-clock>已用<b>{elapsed($now - spentFrom)}</b></span>
					{:else if tookSeconds !== null}
						<span class="dk-readout" data-readout="took">用时<b>{elapsed(tookSeconds)}</b></span>
					{/if}
					{#if etaText}
						<span class="dk-readout" data-readout="eta" title={stage?.eta?.basis ? `${stage.eta.basis}（含整理结果和验收）` : ''}
							>预计<b>{etaText}</b></span
						>
					{/if}
					{#if workStrategy}
						<button
							type="button"
							class="dk-readout deck-strategy"
							aria-expanded={strategyOpen}
							aria-controls="deck-strategy-detail"
							title={strategy}
							on:click={() => (strategyOpen = !strategyOpen)}
							data-readout="strategy"
							>策略<b>{workStrategy.presetLabel || '/work'}</b><svg
								class="deck-strategy-caret"
								viewBox="0 0 12 12"
								aria-hidden="true"><path d="m3.5 4.75 2.5 2.5 2.5-2.5" /></svg
							></button
						>
					{/if}
					{#if fallbacks > 0}
						<span class="dk-readout" data-tone="wait" data-readout="fallbacks" title="有成员的执行来源不可用，已自动改派"
							>改派<b>{fallbacks}</b></span
						>
					{/if}
					{#if shortWorkspace}
						<span class="max-md:hidden"
							><button
								type="button"
								class="dk-readout deck-dir"
								title="复制工作目录：{live?.team.workspace ?? ''}"
								on:click={copyWorkspace}
								data-readout="workspace">目录<b class="deck-dir-name">{shortWorkspace}</b></button
							></span
						>
					{/if}
				{/if}
			</svelte:fragment>
			{#if team?.status === 'running' && workStrategy && strategyOpen}
				<div class="dk-row" id="deck-strategy-detail" data-mission-strategy-detail>
					<StrategyDetail strategy={workStrategy} />
				</div>
			{/if}
			{#if team?.status === 'running'}
				<WorkbenchFilterBar
					{lead}
					members={memberViews}
					nodes={pipeNodes}
					{stageIds}
					{memberFilter}
					{stageFilter}
					touch={$mobile}
					{replay}
					collapsible={finished && !replay}
					on:member={(e) => (memberFilter = e.detail)}
					on:inspectMember={(e) => selectMember(e.detail)}
					on:stage={(e) => (stageFilter = e.detail)}
				/>
			{:else if team}
				<!-- before it runs: where the team is (计划 → 批准 → 执行 …) and the goal it was given -->
				{#if stage}
					<div class="dk-row"><StageRail {stage} embedded /></div>
				{/if}
				<section class="dk-row goal" aria-label="目标" data-mission-goal>
					<span class="dk-code mb-1.5">目标</span>
					<div
						class="whitespace-pre-wrap break-words text-sm leading-relaxed text-gray-800 dark:text-gray-200 {goalOpen
							? ''
							: 'line-clamp-3'}"
					>
						{team.goal}
					</div>
					{#if team.goal.split('\n').length > 3 || team.goal.length > 180}
						<button
							type="button"
							class="mt-1 text-xs text-sky-700 hover:underline dark:text-sky-300"
							on:click={() => (goalOpen = !goalOpen)}>{goalOpen ? '收起' : '展开全部'}</button
						>
					{/if}
				</section>
			{/if}
		</MissionHeader>
		</div>
	</div>

	<div class="tm-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-6 sm:px-4" data-deck-scroll>
		<div class="mx-auto max-w-4xl"><AutoRouteNotice mode="team" targetId={teamId} /></div>
		{#if loadError && !team}
			<div class="mx-auto mt-16 max-w-md text-center text-sm text-gray-500">
				{loadError}
				<div class="mt-3"><a class="text-sky-600 hover:underline" href="/teams">回到协作台</a></div>
			</div>
		{:else if !team}
			<div class="mx-auto mt-10 flex max-w-4xl flex-col gap-3" aria-busy="true">
				<div class="tm-card-quiet h-20 animate-pulse" />
				<div class="tm-card-quiet h-64 animate-pulse" />
			</div>
		{:else if team.status !== 'running'}
			<div class="mx-auto flex max-w-5xl flex-col gap-4 pt-3">
				{#if team.status === 'planning'}
					<section
						class="tm-card tm-live flex items-start gap-4 px-5 py-5"
						role="status"
						data-team-planning
					>
						<TeamAvatar kind="lead" status="running" size={46} />
						<div class="min-w-0 flex-1">
							<div class="flex items-center gap-2">
								<span class="tm-shimmer text-[15px] font-semibold text-gray-900 dark:text-gray-50"
									>负责人正在制定计划</span
								>
								{#if !stage}
									<span class="tm-num ml-auto text-xs text-gray-400"
										>{elapsed($now - (team.updated_at || team.created_at))}</span
									>
								{/if}
								</div>
								<p class="mt-1 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
								理解目标 → 从助手模板里挑选成员 → 拆分带依赖的任务 → 为每位成员匹配执行来源。{team.auto_start
									? '你选了「直接开始」：计划出来就开始执行（有成员没有可用的执行来源时仍会等你批准）。'
									: '计划出来后要你批准才会开始执行。'}
							</p>
							<div class="mt-4 grid gap-2 sm:grid-cols-3" aria-hidden="true">
								{#each [0, 1, 2] as i}
									<div
										class="ghost tm-card-quiet flex items-center gap-2.5 px-3 py-2.5"
										style="--i:{i}"
									>
										<span
											class="size-7 shrink-0 rounded-full bg-gray-900/[0.06] dark:bg-white/[0.07]"
										/>
										<span class="flex flex-1 flex-col gap-1.5">
											<span
												class="h-2 w-3/4 rounded-full bg-gray-900/[0.07] dark:bg-white/[0.08]"
											/>
											<span
												class="h-2 w-1/2 rounded-full bg-gray-900/[0.05] dark:bg-white/[0.05]"
											/>
										</span>
									</div>
								{/each}
							</div>
						</div>
					</section>
				{:else if team.status === 'starting'}
					<section class="tm-card tm-live flex items-center gap-3 px-5 py-5 text-sm" role="status">
						<TeamAvatar kind="lead" status="running" size={36} />
						<span class="tm-shimmer font-medium">正在启动成员…</span>
					</section>
				{/if}
				{#if team.error}
					<div
						class="whitespace-pre-wrap break-words rounded-2xl border border-red-500/20 bg-red-500/[0.06] px-4 py-3 text-sm text-red-800 dark:text-red-200"
						role="alert"
					>
						{team.error}
					</div>
				{/if}
				{#if team.status === 'plan_failed'}
					<div class="flex gap-2">
						<button type="button" class="tm-btn-primary" disabled={busy} on:click={() => replan('')}
							>重新生成计划</button
						>
						<button type="button" class="tm-btn-ghost" disabled={busy} on:click={cancel}
							>取消</button
						>
					</div>
				{/if}
				{#if team.status === 'cancelled'}
					<div class="text-sm text-gray-500">这个协作任务已取消，没有执行任何成员。</div>
				{/if}
				{#if team.plan && ['plan_ready', 'start_failed', 'cancelled'].includes(team.status)}
					<PlanReview
						{team}
						{busy}
						{registry}
						{registryError}
						{checking}
						{projects}
						models={hermesModels}
						on:approve={approve}
						on:replan={(e) => replan(e.detail)}
						on:replan-project={(e) => replan('', e.detail)}
						on:cancel={cancel}
						on:executor={(e) => setExecutor(e.detail.name, e.detail.executor, e.detail.source)}
						on:model={(e) => setModel(e.detail.name, e.detail.model, e.detail.source)}
						on:recheck={recheck}
					/>
				{/if}
			</div>
		{:else}
			<div class="flex flex-col gap-3 pt-3">
				{#if liveError}
					<div
						class="rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
						role="alert"
					>
						读不到 Hermes 上的实时状态：{liveError}（显示的是最后一次读到的内容）
					</div>
				{:else if disconnected > 0}
					<div
						class="rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
						role="status"
					>
						连接中断，正在重试（第 {disconnected} 次）…恢复后会补上漏掉的记录
					</div>
				{/if}
				{#if reconcile.length && !replay}
					<div class="tm-card-quiet px-3 py-2 text-xs text-gray-600 dark:text-gray-300">
						历史记录与当前状态不一致：{reconcile
							.map(
								(r) =>
									`#${r.key} 历史为「${statusLabel(r.history)}」，当前为「${statusLabel(r.live)}」`
							)
							.join('；')}。以当前状态为准，回放到最后可能与之不同。
					</div>
				{/if}
				{#if truncated}
					<div class="tm-card-quiet px-3 py-2 text-xs text-gray-600 dark:text-gray-300">
						记录太多，只载入了最早的一部分；回放和通讯不完整。
					</div>
				{/if}

				{#if phase === 'completed' && !replay}
					<div
						class="done-banner dk-panel flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5"
						data-completed-banner
					>
						<span
							class="check relative grid size-9 shrink-0 place-items-center rounded-full"
							aria-hidden="true"
							><svg class="size-4" viewBox="0 0 16 16" fill="none"
								><path
									d="m3.5 8.5 3 3 6-7"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
									pathLength="1"
								/></svg
							></span
						>
						<div class="min-w-0 flex-1 basis-[13rem]">
							<div class="text-sm font-semibold text-gray-900 dark:text-gray-50">
								全部 {counts.total} 个任务已完成
							</div>
							<div class="text-xs text-gray-500 dark:text-gray-400">
								{#if conclusionBrief?.status === 'ready'}
									完整结果已整理好{conclusionBrief.model ? `（${conclusionBrief.model}）` : ''}
								{:else if conclusionBrief?.status === 'failed'}
									结论没写成，可以在「结论」里重新生成
								{:else}
									<span class="tm-shimmer">负责人正在把各成员的成果整合成完整结果…</span>
								{/if}
							</div>
						</div>
						<div class="flex shrink-0 flex-wrap items-center gap-2">
							{#if projectTeam}
								<button
									type="button"
									class="tm-btn-ghost !py-1.5 !text-xs {deployBrief?.status === 'failed'
										? '!border-red-400/50 !text-red-700 dark:!text-red-300'
										: deployBrief?.status === 'succeeded'
											? '!border-emerald-400/40 !text-emerald-700 dark:!text-emerald-300'
											: ''}"
									on:click={showChanges}
									data-banner-changes
									>{deployBrief?.status === 'running'
										? '推送部署中…'
										: deployBrief?.status === 'succeeded'
											? '已推送部署'
											: deployBrief?.status === 'failed'
												? '部署失败 · 查看'
												: deployBrief?.status === 'interrupted' ? '部署中断 · 恢复' : '变更与部署'}</button
								>
							{/if}
							<button type="button" class="tm-btn-primary !py-1.5 !text-xs" on:click={showConclusion}
								>阅读结论</button
							>
						</div>
						<!-- At a glance: how it ended (tasks, time, acceptance, deploy, knowledge base). -->
						<div class="hud-chips flex basis-full flex-wrap items-center gap-1.5" data-done-hud>
							<span class="hud-chip" data-tone="ok" data-hud="tasks"
								><span class="hud-key">任务</span><span class="tm-num"
									>{counts.done}/{counts.total}</span
								></span
							>
							{#if team.approved_at && team.finished_at}
								<span class="hud-chip" data-hud="time"
									><span class="hud-key">用时</span><span class="tm-num"
										>{elapsed(team.finished_at - team.approved_at)}</span
									></span
								>
							{/if}
							{#if conclusionBrief?.status === 'ready' && acceptance}
								<span
									class="hud-chip"
									data-hud="acceptance"
									data-tone={acceptance.status !== 'ready'
										? 'busy'
										: acceptance.verdict === 'met'
											? 'ok'
											: acceptance.verdict === 'unmet'
												? 'bad'
												: 'warn'}
									><span class="hud-key">验收</span>{acceptance.status !== 'ready'
										? '对照目标中…'
										: acceptance.verdict === 'met'
											? '目标已达成'
											: acceptance.verdict === 'unmet'
												? '没有达成'
												: '部分达成'}{#if acceptance.status === 'ready' && acceptance.gaps?.length}<span
											class="hud-count tm-num">{acceptance.gaps.length} 处缺口</span
										>{/if}</span
								>
							{/if}
							{#if projectTeam && deployBrief}
								<span
									class="hud-chip"
									data-hud="deploy"
									data-tone={deployBrief.status === 'succeeded'
										? 'ok'
										: deployBrief.status === 'failed'
											? 'bad'
											: 'busy'}
									><span class="hud-key">部署</span>{deployBrief.status === 'succeeded'
										? '已推送部署'
										: deployBrief.status === 'failed'
											? '失败'
											: deployBrief.status === 'running'
												? '进行中…'
												: deployBrief.status === 'interrupted' ? '已中断' : '未开始'}</span
								>
							{/if}
							{#if archive}
								<span
									class="hud-chip"
									data-hud="archive"
									data-tone={archive.status === 'saved'
										? 'ok'
										: archive.status === 'failed'
											? 'bad'
											: vaultArchivePending(archive)
												? 'busy'
												: 'idle'}
									><span class="hud-key">知识库</span>{archive.status === 'saved'
										? '已写入'
										: archive.status === 'failed'
											? '写入失败'
											: vaultArchivePending(archive)
												? '判断中…'
												: '未写入'}</span
								>
							{/if}
						</div>
						{#if conclusionBrief?.status === 'ready' && acceptance}
							<div
								class="accept basis-full border-t pt-2.5 text-xs"
								data-acceptance={acceptance.status === 'ready'
									? acceptance.verdict
									: acceptance.status}
							>
								{#if acceptance.status === 'checking'}
									<span class="tm-shimmer text-gray-500">负责人在对照目标验收…</span>
								{:else if acceptance.status === 'ready' && acceptance.verdict === 'met'}
									<span class="font-semibold text-gray-900 dark:text-gray-50"
										>负责人验收：目标已达成</span
									>{#if acceptance.summary}<span class="text-gray-500">
											· {acceptance.summary}</span
										>{/if}
								{:else if acceptance.status === 'ready'}
									<div class="flex flex-wrap items-start gap-x-3 gap-y-2">
										<div class="min-w-0 flex-1">
											<div class="font-semibold text-amber-800 dark:text-amber-200">
												负责人验收：{acceptance.verdict === 'unmet'
													? '目标没有达成'
													: '部分达成'}{#if acceptance.summary}<span
														class="font-normal text-gray-600 dark:text-gray-300"
													>
														· {acceptance.summary}</span
													>{/if}
											</div>
											<ul class="gap-list mt-1.5 flex flex-col gap-1 text-gray-600 dark:text-gray-300">
												{#each acceptance.gaps ?? [] as gap}
													<li class="gap-item break-words">
														<span class="font-medium text-gray-800 dark:text-gray-100"
															>{gap.title}</span
														>{gap.detail ? `：${gap.detail}` : ''}
													</li>
												{/each}
											</ul>
										</div>
										{#if acceptance.gaps?.length}
											<button
												type="button"
												class="tm-btn-ghost shrink-0"
												disabled={busy || leadChange?.status === 'thinking'}
												on:click={fillGaps}
												data-fill-gaps>让团队补上</button
											>
										{/if}
									</div>
								{/if}
							</div>
						{/if}
						{#if archive}
							<div
								class="archive-line basis-full break-words text-xs text-gray-600 dark:text-gray-300"
								data-vault-archive={archive.status}
								role="status"
							>
								{vaultArchiveText(archive)}
							</div>
						{/if}
					</div>
				{/if}

				{#if $mobile && running && !replay && !stopped && team.status === 'running'}
					<LeadDesk {teamId} change={leadChange} {phase} on:changed={restart} />
				{/if}

				<!-- the view and the time: what the deck below shows, live or at a moment of the replay -->
				<div class="deck-toolbar dk-panel" data-deck-toolbar>
					{#if !$mobile}
						<div class="tm-segment deck-views shrink-0" role="tablist" aria-label="协作台工作区视图">
							{#each VIEWS.filter((v) => v.id !== 'changes' || projectTeam) as v (v.id)}
								<button
									type="button"
									role="tab"
									aria-selected={viewMode === v.id}
									class="relative !inline-flex items-center gap-1.5 !px-2.5 !py-1"
									on:click={() => {
										viewMode = v.id;
										asideTouched = true;
										if (v.id === 'conclusion') asideTab = 'conclusion';
										if (v.id === 'changes') asideTab = 'changes';
									}}
									data-view-tab={v.id}
								>
									<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
										<path d={v.icon} stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" />
									</svg>
									<span class="max-lg:sr-only">{v.label}</span>
									{#if v.id === 'conclusion' && conclusionBrief?.status === 'ready' && viewMode !== 'conclusion'}
										<span class="absolute right-1 top-1 size-1.5 rounded-full bg-[hsl(var(--sc-hue))]" aria-label="结论已就绪" />
									{:else if v.id === 'changes' && viewMode !== 'changes' && (deployBrief?.status === 'running' || deployBrief?.status === 'failed')}
										<span
											class="absolute right-1 top-1 size-1.5 rounded-full {deployBrief.status === 'failed' ? 'bg-red-500' : 'bg-sky-500'}"
											aria-label="部署状态"
										/>
									{/if}
								</button>
							{/each}
						</div>
					{/if}
					<div class="min-w-0 flex-1">
						<ReplayBar {events} index={replayIndex} bare on:seek={(e) => seek(e.detail)} />
					</div>
				</div>

				{#if $mobile}
					<div class="tm-segment w-full" role="tablist" aria-label="协作台视图">
						{#each [['tasks', '任务'], ['members', '成员'], ['feed', '通讯'], ['conclusion', '结论'], ...(projectTeam ? [['changes', '变更']] : [])] as [value, label]}
							<button
								type="button"
								role="tab"
								aria-selected={mobileTab === value}
								class="flex-1 !py-1.5 !text-sm"
								on:click={() => (mobileTab = value)}>{label}</button
							>
						{/each}
					</div>
					{#if selectedTask || selectedMember}
						<div id="team-inspector" class="tm-card p-3">
							<Inspector
								{teamId}
								taskId={selectedTask}
								memberName={selectedMember}
								{tasks}
								{states}
								members={memberViews}
								events={shownEvents}
								{replay}
								teamStopped={stopped}
								workspace={live?.team.workspace ?? null}
								{refreshKey}
								assistantsApplied={team?.plan?.assistants_applied ?? null}
								on:team={(e) => (team = e.detail)}
								on:close={() => {
									selectedTask = null;
									selectedMember = null;
								}}
								on:task={(e) => selectTask(e.detail)}
								on:changed={restart}
							/>
						</div>
					{/if}
					{#if mobileTab === 'members'}
						<MemberStrip
							{lead}
							members={memberViews}
							selected={selectedMember}
							layout="list"
							on:select={(e) => selectMember(e.detail)}
						/>
					{:else if mobileTab === 'tasks'}
						<div class="flex items-center justify-end">
							<div class="tm-segment !p-[2px]" role="radiogroup" aria-label="移动端任务视图">
								<button
									type="button"
									role="radio"
									aria-checked={mobileTaskView === 'list'}
									class="!px-2.5 !py-1 !text-xs"
									on:click={() => (mobileTaskView = 'list')}>任务列表</button
								>
								<button
									type="button"
									role="radio"
									aria-checked={mobileTaskView === 'swimlane'}
									class="!px-2.5 !py-1 !text-xs"
									on:click={() => (mobileTaskView = 'swimlane')}>泳道树</button
								>
							</div>
						</div>
						{#if mobileTaskView === 'swimlane'}
							<div class="tm-card h-[60vh] overflow-hidden">
								<SwimlaneTree
									items={narrativeItems}
									members={planMembers}
									leadName={lead.name}
									precomputedLayout={swimlaneLayout}
									{activeLanes}
									{laneMeta}
									finished={swimlaneFinished}
									{stages}
									motion={false}
									{memberFilter}
									{stageFilter}
									{focusId}
									{focusSource}
									{focusPin}
									{autoFollow}
									showConnectorToggle={false}
									showWideToggle={false}
									on:focus={onFocus}
									on:selectTask={(e) => selectTask(e.detail)}
									on:toggleMember={(e) => (memberFilter = e.detail)}
									on:toggleFollow={(e) => (autoFollow = e.detail)}
								/>
							</div>
						{:else}
							<ol class="flex flex-col gap-4">
								{#each layers as layer, depth}
									<li>
										<div class="mb-1.5 flex items-center gap-2 text-xs text-gray-500">
											<span
												class="tm-num grid size-5 place-items-center rounded-full border text-2xs font-semibold tm-hairline"
												>{depth + 1}</span
											>
											第 {depth + 1} 步{layer.length > 1 ? ` · ${layer.length} 个并行` : ''}
										</div>
										<ul class="flex flex-col gap-2">
											{#each layer as t (t.id)}
												{@const s = states.get(t.id)}
												<li>
													<button
														type="button"
														class="tm-card w-full px-3 py-2.5 text-left {toneOf(s?.sub_status) ===
														'run'
															? 'tm-live'
															: ''} {selectedTask === t.id ? '!border-sky-400/60' : ''}"
														on:click={() => selectTask(t.id)}
													>
														<div class="flex items-center gap-2 text-xs">
															<span class="font-mono font-semibold text-gray-400">#{t.key}</span>
															<span class="min-w-0 truncate text-gray-500">{t.member}</span>
															<RunnerBadge
																chosen={taskRunner(t).chosen}
																actual={t.executor}
																reason={taskRunner(t).reason}
																model={t.model}
																ran
															/>
															<span class="ml-auto shrink-0"
																><StatusChip status={s?.sub_status} /></span
															>
														</div>
														<div class="mt-1 text-sm font-medium">{t.title}</div>
														{#if s?.sub_status === 'waiting_deps'}
															<div class="text-xs text-amber-600 dark:text-amber-400">
																等 {openParents(t, states)
																	.map((p) => `#${keyOf.get(p) ?? p}`)
																	.join('、')} 完成
															</div>
														{:else if toneOf(s?.sub_status) === 'run'}
															{@const act = activity.get(t.member)}
															<div
																class="mt-1 flex min-w-0 items-center gap-1.5 font-mono text-2xs"
																data-task-activity
															>
																<span class="shrink-0 text-sky-500" aria-hidden="true">›</span>
																<span
																	class="tm-caret min-w-0 truncate text-gray-600 dark:text-gray-300"
																	>{act?.text ?? '开始执行…'}</span
																>
																{#if !replay && t.started_at}
																	<span
																		class="tm-num ml-auto shrink-0 text-sky-600 dark:text-sky-300"
																		>{elapsed($now - t.started_at)}</span
																	>
																{/if}
															</div>
														{:else if s?.status === 'done' && !replay && t.started_at && t.completed_at}
															<div class="tm-num mt-0.5 text-2xs text-gray-400">
																用时 {elapsed(t.completed_at - t.started_at)}
															</div>
														{/if}
													</button>
												</li>
											{/each}
										</ul>
									</li>
								{/each}
							</ol>
						{/if}
					{:else if mobileTab === 'feed'}
						<div class="flex items-center justify-end">
							<div class="tm-segment !p-[2px]" role="radiogroup" aria-label="移动端通讯模式">
								<button
									type="button"
									role="radio"
									aria-checked={mobileFeedMode === 'narrative'}
									class="!px-2.5 !py-1 !text-xs"
									on:click={() => (mobileFeedMode = 'narrative')}>叙事流</button
								>
								<button
									type="button"
									role="radio"
									aria-checked={mobileFeedMode === 'raw'}
									class="!px-2.5 !py-1 !text-xs"
									on:click={() => (mobileFeedMode = 'raw')}>原始日志</button
								>
							</div>
						</div>
						<div class="tm-card h-[60vh] overflow-hidden {mobileFeedMode === 'raw' ? 'p-3' : ''}">
							{#if mobileFeedMode === 'narrative'}
								<NarrativeFeed
									{teamId}
									items={narrativeItems}
									members={planMembers}
									{stages}
									{states}
									{lanePalettes}
									{memberFilter}
									{stageFilter}
									{focusId}
									{focusSource}
									{focusPin}
									{replay}
									teamStopped={stopped}
									{autoFollow}
									on:focus={onFocus}
									on:selectTask={(e) => selectTask(e.detail)}
									on:clearFilters={() => {
										memberFilter = null;
										stageFilter = null;
									}}
									on:changed={restart}
								/>
							{:else}
								<CommFeed
									events={shownEvents}
									{cursorSeq}
									memberFilter={selectedMember}
									{titles}
									members={planMembers}
									on:task={(e) => selectTask(e.detail)}
									on:clearfilter={() => selectMember(null)}
								/>
							{/if}
						</div>
					{:else if mobileTab === 'conclusion'}
						<ConclusionView
							{teamId}
							title={team.title}
							{phase}
							brief={conclusionBrief}
							progress={{ done: counts.done, total: counts.total }}
							chatId={team.chat_id}
							outputs={team.outputs}
							{stage}
						/>
					{:else if mobileTab === 'changes'}
						<ChangesView {teamId} {phase} strategy={workStrategy} />
					{/if}
				{:else if viewMode === 'stream'}
					<!-- Desktop signature dual-pane: Left structured NarrativeFeed + Right SwimlaneTree + cross-pane connector -->
					<div class="stream-host">
					<div
						bind:this={splitEl}
						class="stream-panes relative grid gap-3"
						data-workbench-stream
						data-wide={swimlaneWide ? 'true' : undefined}
					>
						<div class="stream-pane dk-panel flex min-h-[420px] min-w-0 flex-col overflow-hidden">
							<div class="min-h-0 flex-1">
								<NarrativeFeed
									{teamId}
									items={narrativeItems}
									members={planMembers}
									{stages}
									{states}
									{lanePalettes}
									{memberFilter}
									{stageFilter}
									{focusId}
									{focusSource}
									{focusPin}
									{replay}
									teamStopped={stopped}
									{autoFollow}
									on:focus={onFocus}
									on:selectTask={(e) => selectTask(e.detail)}
									on:clearFilters={() => {
										memberFilter = null;
										stageFilter = null;
									}}
									on:changed={restart}
									on:scroll={scheduleConnector}
								/>
							</div>
							{#if running && !replay && !stopped && team.status === 'running'}
								<div class="border-t p-2.5 tm-hairline">
									<LeadDesk {teamId} change={leadChange} {phase} on:changed={restart} />
								</div>
							{/if}
						</div>

						<div class="stream-pane dk-panel flex min-h-[420px] min-w-0 flex-col overflow-hidden">
							<SwimlaneTree
								items={narrativeItems}
								members={planMembers}
								leadName={lead.name}
								precomputedLayout={swimlaneLayout}
								{activeLanes}
								{laneMeta}
								finished={swimlaneFinished}
								{stages}
								wide={swimlaneWide}
								motion={swimlaneMotion}
								{memberFilter}
								{stageFilter}
								{focusId}
								{focusSource}
								{focusPin}
								{autoFollow}
								{connectorEnabled}
								on:focus={onFocus}
								on:selectTask={(e) => selectTask(e.detail)}
								on:toggleMember={(e) => (memberFilter = e.detail)}
								on:toggleFollow={(e) => (autoFollow = e.detail)}
								on:toggleConnector={(e) => (connectorEnabled = e.detail)}
								on:toggleWide={(e) => (swimlaneWide = e.detail)}
								on:scroll={scheduleConnector}
							/>
						</div>

						{#if connector}
							{@const midX = (connector.x1 + connector.x2) / 2}
							{@const path = `M ${connector.x1} ${connector.y1} C ${midX} ${connector.y1}, ${midX} ${connector.y2}, ${connector.x2} ${connector.y2}`}
							<svg
								class="connector-overlay pointer-events-none absolute inset-0 z-20 h-full w-full overflow-visible"
								aria-hidden="true"
								data-focus-connector
							>
								<path
									d={path}
									fill="none"
									stroke={connector.color}
									stroke-width="6.5"
									stroke-opacity="0.16"
								/>
								<path
									d={path}
									fill="none"
									stroke={connector.color}
									stroke-width="2"
									stroke-opacity="0.9"
									class="connector-path workbench-motion"
								/>
								{#if swimlaneMotion}
									<g class="workbench-motion-particle">
										<circle r="6" fill={connector.color} opacity="0.42" />
										<circle r="2.8" fill="var(--tm-workbench-spark)" />
										<animateMotion {path} dur="1.4s" repeatCount="indefinite" />
									</g>
								{/if}
								<g stroke={connector.color} fill="none">
									<circle cx={connector.x1} cy={connector.y1} r="4.5" stroke-width="1.5" />
									<circle cx={connector.x2} cy={connector.y2} r="11" stroke-opacity="0.48" />
									<circle cx={connector.x2} cy={connector.y2} r="8" stroke-width="1.2" />
								</g>
							</svg>
						{/if}
					</div>
					</div>
				{:else if viewMode === 'conclusion'}
					<div class="mx-auto flex w-full max-w-4xl flex-col gap-3">
						<div class="dk-panel p-5">
							<ConclusionView
								{teamId}
								title={team.title}
								{phase}
								brief={conclusionBrief}
								progress={{ done: counts.done, total: counts.total }}
								chatId={team.chat_id}
								outputs={team.outputs}
								{stage}
							/>
						</div>
						{#if running && !replay && !stopped && team.status === 'running'}
							<LeadDesk {teamId} change={leadChange} {phase} on:changed={restart} />
						{/if}
					</div>
				{:else if viewMode === 'changes'}
					<div class="mx-auto w-full max-w-4xl">
						<ChangesView {teamId} {phase} strategy={workStrategy} />
					</div>
				{:else}
					<!-- Classic DAG Board view (preserved 100%) -->
					{#if running && !replay && !stopped && team.status === 'running'}
						<LeadDesk {teamId} change={leadChange} {phase} on:changed={restart} />
					{/if}
					<div
						class="grid gap-4 {asideTab !== 'feed'
							? 'lg:grid-cols-[minmax(0,1fr)_420px] xl:grid-cols-[minmax(0,1fr)_520px]'
							: 'lg:grid-cols-[minmax(0,1fr)_380px]'}"
					>
						<div class="flex min-w-0 flex-col gap-2">
							<TeamBoard
								{tasks}
								{states}
								{replay}
								members={memberViews}
								selectedTaskId={selectedTask}
								replayTaskId={replay ? (events[replayIndex ?? 0]?.task_id ?? null) : null}
								on:select={(e) => selectTask(e.detail)}
							/>
							<div
								class="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-2xs text-gray-500"
								aria-label="图例"
							>
								<span class="flex items-center gap-1.5"
									><span
										class="h-0.5 w-4 rounded bg-gray-500"
										aria-hidden="true"
									/>前置任务已完成</span
								>
								<span class="flex items-center gap-1.5"
									><span
										class="legend-run h-0.5 w-4 rounded"
										aria-hidden="true"
									/>前置任务执行中</span
								>
								<span class="flex items-center gap-1.5"
									><span class="legend-wait h-0.5 w-4 rounded" aria-hidden="true" />还在等</span
								>
							</div>
						</div>
						<aside
							class="tm-card flex min-h-[420px] flex-col p-3 lg:sticky lg:top-0 lg:max-h-[calc(100dvh-9rem)]"
						>
							<div class="mb-3 flex items-center">
								<div class="tm-segment" role="tablist" aria-label="通讯与结论">
									{#each [['feed', '通讯与日志'], ['conclusion', '结论'], ...(projectTeam ? [['changes', '变更']] : [])] as [value, label]}
										<button
											type="button"
											role="tab"
											aria-selected={asideTab === value}
											class="relative focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
											on:click={() => {
												asideTab = value;
												asideTouched = true;
											}}
											data-aside-tab={value}
											>{label}{#if value === 'conclusion' && conclusionBrief?.status === 'ready' && asideTab !== 'conclusion'}<span
													class="absolute right-1 top-1 size-1.5 rounded-full bg-[hsl(var(--tm-accent))]"
													aria-label="结论已生成"
												/>{:else if value === 'changes' && asideTab !== 'changes' && (deployBrief?.status === 'running' || deployBrief?.status === 'failed')}<span
													class="absolute right-1 top-1 size-1.5 rounded-full {deployBrief.status ===
													'failed'
														? 'bg-red-500'
														: 'bg-sky-500'}"
													aria-label={deployBrief.status === 'failed'
														? '推送部署失败'
														: '推送部署中'}
												/>{/if}</button
										>
									{/each}
								</div>
							</div>
							{#if asideTab === 'conclusion'}
								<div class="tm-scroll min-h-0 flex-1 overflow-y-auto pr-1">
									<ConclusionView
										{teamId}
										title={team.title}
										{phase}
										brief={conclusionBrief}
										progress={{ done: counts.done, total: counts.total }}
										chatId={team.chat_id}
										outputs={team.outputs}
										{stage}
									/>
								</div>
							{:else if asideTab === 'changes'}
								<div class="tm-scroll min-h-0 flex-1 overflow-y-auto pr-1">
									<ChangesView {teamId} {phase} strategy={workStrategy} />
								</div>
							{:else}
								<div class="min-h-0 flex-1">
									<CommFeed
										events={shownEvents}
										{cursorSeq}
										{titles}
										members={planMembers}
										on:task={(e) => selectTask(e.detail)}
										on:clearfilter={() => selectMember(null)}
									/>
								</div>
							{/if}
						</aside>
					</div>
				{/if}

				<!-- Desktop non-destructive Inspector slide-over drawer -->
				{#if !$mobile && (selectedTask || selectedMember)}
					<div
						class="inspector-backdrop fixed inset-0 z-40 flex justify-end bg-black/20 backdrop-blur-[1px] dark:bg-black/45"
						role="presentation"
						on:click|self={() => {
							selectedTask = null;
							selectedMember = null;
						}}
						data-inspector-drawer
					>
						<div
							class="inspector-panel tm-card tm-scroll h-full w-full max-w-[440px] overflow-y-auto rounded-none rounded-l-2xl p-4 shadow-2xl"
							role="dialog"
							aria-label="任务与成员详情"
						>
							<Inspector
								{teamId}
								taskId={selectedTask}
								memberName={selectedMember}
								{tasks}
								{states}
								members={memberViews}
								events={shownEvents}
								{replay}
								teamStopped={stopped}
								workspace={live?.team.workspace ?? null}
								{refreshKey}
								assistantsApplied={team?.plan?.assistants_applied ?? null}
								on:team={(e) => (team = e.detail)}
								on:close={() => {
									selectedTask = null;
									selectedMember = null;
								}}
								on:task={(e) => selectTask(e.detail)}
								on:changed={restart}
							/>
						</div>
					</div>
				{/if}
			</div>
		{/if}
	</div>
</div>

<ConfirmDialog
	bind:show={showStop}
	title="停止整个协作任务？"
	message="正在执行的成员会被结束（reclaude、codex 等 runner 的运行会被停止），还没开始的任务不再开始。已完成的产出保留。停止后不会被自动恢复，也不能再继续这个协作任务。"
	confirmLabel="停止执行"
	on:confirm={stopAll}
/>

<style>
	.deck-toolbar {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.75rem;
		padding: 0.4rem 0.6rem;
		border-radius: 12px;
	}
	.deck-views {
		padding: 2px;
	}
	.deck-ask {
		border-radius: 9999px;
		padding: 0.18rem 0.65rem;
		font-size: 11.5px;
		font-weight: 600;
		color: hsl(var(--tm-violet));
		border: 1px solid hsl(var(--tm-violet) / 0.45);
		background: hsl(var(--tm-violet) / 0.1);
		box-shadow: 0 0 16px -6px hsl(var(--tm-violet) / 0.7);
	}
	.deck-ask:hover {
		background: hsl(var(--tm-violet) / 0.16);
	}
	.deck-strategy {
		cursor: pointer;
		border-radius: 6px;
	}
	.deck-strategy-caret {
		width: 10px;
		height: 10px;
		fill: none;
		stroke: currentColor;
		stroke-width: 1.4;
		stroke-linecap: round;
		stroke-linejoin: round;
		align-self: center;
		transition: transform 0.2s ease;
	}
	.deck-strategy[aria-expanded='true'] .deck-strategy-caret {
		transform: rotate(180deg);
	}
	.deck-strategy:focus-visible {
		outline: 2px solid hsl(var(--sc-hue) / 0.6);
		outline-offset: 2px;
	}
	.deck-dir {
		cursor: copy;
	}
	.deck-dir-name {
		display: inline-block;
		max-width: 11ch;
		overflow: hidden;
		text-overflow: ellipsis;
		vertical-align: bottom;
	}
	.deck-dir:hover > :global(b) {
		color: hsl(var(--sc-hue));
	}
	.goal {
		position: relative;
	}
	.ghost {
		animation: ghost 1.6s ease-in-out infinite;
		animation-delay: calc(var(--i) * 0.2s);
	}
	@keyframes ghost {
		50% {
			opacity: 0.45;
		}
	}
	.accept {
		border-color: hsl(var(--tm-line));
	}
	.accept:is([data-acceptance='partial'], [data-acceptance='unmet']) {
		position: relative;
		padding: 0.6rem 0.75rem;
		border: 1px solid hsl(var(--tm-warn) / 0.28);
		border-radius: 0.75rem;
		background: linear-gradient(90deg, hsl(var(--tm-warn) / 0.09), transparent 70%);
	}
	.accept[data-acceptance='unmet'] {
		border-color: hsl(var(--tm-bad) / 0.3);
		background: linear-gradient(90deg, hsl(var(--tm-bad) / 0.08), transparent 70%);
	}
	.gap-item {
		position: relative;
		padding-left: 0.9rem;
	}
	.gap-item::before {
		content: '';
		position: absolute;
		left: 0.1rem;
		top: 0.45em;
		width: 6px;
		height: 6px;
		transform: rotate(45deg);
		border-radius: 1px;
		background: hsl(var(--tm-warn));
		box-shadow: 0 0 6px hsl(var(--tm-warn) / 0.6);
	}
	.archive-line {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
	}
	.archive-line::before {
		content: '';
		flex: none;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: hsl(var(--tm-violet));
		box-shadow: 0 0 6px hsl(var(--tm-violet) / 0.7);
		transform: translateY(-1px);
	}
	.hud-chip {
		--chip: hsl(var(--tm-muted));
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		border-radius: 9999px;
		padding: 0.14rem 0.6rem 0.14rem 0.5rem;
		font-size: 0.72rem;
		font-weight: 600;
		color: hsl(var(--tm-ink));
		border: 1px solid color-mix(in srgb, var(--chip) 38%, transparent);
		background: color-mix(in srgb, var(--chip) 10%, transparent);
	}
	.hud-chip::before {
		content: '';
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--chip);
		box-shadow: 0 0 6px var(--chip);
	}
	.hud-chip[data-tone='ok'] {
		--chip: hsl(var(--tm-ok));
	}
	.hud-chip[data-tone='warn'] {
		--chip: hsl(var(--tm-warn));
	}
	.hud-chip[data-tone='bad'] {
		--chip: hsl(var(--tm-bad));
	}
	.hud-chip[data-tone='busy'] {
		--chip: hsl(var(--tm-accent));
	}
	.hud-chip[data-tone='busy']::before {
		animation: hud-blink 1.2s ease-in-out infinite alternate;
	}
	@keyframes hud-blink {
		to {
			opacity: 0.3;
		}
	}
	.hud-key {
		font-weight: 500;
		color: hsl(var(--tm-muted));
	}
	.hud-count {
		border-radius: 9999px;
		padding: 0 0.35rem;
		font-size: 0.66rem;
		background: color-mix(in srgb, var(--chip) 18%, transparent);
	}
	/* the one celebratory moment: the halo closes around an ink check */
	.done-banner {
		overflow: hidden;
	}
	.check {
		color: hsl(var(--tm-ink));
		background: hsl(var(--tm-surface));
		box-shadow: 0 6px 18px -8px hsl(var(--tm-violet) / 0.55);
	}
	.check::before {
		content: '';
		position: absolute;
		inset: 0;
		padding: 2px;
		border-radius: inherit;
		background: conic-gradient(
			from 210deg,
			var(--halo-ion),
			var(--halo-violet),
			var(--halo-solar),
			var(--halo-ion)
		);
		-webkit-mask:
			linear-gradient(#000 0 0) content-box,
			linear-gradient(#000 0 0);
		-webkit-mask-composite: xor;
		mask-composite: exclude;
		animation: halo-close 0.9s cubic-bezier(0.22, 1, 0.36, 1) both;
	}
	@keyframes halo-close {
		from {
			opacity: 0;
			transform: rotate(-150deg) scale(0.8);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.check::before {
			animation: none;
		}
	}
	.check path {
		stroke-dasharray: 1;
		stroke-dashoffset: 1;
		animation: draw 0.6s 0.15s cubic-bezier(0.22, 1, 0.36, 1) forwards;
	}
	@keyframes draw {
		to {
			stroke-dashoffset: 0;
		}
	}
	.legend-run {
		background: repeating-linear-gradient(90deg, #1d8cff 0 4px, transparent 4px 7px);
	}
	.legend-wait {
		background: repeating-linear-gradient(90deg, #94a3b8 0 3px, transparent 3px 6px);
	}
	.connector-path {
		animation: tm-connector-dash 1.2s linear infinite;
	}
	@keyframes tm-connector-dash {
		from {
			stroke-dasharray: 8 3;
		}
		to {
			stroke-dasharray: 8 3;
			stroke-dashoffset: -22;
		}
	}
	/* the feed and the swimlane side by side once the deck is wide enough (its own width, not
	   the screen's: a sidebar or a split window leaves less); stacked under that */
	.stream-host {
		container: deck-stream / inline-size;
	}
	.stream-pane {
		max-height: 70vh;
	}
	.connector-overlay {
		display: none;
	}
	@container deck-stream (min-width: 900px) {
		.stream-panes {
			grid-template-columns: minmax(0, 1fr) 400px;
			height: calc(100dvh - 20rem);
			min-height: 460px;
		}
		.stream-panes[data-wide] {
			grid-template-columns: minmax(0, 0.9fr) minmax(440px, 1.1fr);
		}
		.stream-pane {
			max-height: none;
		}
		.connector-overlay {
			display: block;
		}
	}
	@container deck-stream (min-width: 1100px) {
		.stream-panes:not([data-wide]) {
			grid-template-columns: minmax(0, 1fr) 480px;
		}
	}
	@container deck-stream (min-width: 1300px) {
		.stream-panes:not([data-wide]) {
			grid-template-columns: minmax(0, 1fr) 540px;
		}
	}
	.inspector-panel {
		animation: tm-drawer-in 0.24s var(--tm-ease) both;
	}
	@keyframes tm-drawer-in {
		from {
			opacity: 0;
			transform: translateX(24px);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.connector-path,
		.hud-chip[data-tone='busy']::before {
			animation: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.ghost,
		.connector-path,
		.inspector-panel,
		.hud-chip[data-tone='busy']::before {
			animation: none;
		}
		.check path {
			animation: none;
			stroke-dashoffset: 0;
		}
	}
</style>
