<script lang="ts">
	import TeamInputRepair from './TeamInputRepair.svelte';
	import AutoRouteNotice from '$lib/components/auto/AutoRouteNotice.svelte';
	import { getContext, onDestroy, onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';

	import './teams.css';
	import { teamStopNotice } from './stop-receipt';
	import './deck/deck.css';
	import { chatId as currentChatId, mobile, showSidebar, user, WEBUI_NAME } from '$lib/stores';
	import { fightFolded } from '$lib/components/orbit/fight-fold';
	import { playOn } from '$lib/components/orbit/on';
	import {
		approveTeam,
		cancelTeam,
		checkRunners,
		controlTeam,
		editTeamPlan,
		fillGapsSaid,
		fillTeamGaps,
		getTeam,
		getTeamEvents,
		getTeamsMeta,
		replanTeam,
		critiqueTeamPlan,
		type LiveSnapshot,
		type TeamControlResult,
		type Team,
		type TeamEvent,
		type TeamStage,
		type TeamExecutor,
		type TeamsMeta
	} from '$lib/apis/teams';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import AcceptanceReport from './AcceptanceReport.svelte';
	import { acceptanceCount, onlineCheckPending } from './acceptance';
	import ConclusionView from './ConclusionView.svelte';
	import WorkRunRecap from './WorkRunRecap.svelte';
	import { workRunRecap } from './work-run-recap';
	import { leadNote } from '$lib/utils/prefill';
	import ChangesView from './ChangesView.svelte';
	import Inspector from './Inspector.svelte';
	import LeadDesk from './LeadDesk.svelte';
	import NarrativeFeed from './NarrativeFeed.svelte';
	import PlanReview from './PlanReview.svelte';
	import QuotaDecision from './QuotaDecision.svelte';
	import ReleaseDecision from './ReleaseDecision.svelte';
	import { waitingOn } from './quota';
	import ReplayBar from './ReplayBar.svelte';
	import StageRail from './StageRail.svelte';
	import TeamAvatar from './TeamAvatar.svelte';
	import TeamRepeat from './TeamRepeat.svelte';
	import MissionHeader from './deck/MissionHeader.svelte';
	import ContinueStopped from './ContinueStopped.svelte';
	import MissionTrack from './deck/MissionTrack.svelte';
	import {
		effortOf,
		needsRunner,
		pausesOnFail,
		stepRunOf,
		strategyOf,
		strategySummary,
		switchReasonOf
	} from './deck/deck';
	import PlanDoc from './PlanDoc.svelte';
	import StrategyDetail from './deck/StrategyDetail.svelte';
	import { shortId } from '$lib/components/starcore/run-model';
	import { elapsed, now } from './clock';
	import { buildStages, groupNarrative, LEAD_LANE_ID } from './narrative';
	import {
		countStates,
		etaSentence,
		foldStates,
		gapsToFill,
		latestActivity,
		leadStatus,
		liveStates,
		memberStatus,
		mergeEvents,
		openParents,
		PHASE_LABEL,
		phaseAt,
		planDocState,
		runnerLabel,
		statusLabel,
		taskRunner,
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
	/** the task / member whose details are open (the drawer) */
	let selectedTask: string | null = null;
	let selectedMember: string | null = null;
	/**
	 * The deck's view: 进度 (the mission track and, wide enough, the log beside it), 记录 (the log on
	 * its own — narrow decks only), 结论, 变更 (project teams).
	 */
	let view: 'track' | 'log' | 'conclusion' | 'changes' = 'track';
	/** the log filtered to one task (a pod picked) or the lead (its node picked) */
	let taskFilter: string | null = null;
	let memberFilter: string | null = null;
	let focusId: string | null = null;
	let focusSource: 'feed' | 'track' | null = null;
	let focusPin = false;
	let autoFollow = true;
	let pulse: { id: string; n: number } | null = null;
	let pageVisible = true;
	const LITE_MOTION_QUERY = '(prefers-reduced-motion: reduce), (hover: none) and (pointer: coarse)';
	let liteMotion = false;
	// The deck's own width (not the screen's: a sidebar or a split window leaves less) decides whether
	// the track and the log sit side by side (≥ 900) or take turns (a segment each).
	let deckWidth = 0;
	$: split = deckWidth ? deckWidth >= 900 : !$mobile;
	$: if (split && view === 'log') view = 'track';
	// A team working on a git project has a 变更 tab (its branch, commits, diff, merge / push) —
	// unless it changed nothing and its branch was cleaned up.
	$: projectTeam = !!team?.plan?.project && !live?.team.project_cleaned;
	$: if (!projectTeam && view === 'changes') view = 'track';
	let acceptOpen: boolean | null = null; // null: open by itself while a held release waits for you
	// a finished team's 对负责人说 is one line until asked for
	let deskOpen = false;
	$: if ($leadNote?.id === teamId) deskOpen = true;
	/** what one doubts in the changes goes to the lead as a list, in the box under the log */
	const toLead = (text: string) => {
		leadNote.set({ id: teamId, text });
		view = split ? 'track' : 'log';
	};
	const VIEWS: { id: 'track' | 'log' | 'conclusion' | 'changes'; label: string; icon: string }[] = [
		{ id: 'track', label: '进度', icon: 'M5 2v12M5 4.5h6.5M5 8h6.5M5 11.5h4M3.5 2h3' },
		{ id: 'log', label: '记录', icon: 'M3 3.5h10M3 6.5h10M3 9.5h7M3 12.5h5' },
		{ id: 'conclusion', label: '结论', icon: 'M4 2h6l2 2v10H4Zm2 7 1.3 1.3L10 7.6' },
		{
			id: 'changes',
			label: '变更',
			icon: 'M4 6v4m0 0c0-4 8 0 8-4M6 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm0 8a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm8-8a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z'
		}
	];
	let busy = false;
	let showStop = false;
	let lastStop: TeamControlResult | null = null;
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
	let parallelCap = 3;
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
			['running', 'review', 'quota_ask', 'quota_wait', 'quota_paused', 'waiting_user'].includes(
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
	$: conclusionBrief = live?.team.conclusion;
	$: acceptance = conclusionBrief?.acceptance;
	$: archive = conclusionBrief?.vault_archive;
	$: deployBrief = live?.team.deploy ?? null;
	// finished, but its release is held back, failed or cut off: said on the head, never a plain 「已完成」
	$: release = !replay && phase === 'completed' ? (stage?.release ?? null) : null;
	$: releaseWaits = !!release && release.state !== 'recovering';
	$: heldRelease = release && ['held', 'skipped'].includes(release.state) ? release : null;
	$: acceptShown = acceptOpen ?? (!!deployBrief?.hold && !heldRelease?.gaps?.length);
	$: leadChange = live?.team.change ?? null;
	$: leadModel =
		live?.team.lead_model?.model ?? team?.plan?.lead_model?.model ?? team?.plan?.lead?.model ?? '';
	// moved to another runner (a step stopped for you to pick one is not a switch: the head asks for it)
	$: fallbacks = tasks.filter((t) => taskRunner(t).changed && !needsRunner(t, states.get(t.id))).length;
	$: stopPending = !replay && (lastStop
		? lastStop.stop_confirmed !== true || lastStop.state !== 'stopped'
		: live?.team.state === 'stopped' && live.team.stop_confirmed === false);
	$: pendingMembers = lastStop?.unconfirmed_tasks ?? live?.team.unconfirmed_tasks ?? [];
	// every member confirmed: it can go on from what is not done (「接着做」)
	$: canContinue = !replay && !stopPending && live?.team.state === 'stopped' && live.team.stop_confirmed === true;
	$: stopped = phase === 'stopped' || live?.team.state === 'stopped' || stopPending;
	// The rail while something is underway or waits for you; a finished team has its banner instead.
	$: showStage = !!stage && !replay && !['done', 'stopped'].includes(stage.key);
	$: finished = phase === 'completed' || stopped;
	$: running = team?.status === 'running';
	$: headerStatus = !team
		? null
		: releaseWaits
			? 'waiting_user'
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
	$: headerLabel = release
		? release.label
		: team
		? (PHASE_LABEL[team.status === 'running' ? phase : team.status] ?? team.status)
		: '';
	$: pageTitle = team
		? `${running && !finished && counts.total ? `(${counts.done}/${counts.total}) ` : ''}${team.title}`
		: '协作台';
	$: stages = buildStages(tasks, states, replay ? null : deployBrief);
	$: ships = projectTeam && !!(live?.team.auto_deploy ?? team?.auto_deploy);
	$: workStrategy = strategyOf(live?.team, team?.plan, team);
	let strategyOpen = false;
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
	// 额度受限: what stopped on a spent quota (tasks, or the release) and waits for your choice
	$: quotaHolds = replay ? [] : (live?.team.quota_holds ?? []);
	// the plan written after the go-ahead (.halo/plan.md), once it is final or its author asks
	$: planDoc = running ? planDocState(team?.plan, live?.tasks) : null;
	$: quotaAsks = quotaHolds.filter((h) => h.state === 'ask').length;
	$: quotaWaiting = waitingOn(tasks, quotaHolds.map((h) => h.task_id)).length;
	let quotaEl: HTMLElement | null = null;
	const showQuota = () => {
		quotaEl?.scrollIntoView?.({ behavior: liteMotion ? 'auto' : 'smooth', block: 'center' });
	};
	$: stageMoving = showStage && !!stage && !['approval', 'attention', 'paused'].includes(stage.key);
	$: spentFrom = stageMoving ? (stage?.started_at ?? team?.approved_at ?? null) : null;
	$: etaText = stageMoving ? etaSentence(stage?.eta, stage?.at, $now).replace(/^预计(还要)?/, '') : '';
	$: recap = !replay ? workRunRecap(live, workflow) : null;
	$: tookLabel = recap ? (recap.stopped ? '到停止派发' : '看板用时') : '用时';
	$: tookSeconds = (live?.team.workflow ?? workflow) === 'work'
		? (recap?.wall ?? null)
		: team?.approved_at && finished && team.finished_at ? team.finished_at - team.approved_at : null;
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

	// Touch-only screens (foldable inner screens, tablets) are often ≥768px wide but must not run the
	// endless paint animations: they repaint every frame and starve the embedding Hub's layers.
	$: trackMotion = pageVisible && !liteMotion && !$mobile && !replay;
	// what each task needs from you, read off the task and its newest record of that kind
	$: needs = (() => {
		const out = new Map<string, { kind: 'reply' | 'fail' | 'runner'; text: string }>();
		const last = (id: string, kind: string) =>
			[...narrativeItems].reverse().find((it) => it.taskId === id && it.kind === kind)?.body ?? '';
		for (const t of tasks) {
			const s = states.get(t.id);
			if (needsRunner(t, s))
				out.set(t.id, { kind: 'runner', text: switchReasonOf(t) || '没有可用的执行器，等你换一个' });
			else if (s?.sub_status === 'waiting_user' || s?.status === 'triage')
				out.set(t.id, {
					kind: 'reply',
					text: String(t.current_run?.question ?? '') || last(t.id, 'approval') || t.block_reason || '成员在等你的回复'
				});
			else if (s?.sub_status === 'failed' || s?.sub_status === 'blocked')
				out.set(t.id, {
					kind: 'fail',
					text: t.diagnosis?.cause || t.block_reason || last(t.id, 'fail') || '执行失败'
				});
		}
		return out;
	})();
	$: taskFilterLabel = (() => {
		const t = tasks.find((x) => x.id === taskFilter);
		return t ? `${t.key} ${t.title}` : '';
	})();
	$: if (taskFilter && !tasks.some((t) => t.id === taskFilter)) taskFilter = null;
	// 游戏点缀: the team as a raid — a fight over the deck while something is under way, its strip
	// over the track otherwise
	$: raids = $playOn && !!$user?.id && !replay && tasks.length > 0;
	$: fighting =
		running &&
		!stopped &&
		(phase !== 'completed' ||
			deployBrief?.status === 'running' ||
			acceptance?.status === 'checking' ||
			(!!conclusionBrief && !['ready', 'failed'].includes(conclusionBrief.status ?? '')));
	$: raidProps = {
		teamId,
		owner: $user?.id ?? '',
		tasks,
		states,
		layers: team?.plan?.layers ?? null,
		acceptance: conclusionBrief?.status === 'ready' ? acceptance : null,
		finishedAt: live?.team.completed_at,
		phase,
		deploy: deployBrief,
		onPick: selectTask
	};
	const clearFocus = () => {
		focusId = null;
		focusSource = null;
		focusPin = false;
	};
	$: if (focusId && !narrativeItems.some((item) => item.id === focusId)) clearFocus();
	// a record picked in the log lights its task on the track
	const onFocus = (e: CustomEvent<{ id: string | null; source: 'feed' | 'track'; pin?: boolean }>) => {
		if (focusPin && !e.detail.pin) return;
		if (focusPin && focusId === e.detail.id && focusSource === e.detail.source) {
			clearFocus();
			return;
		}
		focusId = e.detail.id;
		focusSource = e.detail.id ? e.detail.source : null;
		focusPin = !!e.detail.pin;
		const item = e.detail.pin ? narrativeItems.find((it) => it.id === e.detail.id) : null;
		if (item?.taskId && split) pulse = { id: item.taskId, n: (pulse?.n ?? 0) + 1 };
	};
	const pickTask = (id: string | null) => {
		taskFilter = id;
		if (id) memberFilter = null;
	};
	const pickLead = () => {
		memberFilter = memberFilter === LEAD_LANE_ID ? null : LEAD_LANE_ID;
		if (memberFilter) taskFilter = null;
	};
	// 去回复: the log, filtered to the task, at its question (the answer box is there)
	const onNeed = async (e: CustomEvent<{ id: string; kind: 'reply' | 'fail' | 'runner' }>) => {
		if (e.detail.kind !== 'reply') {
			selectTask(e.detail.id);
			return;
		}
		taskFilter = e.detail.id;
		memberFilter = null;
		if (!split) view = 'log';
		await tick();
		const ask = [...narrativeItems].reverse().find((it) => it.taskId === e.detail.id && it.actionable === 'reply');
		if (ask) {
			focusId = ask.id;
			focusSource = 'track';
			focusPin = true;
		}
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
		if (data.live?.team.stop_confirmed !== undefined) lastStop = null;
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
			onlineCheckPending(acc, live?.team.deploy) ||
			vaultArchivePending(live?.team.conclusion?.vault_archive) ||
			live?.team.deploy?.status === 'running' ||
			// a release paused on a spent quota: decided here or elsewhere, or back by itself
			!!live?.team.quota_holds?.length ||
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
		if (pageVisible) schedule(0);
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
	const critique = () =>
		act(async () => {
			team = await critiqueTeamPlan(localStorage.token, teamId);
		});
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
			parallelCap = meta.parallel_cap ?? parallelCap;
			projects = meta.projects ?? [];
			hermesModels = meta.hermes_models ?? [];
			registryError = '';
		} catch (error) {
			registryError = `${error?.message ?? error}`;
		}
	};
	// 材料没交齐: the repair panel says what is missing and what to do, so it replaces the error box.
	$: needsInputs =
		team?.status === 'start_failed' &&
		team.input_receipt?.state === 'blocked' &&
		!!team.input_receipt.key;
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
		act(async () => {
			toast.success(fillGapsSaid(await fillTeamGaps(localStorage.token, teamId)));
		});
	const stopAll = () =>
		act(async () => {
			const receipt = await controlTeam(localStorage.token, teamId, 'stop');
			lastStop = receipt;
			const notice = teamStopNotice(receipt);
			if (notice.verified) toast.success(notice.text);
			else toast.warning(notice.text);
		});

	const showConclusion = () => {
		selectedTask = null;
		selectedMember = null;
		view = 'conclusion';
	};
	const showChanges = () => {
		selectedTask = null;
		selectedMember = null;
		view = 'changes';
	};
	// The details open in a drawer; the task's pod stays in view on the track beside it.
	const selectTask = (id: string | null) => {
		selectedTask = id;
		if (id) {
			selectedMember = null;
			if (split) pulse = { id, n: (pulse?.n ?? 0) + 1 };
		}
	};
	const closeDetails = () => {
		selectedTask = null;
		selectedMember = null;
	};
	// Esc closes the task / member details (not while typing a note).
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Escape') return;
		const el = e.target as HTMLElement | null;
		if (el && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable)) return;
		if (selectedTask || selectedMember) {
			closeDetails();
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
<svelte:window on:keydown={onKey} />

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
			backHref={team?.group?.id ? `/teams/group/${team.group.id}` : '/teams'}
			backLabel={team?.group?.id ? '跨项目协作' : '协作台'}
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
						><span>结论</span></a
					>
				{/if}
				{#if planDoc && !replay}
					<PlanDoc {teamId} draft={planDoc === 'asking'} />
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
						title="结束所有正在执行的成员，整个协作任务停止；之后可以接着做"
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
					{#if quotaAsks}
						<button type="button" class="deck-ask shrink-0" on:click={showQuota} data-mission-quota
							>去决定额度{quotaAsks > 1 ? `（${quotaAsks}）` : ''}</button
						>
					{:else if askingTask}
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
						<span class="dk-readout" data-readout="took">{tookLabel}<b>{elapsed(tookSeconds)}</b></span>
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
			{#if team?.inputs?.length}
				<details class="dk-row text-xs text-gray-500 dark:text-gray-400" data-team-input-list>
					<summary class="cursor-pointer select-none hover:text-gray-800 dark:hover:text-gray-200">
						附带 {team.inputs.length} 个文件{team.input_receipt?.state === 'delivered'
							? ' · 成员已收到'
							: team.input_receipt?.state === 'blocked'
								? ' · 还没交给成员'
								: ''}
					</summary>
					<ul class="mt-2 flex flex-wrap gap-1.5">
						{#each team.inputs as name, i (i)}
							<li
								class="max-w-full truncate rounded-full bg-gray-500/10 px-2.5 py-0.5 text-gray-700 dark:text-gray-200"
								title={name}
							>
								{name}
							</li>
						{/each}
					</ul>
				</details>
			{/if}
			{#if team && team.status !== 'running'}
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
		{#if stopPending}
			<div
				class="mx-auto mt-3 flex max-w-4xl flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
				role="status"
				data-stop-unconfirmed
			>
				<div class="min-w-0 flex-1 basis-56">
					<p>派发已停止，{pendingMembers.length ? `${pendingMembers.length} 个成员仍待确认` : '未收到成员停止回执'}。</p>
					{#each pendingMembers as member (member.task_id)}
						<div class="mt-0.5 break-words text-2xs opacity-80">
							{keyOf.has(member.task_id) ? `#${keyOf.get(member.task_id)}` : member.task_id} · {runnerLabel(
								member.runner
							)}{member.runner_run_id ? ` · ${member.runner_run_id}` : ''}
						</div>
					{/each}
				</div>
				<button type="button" class="tm-btn-ghost shrink-0" disabled={busy} on:click={stopAll}
					>重新确认停止</button
				>
			</div>
		{:else if canContinue && team}
			<div class="tm-card-quiet mx-auto mt-3 max-w-4xl px-3 py-2">
				<ContinueStopped {teamId} tasks={live?.tasks ?? []} on:changed={restart} />
			</div>
		{/if}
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
					{#if $playOn && $user?.id}
						{#await import('$lib/components/orbit/WorkScene.svelte') then { default: WorkScene }}
							<WorkScene
								module="team"
								seed={`${teamId}:plan`}
								label="负责人在写计划"
								who={{ model: 'hermes', name: '负责人' }}
								say={stage?.now || '先看清楚要做什么，再分给谁'}
								news={stage?.now ?? ''}
							/>
						{:catch}<!-- an old page after an update -->{/await}
					{/if}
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
									<span class="tm-num ml-auto text-xs text-gray-500"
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
				{#if team.error && !needsInputs}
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
				{#if needsInputs && team.input_receipt}
					{#key `${team.id}:${team.input_receipt.key}`}
						<TeamInputRepair teamId={team.id} receipt={team.input_receipt} on:repaired={restart} />
					{/key}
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
						{parallelCap}
						on:approve={approve}
						on:replan={(e) => replan(e.detail)}
						on:replan-project={(e) => replan('', e.detail)}
						on:critique={critique}
						on:cancel={cancel}
						on:executor={(e) => setExecutor(e.detail.name, e.detail.executor, e.detail.source)}
						on:model={(e) => setModel(e.detail.name, e.detail.model, e.detail.source)}
						on:recheck={recheck}
					/>
				{/if}
			</div>
		{:else}
			<div class="flex flex-col gap-3 pt-3" bind:clientWidth={deckWidth}>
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

				{#if quotaHolds.length}
					<div bind:this={quotaEl} data-workbench-quota>
						<QuotaDecision
							holds={quotaHolds}
							{teamId}
							project={live?.team.quota_holds?.[0]?.project ?? team.project?.name ?? team.plan?.project?.name ?? ''}
							teamState={live?.team.state ?? ''}
							waiting={quotaWaiting}
							on:changed={restart}
						/>
					</div>
				{/if}

				{#if phase === 'completed' && !replay}
					<!-- how it ended: one line and its read-outs; the check against the goal and the archive one line each -->
					<section class="done-banner dk-panel" aria-label="完成情况" data-completed-banner>
						<div class="done-top">
							<span class="check relative grid size-8 shrink-0 place-items-center rounded-full" aria-hidden="true"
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
							<div class="done-says">
								<span class="done-title">全部 {counts.total} 个任务已完成</span>
								<span class="done-sub">
									{#if conclusionBrief?.status === 'ready'}
										完整结果已整理好{conclusionBrief.model ? `（${conclusionBrief.model}）` : ''}
									{:else if conclusionBrief?.status === 'failed'}
										结论没写成，可以在「结论」里重新生成
									{:else}
										<span class="tm-shimmer">负责人正在把各成员的成果整合成完整结果…</span>
									{/if}
								</span>
							</div>
							<div class="done-acts">
								{#if projectTeam}
									<button
										type="button"
										class="tm-btn-ghost !py-1.5 !text-xs"
										data-tone={deployBrief?.status}
										on:click={showChanges}
										data-banner-changes
										>{deployBrief?.status === 'running'
											? '推送部署中…'
											: deployBrief?.status === 'succeeded'
												? '已推送部署'
												: deployBrief?.status === 'failed'
													? '部署失败 · 查看'
													: deployBrief?.quota_hold
														? '发布因额度暂停'
														: deployBrief?.status === 'interrupted'
															? '部署中断 · 恢复'
															: '变更与部署'}</button
									>
								{/if}
								<button type="button" class="tm-btn-primary !py-1.5 !text-xs" on:click={showConclusion} data-banner-conclusion
									>阅读结论</button
								>
							</div>
						</div>
						<div class="hud-chips" data-done-hud>
							<span class="hud-chip" data-tone="ok" data-hud="tasks"
								><span class="hud-key">任务</span><span class="tm-num">{counts.done}/{counts.total}</span></span
							>
							{#if tookSeconds !== null}
								<span class="hud-chip" data-hud="time"
									><span class="hud-key">{tookLabel}</span><span class="tm-num">{elapsed(tookSeconds)}</span></span
								>
							{/if}
							{#if conclusionBrief?.status === 'ready' && acceptance}
								<span
									class="hud-chip"
									data-hud="acceptance"
									data-tone={acceptance.status === 'failed'
										? 'warn'
										: acceptance.status !== 'ready'
										? 'busy'
										: acceptance.verdict === 'met'
											? 'ok'
											: acceptance.verdict === 'unmet'
												? 'bad'
												: 'warn'}
									><span class="hud-key">验收</span>{acceptance.status === 'failed'
										? '没做成'
										: acceptance.status !== 'ready'
										? '对照目标中…'
										: acceptance.verdict === 'met'
											? '目标已达成'
											: acceptance.verdict === 'unmet'
												? '没有达成'
												: '部分达成'}{#if acceptanceCount(acceptance)}<span class="hud-count tm-num"
											>{acceptanceCount(acceptance)}</span
										>{/if}</span
								>
							{/if}
							{#if projectTeam && deployBrief}
								<span
									class="hud-chip"
									data-hud="deploy"
									data-tone={deployBrief.status === 'succeeded' ? 'ok' : deployBrief.status === 'failed' ? 'bad' : 'busy'}
									><span class="hud-key">部署</span>{deployBrief.status === 'succeeded'
										? '已推送部署'
										: deployBrief.status === 'failed'
											? '失败'
											: deployBrief.status === 'running'
												? '进行中…'
												: deployBrief.quota_hold
													? '额度受限'
													: deployBrief.status === 'interrupted'
														? '已中断'
														: heldRelease
															? '被扣下'
															: '未开始'}</span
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
						{#if heldRelease}
							<div class="accept" data-workbench-release>
								<ReleaseDecision {teamId} release={heldRelease} canFill={!busy && leadChange?.status !== 'thinking'} on:changed={restart} />
							</div>
						{/if}
						{#if conclusionBrief?.status === 'ready' && acceptance}
							<div
								class="accept"
								data-acceptance={acceptance.status === 'ready' ? acceptance.verdict : acceptance.status}
							>
								{#if acceptance.status === 'checking'}
									<span class="tm-shimmer">负责人在对照目标验收…</span>
								{:else if acceptance.status === 'failed'}
									<p class="accept-line" title={acceptance.error ?? ''}>
										<b>负责人没能完成逐项验收</b>{#if acceptance.error}<span> · {acceptance.error}</span>{/if}
									</p>
								{:else if acceptance.verdict === 'met' && !acceptance.items?.length}
									<p class="accept-line" title={acceptance.summary ?? ''}>
										<b>负责人验收：目标已达成</b>{#if acceptance.summary}<span> · {acceptance.summary}</span>{/if}
									</p>
								{:else}
									<button
										type="button"
										class="accept-line accept-toggle"
										aria-expanded={acceptShown}
										on:click={() => (acceptOpen = !acceptShown)}
										data-acceptance-toggle
									>
										<b>负责人验收：{acceptance.verdict === 'met'
												? '目标已达成'
												: acceptance.verdict === 'unmet'
													? '目标没有达成'
													: '部分达成'}</b
										>{#if acceptance.summary}<span class="accept-sum"> · {acceptance.summary}</span>{/if}
										<svg class="accept-caret" viewBox="0 0 12 12" aria-hidden="true"><path d="m3.5 4.75 2.5 2.5 2.5-2.5" /></svg>
									</button>
									{#if acceptShown}
										<div class="accept-more">
											{#if acceptance.items?.length}
												<AcceptanceReport {teamId} {acceptance} />
											{:else}
												{#if acceptance.summary}<p class="accept-full">{acceptance.summary}</p>{/if}
												<ul class="gap-list">
													{#each acceptance.gaps ?? [] as gap}
														<li class="gap-item"><b>{gap.title}</b>{gap.detail ? `：${gap.detail}` : ''}</li>
													{/each}
												</ul>
											{/if}
											<div class="accept-actions">
												{#if acceptance.gaps?.length && !heldRelease?.gaps?.length}
													<button
														type="button"
														class="tm-btn-ghost accept-fill"
														disabled={busy || leadChange?.status === 'thinking'}
														on:click={fillGaps}
														data-fill-gaps>让团队补上</button
													>
													<span class="accept-fill-hint" data-fill-gaps-hint
														>只补{gapsToFill(acceptance.gaps).map((g) => `「${g.title}」`).join('、')}，点一下就加任务开做</span
													>
												{/if}
											</div>
										</div>
									{/if}
								{/if}
							</div>
						{/if}
						{#if archive}
							<p class="archive-line" title={vaultArchiveText(archive)} data-vault-archive={archive.status} role="status">
								<span>{vaultArchiveText(archive)}</span>
							</p>
						{/if}
					</section>
				{/if}

				{#if raids && fighting && !$fightFolded}
					{#await import('$lib/components/orbit/RaidStrip.svelte') then { default: RaidStrip }}
						<RaidStrip
							{...raidProps}
							big
							{activity}
							{needs}
							onNeed={(id, kind) => void onNeed(new CustomEvent('need', { detail: { id, kind } }))}
							startedAt={team.approved_at}
						/>
					{:catch}<!-- an old page after an update -->{/await}
				{/if}

				<!-- the view and the time: what the deck below shows, live or at a moment of the replay -->
				<div class="deck-toolbar dk-panel" data-deck-toolbar>
					<div class="tm-segment deck-views" role="tablist" aria-label="协作台视图">
						{#each VIEWS.filter((v) => (v.id !== 'changes' || projectTeam) && (v.id !== 'log' || !split)) as v (v.id)}
							<button
								type="button"
								role="tab"
								aria-selected={view === v.id}
								class="deck-view"
								on:click={() => (view = v.id)}
								data-view-tab={v.id}
							>
								<svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
									<path d={v.icon} stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
								</svg>
								<span>{v.label}</span>
								{#if v.id === 'conclusion' && conclusionBrief?.status === 'ready' && view !== 'conclusion'}
									<span class="deck-view-dot" aria-label="结论已就绪" />
								{:else if v.id === 'changes' && view !== 'changes' && (deployBrief?.status === 'running' || deployBrief?.status === 'failed')}
									<span class="deck-view-dot" data-tone={deployBrief.status} aria-label="部署状态" />
								{/if}
							</button>
						{/each}
					</div>
					<div class="deck-replay">
						<ReplayBar {events} index={replayIndex} bare on:seek={(e) => seek(e.detail)} />
					</div>
				</div>

				{#if view === 'track' || view === 'log'}
					<!-- 进度: the mission track and the log — side by side on a wide deck, a segment each otherwise -->
					<div
						class="orbit"
						data-split={split || undefined}
						data-size={deckWidth >= 1200 ? 'l' : deckWidth >= 1040 ? 'm' : undefined}
						data-workbench-orbit
					>
						{#if split || view === 'track'}
							<div class="orbit-track">
								{#if raids && !(fighting && !$fightFolded)}
									{#await import('$lib/components/orbit/RaidStrip.svelte') then { default: RaidStrip }}
										<RaidStrip {...raidProps} live={fighting} />
									{:catch}<!-- an old page after an update -->{/await}
								{/if}
								<MissionTrack
									{tasks}
									{states}
									layers={team.plan?.layers ?? null}
									members={planMembers}
									lead={{ name: lead.name, status: lead.status, model: lead.model, now: lead.now }}
									leadPicked={memberFilter === LEAD_LANE_ID}
									selected={taskFilter}
									stage={replay ? null : (stage ?? live?.team.stage ?? null)}
									conclusion={conclusionBrief ?? null}
									deploy={deployBrief}
									strategy={workStrategy}
									ships={ships && !replay}
									{phase}
									{stopped}
									{activity}
									{needs}
									{replay}
									motion={trackMotion}
									bind:follow={autoFollow}
									{pulse}
									endText={tookSeconds !== null ? `${tookLabel} ${elapsed(tookSeconds)}` : ''}
									on:select={(e) => pickTask(e.detail)}
									on:inspect={(e) => selectTask(e.detail)}
									on:lead={pickLead}
									on:need={onNeed}
								/>
							</div>
						{/if}
						{#if split || view === 'log'}
							<div class="orbit-log dk-panel" data-sc-kind="team">
								<NarrativeFeed
									{teamId}
									items={narrativeItems}
									members={planMembers}
									{stages}
									{states}
									{memberFilter}
									{taskFilter}
									taskLabel={taskFilterLabel}
									leadName={lead.name}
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
										taskFilter = null;
									}}
									on:changed={restart}
								>
									<svelte:fragment slot="foot">
										{#if running && !replay && !stopped && team.status === 'running'}
											<div class="orbit-desk" data-lead-desk-slot>
												{#if finished && !deskOpen && !['thinking', 'ready', 'answered', 'failed'].includes(leadChange?.status ?? '')}
													<button type="button" class="orbit-talk" on:click={() => (deskOpen = true)} data-lead-desk-open
														><i aria-hidden="true" />还要补什么？对负责人说<span aria-hidden="true">→</span></button
													>
												{:else}
													<LeadDesk {teamId} change={leadChange} {phase} on:changed={restart} />
												{/if}
											</div>
										{/if}
									</svelte:fragment>
								</NarrativeFeed>
							</div>
						{/if}
					</div>
				{:else if view === 'conclusion'}
					<div class="mx-auto flex w-full max-w-4xl flex-col gap-3">
						{#if recap}<WorkRunRecap {recap} />{/if}
						<div class="dk-panel p-4 sm:p-5">
							<ConclusionView
								{teamId}
								title={team.title}
								{phase}
								brief={conclusionBrief}
								progress={{ done: counts.done, total: counts.total }}
								chatId={team.chat_id}
								vaultMode={team.vault_mode}
								outputs={team.outputs}
								{stage}
								archiveLine={!(phase === 'completed' && !replay)}
							/>
						</div>
						{#if running && !replay && !stopped && team.status === 'running'}
							<LeadDesk {teamId} change={leadChange} {phase} on:changed={restart} />
						{/if}
					</div>
				{:else if view === 'changes'}
					<div class="mx-auto w-full max-w-4xl">
						<ChangesView {teamId} {phase} strategy={workStrategy} onRework={toLead} />
					</div>
				{/if}

				<!-- the details of a task or a member: a drawer over the log; the track stays in view -->
				{#if selectedTask || selectedMember}
					<div
						class="inspector-backdrop fixed inset-0 z-40 flex justify-end"
						role="presentation"
						on:click|self={closeDetails}
						data-inspector-drawer
					>
						<div
							class="inspector-panel tm-card tm-scroll h-full w-full max-w-[440px] overflow-y-auto rounded-none p-4 shadow-2xl sm:rounded-l-2xl"
							role="dialog"
							aria-label="任务与成员详情"
							id="team-inspector"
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
								on:close={closeDetails}
								on:task={(e) => selectTask(e.detail)}
								on:changed={restart}
								on:quota={() => {
									closeDetails();
									showQuota();
								}}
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
	message="将停止新任务派发，并请求结束正在执行的成员；无法确认的运行会单独列出。已完成的产出保留。停下后不会自己恢复，想继续时点「接着做」，从没做完的任务接着跑。"
	confirmLabel="停止执行"
	on:confirm={stopAll}
/>

<style>
	/* the view switch and the replay: one bar, kept in reach while the deck scrolls */
	.deck-toolbar {
		position: sticky;
		top: 0;
		z-index: 20;
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.75rem;
		padding: 0.35rem 0.9rem 0.35rem 0.5rem;
		border-radius: 12px;
	}
	.deck-views {
		flex: none;
		padding: 2px;
	}
	.deck-view {
		position: relative;
		display: inline-flex !important;
		align-items: center;
		gap: 0.35rem;
		padding: 0.28rem 0.7rem !important;
		font-size: 12.5px !important;
	}
	.deck-view-dot {
		position: absolute;
		top: 4px;
		right: 4px;
		width: 6px;
		height: 6px;
		border-radius: 9999px;
		background: hsl(var(--sc-hue));
	}
	.deck-view-dot[data-tone='failed'] {
		background: hsl(var(--tm-bad));
	}
	.deck-replay {
		min-width: 0;
		flex: 1 1 18rem;
	}
	@media (hover: none) and (pointer: coarse) {
		.deck-view {
			min-height: 38px;
		}
	}
	@media (max-width: 599px) {
		.deck-views {
			display: flex;
			width: 100%;
		}
		.deck-view {
			flex: 1;
			justify-content: center;
			padding-inline: 0.3rem !important;
		}
	}

	/* 进度: the track and the log. Wide: side by side, each scrolling in its own panel and together as
	   tall as the window; narrow: one at a time (the segment), the track as long as it is */
	.orbit {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.75rem;
	}
	.orbit[data-split] {
		display: grid;
		grid-template-columns: 360px minmax(0, 1fr);
		/* as tall as the window under the head and the (sticky) bar: scrolled to the end, the panels'
		   heads sit right under the bar, never beneath it */
		height: calc(100dvh - 11.5rem);
		min-height: 500px;
	}
	.orbit[data-split][data-size='m'] {
		grid-template-columns: 400px minmax(0, 1fr);
	}
	.orbit[data-split][data-size='l'] {
		grid-template-columns: 440px minmax(0, 1fr);
	}
	.orbit-track {
		min-width: 0;
		min-height: 0;
	}
	.orbit[data-split] .orbit-track {
		display: flex;
		flex-direction: column;
	}
	.orbit[data-split] .orbit-track :global(.mt) {
		flex: 1;
		min-height: 0;
	}
	.orbit:not([data-split]) .orbit-track :global(.mt-scroll) {
		overflow: visible;
	}
	.orbit-log {
		display: flex;
		min-width: 0;
		min-height: 0;
		flex-direction: column;
		overflow: hidden;
	}
	.orbit:not([data-split]) .orbit-log {
		height: calc(100dvh - 9.5rem);
		min-height: 420px;
	}
	.orbit-desk {
		flex: none;
		border-top: 1px solid hsl(var(--tm-line));
		padding: 0.5rem 0.6rem;
	}
	.orbit-talk {
		display: flex;
		width: 100%;
		min-height: 34px;
		align-items: center;
		gap: 0.5rem;
		border-radius: 9px;
		padding: 0 0.5rem;
		font-size: 12.5px;
		font-weight: 500;
		color: hsl(var(--tm-ink) / 0.74);
		transition:
			color 0.15s ease,
			background 0.15s ease;
	}
	.orbit-talk:hover {
		color: hsl(var(--tm-ink));
		background: hsl(var(--tm-line));
	}
	.orbit-talk:focus-visible {
		outline: 2px solid hsl(var(--sc-hue) / 0.6);
		outline-offset: 1px;
	}
	.orbit-talk > i {
		width: 6px;
		height: 6px;
		border-radius: 9999px;
		background: hsl(var(--sc-hue));
	}
	@media (hover: none) and (pointer: coarse) {
		.orbit-talk {
			min-height: 40px;
		}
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

	/* how it ended: two lines, then the check and the archive one line each */
	.done-banner {
		display: flex;
		flex-direction: column;
		gap: 0.55rem;
		overflow: hidden;
		padding: 0.7rem 0.9rem 0.75rem;
	}
	.done-top {
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 0.75rem;
	}
	.done-says {
		display: flex;
		min-width: 0;
		flex: 1 1 12rem;
		flex-direction: column;
		gap: 0.1rem;
	}
	.done-title {
		font-size: 13.5px;
		font-weight: 650;
		color: hsl(var(--tm-ink));
	}
	.done-sub {
		font-size: 12px;
		color: hsl(var(--tm-muted));
	}
	.done-acts {
		display: flex;
		flex: none;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
		margin-left: auto;
	}
	.done-acts [data-tone='succeeded'] {
		color: hsl(158 64% 30%);
		border-color: hsl(var(--tm-ok) / 0.45);
	}
	.done-acts [data-tone='failed'] {
		color: hsl(var(--tm-bad));
		border-color: hsl(var(--tm-bad) / 0.45);
	}
	:global(.dark) .done-acts [data-tone='succeeded'] {
		color: hsl(var(--tm-ok));
	}
	.hud-chips {
		display: flex;
		min-width: 0;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem;
	}
	.accept {
		min-width: 0;
		border-top: 1px solid hsl(var(--tm-line));
		padding-top: 0.5rem;
		font-size: 12px;
		color: hsl(var(--tm-ink) / 0.84);
	}
	.accept-line {
		display: flex;
		width: 100%;
		min-width: 0;
		align-items: center;
		gap: 0.15rem;
		margin: 0;
		text-align: left;
		white-space: nowrap;
	}
	.accept-line > b {
		flex: none;
		font-weight: 600;
	}
	.accept-line > span {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		color: hsl(var(--tm-muted));
	}
	.accept:is([data-acceptance='partial'], [data-acceptance='unmet']) .accept-line > b {
		color: hsl(32 88% 32%);
	}
	:global(.dark) .accept:is([data-acceptance='partial'], [data-acceptance='unmet']) .accept-line > b {
		color: hsl(var(--tm-warn));
	}
	.accept[data-acceptance='unmet'] .accept-line > b,
	:global(.dark) .accept[data-acceptance='unmet'] .accept-line > b {
		color: hsl(var(--tm-bad));
	}
	.accept-toggle {
		border-radius: 6px;
		cursor: pointer;
	}
	.accept-toggle:focus-visible {
		outline: 2px solid hsl(var(--sc-hue) / 0.6);
		outline-offset: 2px;
	}
	.accept-caret {
		flex: none;
		width: 12px;
		height: 12px;
		margin-left: auto;
		fill: none;
		stroke: hsl(var(--tm-muted));
		stroke-width: 1.4;
		stroke-linecap: round;
		stroke-linejoin: round;
		transition: transform 0.2s ease;
	}
	.accept-toggle[aria-expanded='true'] .accept-caret {
		transform: rotate(180deg);
	}
	.accept-more {
		display: flex;
		flex-direction: column;
		gap: 0.45rem;
		margin-top: 0.45rem;
		border-radius: 9px;
		padding: 0.55rem 0.7rem;
		background: hsl(var(--tm-warn) / 0.07);
		box-shadow: inset 2px 0 0 hsl(var(--tm-warn));
	}
	.accept[data-acceptance='unmet'] .accept-more {
		background: hsl(var(--tm-bad) / 0.06);
		box-shadow: inset 2px 0 0 hsl(var(--tm-bad));
	}
	.accept[data-acceptance='met'] .accept-more {
		background: hsl(var(--tm-ok) / 0.06);
		box-shadow: inset 2px 0 0 hsl(var(--tm-ok));
	}
	.accept-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.6rem;
	}
	.accept-fill-hint {
		min-width: 0;
		flex: 1 1 14rem;
		color: hsl(var(--tm-muted));
	}
	.accept-actions:empty {
		display: none;
	}
	.accept-full {
		margin: 0;
		line-height: 1.6;
	}
	.gap-list {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		margin: 0;
		padding: 0;
		list-style: none;
		line-height: 1.6;
	}
	.gap-item {
		position: relative;
		padding-left: 0.9rem;
		overflow-wrap: anywhere;
	}
	.gap-item > b {
		font-weight: 600;
		color: hsl(var(--tm-ink));
	}
	.gap-item::before {
		content: '';
		position: absolute;
		left: 0.1rem;
		top: 0.55em;
		width: 6px;
		height: 6px;
		transform: rotate(45deg);
		border-radius: 1px;
		background: hsl(var(--tm-warn));
	}
	.accept-fill {
		align-self: flex-start;
	}
	@media (max-width: 639px) {
		.accept-fill {
			align-self: stretch;
			justify-content: center;
			min-height: 40px;
		}
		.done-acts {
			width: 100%;
			margin-left: 0;
		}
		.done-acts > * {
			flex: 1;
			justify-content: center;
		}
	}
	.archive-line {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.45rem;
		margin: 0;
		font-size: 12px;
		color: hsl(var(--tm-ink) / 0.74);
	}
	.archive-line::before {
		content: '';
		flex: none;
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: hsl(var(--tm-violet));
	}
	.archive-line > span {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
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
		background: color-mix(in srgb, var(--chip) 9%, transparent);
	}
	.hud-chip::before {
		content: '';
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--chip);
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
		background: conic-gradient(from 210deg, var(--halo-ion), var(--halo-violet), var(--halo-solar), var(--halo-ion));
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

	/* the details drawer: a faint veil, no blur, so the track beside it stays readable */
	.inspector-backdrop {
		background: hsl(228 30% 10% / 0.12);
	}
	:global(.dark) .inspector-backdrop {
		background: hsl(0 0% 0% / 0.32);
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
		.hud-chip[data-tone='busy']::before {
			animation: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.ghost,
		.inspector-panel,
		.check::before {
			animation: none;
		}
		.check path {
			animation: none;
			stroke-dashoffset: 0;
		}
	}
</style>
