<script lang="ts">
	import { afterUpdate, onDestroy, onMount, tick } from 'svelte';
	import { goto } from '$app/navigation';
	import { slide } from 'svelte/transition';
	import { toast } from 'svelte-sonner';

	import './teams.css';
	import { chatListRefreshRevision, mobile, showSidebar, user } from '$lib/stores';
	import {
		checkRunners,
		createTeam,
		deleteTeam,
		getQuotaHolds,
		getTeam,
		getTeamsMeta,
		listTeams,
		type QuotaHold,
		type Team,
		type TeamPage,
		type TeamVaultMode,
		type TeamsMeta,
		type TeamWorkflow,
		type WorkPreset
	} from '$lib/apis/teams';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import SubmitShortcutHint from '$lib/components/common/SubmitShortcutHint.svelte';
	import MenuLines from '$lib/components/icons/MenuLines.svelte';
	import ModeDock from '$lib/components/scifi/ModeDock.svelte';
	import { clearModeDraft, setModeDraft } from '$lib/components/scifi/mode-relay';
	import { warp } from '$lib/components/scifi/scifi';
	import { createGroup } from '$lib/apis/team-groups';
	import RunnerStatus from './RunnerStatus.svelte';
	import GroupList from './group/GroupList.svelte';
	import GroupPicker from './group/GroupPicker.svelte';
	import QuotaDecision from './QuotaDecision.svelte';
	import StatusChip from './StatusChip.svelte';
	import TeamAvatar from './TeamAvatar.svelte';
	import { uploadErrorText, uploadFileReliably } from '$lib/utils/reliable-upload';
	import UploadProgress from '$lib/components/common/UploadProgress.svelte';
	import { listLibrary } from '$lib/apis/assistant-library';
	import { goalWithBackground, originLabel, takeHandoff, type HandoffOrigin } from '$lib/utils/handoff';
	import HandoffBack from '$lib/components/common/HandoffBack.svelte';
	import LoadMore from '$lib/components/common/LoadMore.svelte';
	import { appendPage, cursorAfter, mergeHead } from '$lib/utils/paged';
	import { now } from './clock';
	import { teamRelease } from './live';
	import { etaSentence, formatEta, listTitle, PHASE_LABEL, runnerLabel } from './model';
	import StarcoreEmpty from '$lib/components/scifi/StarcoreEmpty.svelte';
	import { getHermesWorkConfig } from '$lib/apis/hermes';
	import { workDraftFrom, workProfileOf } from '$lib/utils/hermes-routing';
	import CrewStack from './deck/CrewStack.svelte';
	import EngineMark from './deck/EngineMark.svelte';
	import PipelineStrip from './deck/PipelineStrip.svelte';
	import {
		freePipeline,
		previewPipeline,
		strategyOf,
		strategySummary,
		uniqueEngines,
		workPipeline,
		workPreviewOf,
		type PipeNode,
		type WorkProfileLike
	} from './deck/deck';
	import StrategyLine from './deck/StrategyLine.svelte';
	import { dayGroups, rowFacts } from './deck/listing';
	import { launchSummary, readLaunch, saveLaunch, startersFrom, type DeliveryPolicy, type Starter } from './launch';

	// Stages a list row describes in words (what happens now, how long is left) instead of its facts.
	const LIST_STAGES = new Set([
		'planning',
		'approval',
		'starting',
		'running',
		'attention',
		'paused',
		'concluding',
		'illustrating',
		'checking',
		'archiving',
		'deploying'
	]);

	/** Your collaboration tasks (only yours) and a box to start a new one. */
	// the history a page at a time (newest first); filters, their counts and the search on the server
	const PAGE = 30;
	let teams: Team[] = [];
	let more = false;
	let loadingMore = false;
	let serverCounts: TeamPage['counts'] = null;
	let searched = '';
	let filtered: Filter = 'all';
	let searchTimer: ReturnType<typeof setTimeout> | null = null;
	// the teams of the chat this page was opened from (a handful, read on their own)
	let chatTeams: Team[] = [];
	let loaded = false;
	let error = '';
	let goal = '';
	let creating = false;
	let chatId: string | null = null;
	let meta: TeamsMeta | null = null;
	let metaError = '';
	// The server refuses 协作台 to an account without a Hermes model (403): say so before anything is
	// written, and keep 提交 off, rather than letting the error surface only after submitting.
	let noHermes = false;
	let checking = false;
	let leadModel = '';
	// Where the team works: "" = the project the goal names (if any), "none" = a fresh directory,
	// a path = that git repository (the team gets its own branch there).
	let project = '';
	// 「多个仓库」: one goal over the picked repositories (跨项目协作), each a team of its own
	const MANY = 'many';
	$: many = project === MANY;
	let repos: string[] = [];
	let maxParallel = 3;
	let autoRelease = false;
	// 跨项目协作 above the list, and the ones a search finds: each reads its own pages
	let groupList: GroupList | null = null;
	let foundGroups: GroupList | null = null;
	let groupsGoing = false;
	let deliveryPolicy: DeliveryPolicy = 'auto';
	// Collaboration workflow preset: free-form lead planning vs unified /work.
	let workflow: TeamWorkflow = 'auto';
	let workPreset: WorkPreset = '';
	let vaultMode: TeamVaultMode = 'legacy';
	// Optional explicit runner overrides per engine family (empty = auto family order).
	let claudePref = '';
	let agyPref = '';
	$: runnerPrefs = {
		...(claudePref ? { claude: claudePref } : {}),
		...(agyPref ? { agy: agyPref } : {})
	};
	$: claudeFamily = meta?.registry?.families?.claude ?? ['officlaude', 'cchclaude', 'anyclaude', 'reclaude'];
	$: agyFamily = meta?.registry?.families?.agy ?? ['offiagy', 'agy'];

	const WORKFLOW_MODES: {
		id: TeamWorkflow;
		title: string;
		badge: string;
		tone: 'blue' | 'cyan' | 'violet' | 'amber';
		flow: string;
		hint: string;
	}[] = [
		{
			id: 'auto',
			title: '自由协作',
			badge: '默认',
			tone: 'blue',
			flow: '负责人智能拆解 · 多代理协作',
			hint: '通用任务；若改仓库代码按交付选择执行（仍先确认计划）'
		},
		{
			id: 'work',
			title: '工作流',
			badge: '/work · 含多模型',
			tone: 'amber',
			flow: '规划 → 开发 → 审阅 · 可切深度多模型',
			hint: '直接开始 · 复用设置执行器链 · 支持默认 / 深度多模型 / 快速三档'
		}
	];

	// 流程预览: the steps the picked mode runs — 自由协作's stages, or the /work preset as configured
	// in 设置 → Hermes 模型 (read once, when 工作流 is first picked; admins only — without it the
	// preset's description stands in, never a made-up chain).
	let workConfig: ReturnType<typeof workDraftFrom> | null = null;
	let workConfigState: '' | 'loading' | 'ready' | 'error' = '';
	// the whole response: a newer Hermes resolves each profile itself (preview), the same `build`
	// that plans the team — what it draws is what will run
	let workRaw: unknown = null;
	$: workPreview = workflow === 'work' ? workPreviewOf(workRaw, workPreset || 'default') : null;
	$: previewStrategy = workPreview ? strategyOf({ strategy: workPreview }) : null;
	const loadWorkConfig = async () => {
		if (workConfigState) return;
		workConfigState = 'loading';
		try {
			const raw = await getHermesWorkConfig(localStorage.token);
			workRaw = raw;
			workConfig = workDraftFrom(raw);
			workConfigState = 'ready';
		} catch {
			workConfigState = 'error';
		}
	};
	$: if (workflow === 'work') void loadWorkConfig();
	$: flowNodes = ((): PipeNode[] => {
		if (workflow !== 'work') return freePipeline({ autoStart });
		const served = previewPipeline(workPreview, runnerPrefs);
		if (served) return served;
		if (!workConfig) return [];
		const profile = workProfileOf(workConfig, workPreset || 'default') as unknown as WorkProfileLike;
		return workPipeline(profile, runnerPrefs);
	})();

	const WORK_PRESET_OPTIONS: { id: WorkPreset; label: string; hint: string }[] = [
		{ id: '', label: '默认设置', hint: '按「设置 → Hermes 模型」中「默认工作流」配置执行' },
		{
			id: 'deep',
			label: '深度多模型',
			hint: '按「设置 → Hermes 模型」中「深度多模型」配置执行（默认含双方案拍板、UI 互审、前后端分拆与交付前独立审查）'
		},
		{
			id: 'fast',
			label: '快速精简',
			hint: '按「设置 → Hermes 模型」中「快速精简」配置执行（默认 3 步直达）'
		}
	];

	// 「直接开始」: the plan starts as soon as it is ready (remembered on this device).
	const AUTO_START_KEY = 'halo.teams.autoStart';
	let autoStart = false;
	const toggleAutoStart = () => {
		autoStart = !autoStart;
		try {
			localStorage.setItem(AUTO_START_KEY, autoStart ? '1' : '0');
		} catch {
			// storage unavailable: the choice holds for this page only
		}
	};
	let showRunners = false;
	type Filter = 'all' | 'active' | 'review' | 'done' | 'ended';
	let filter: Filter = 'all';
	let query = '';
	let composer: HTMLTextAreaElement;
	let pendingDelete: Team | null = null;
	let showDelete = false;
	let refreshTimer: ReturnType<typeof setInterval> | null = null;

	// The lead follows Hermes' default model unless this team picks another configured one.
	$: defaultModel = meta?.lead_model?.choices?.[0] ?? meta?.lead_model?.model ?? '';
	$: modelChoices = (meta?.lead_model?.choices ?? []).filter((m) => m !== defaultModel);
	$: runners = meta?.registry?.runners ?? [];
	$: runnersUp = runners.filter((r) => r.available).length;


	const statusOf = (t: Team) => (t.status === 'running' ? (t.phase ?? 'running') : t.status);
	// the one colour a row's ring takes (one state, one colour)
	const toneOfRow = (s: string): 'run' | 'user' | 'fail' | 'wait' | 'done' | 'stop' =>
		s === 'attention' || s === 'plan_ready'
			? 'user'
			: s === 'plan_failed' || s === 'start_failed'
				? 'fail'
				: s === 'paused'
					? 'wait'
					: s === 'completed'
						? 'done'
						: s === 'stopped' || s === 'cancelled'
							? 'stop'
							: 'run';
	const RING = 2 * Math.PI * 14;
	const chipOf = (s: string) =>
		({
			planning: 'running',
			plan_ready: 'waiting_user',
			plan_failed: 'failed',
			starting: 'queued',
			start_failed: 'failed',
			cancelled: 'stopped',
			running: 'running',
			attention: 'waiting_user',
			paused: 'paused',
			stopped: 'stopped',
			completed: 'done'
		})[s] ?? 'queued';
	/** Finished, but its release waits for you: the row says that, not 「已完成」. */
	const releaseChip = (t: Team) => teamRelease(t)?.label ?? '';
	/** A team stopped on a spent quota says that instead of its phase (等你决定 before 等待恢复). */
	const quotaChip = (t: Team): 'quota_ask' | 'quota_wait' | null => {
		const q = t.status === 'running' && t.phase !== 'stopped' ? t.progress?.quota : null;
		return q?.ask ? 'quota_ask' : q?.waiting ? 'quota_wait' : null;
	};
	const atWork = (s: string) => !['plan_ready', 'completed', 'cancelled', 'plan_failed', 'start_failed', 'stopped'].includes(s);
	/** 等你处理: it stands still until you say something (models/agent_teams.py waits_for_user). */
	const waitsForYou = (t: Team): boolean => {
		const s = statusOf(t);
		if (s === 'plan_ready') return true;
		if (t.status !== 'running' || s === 'stopped') return false;
		if (t.progress?.quota?.ask) return true;
		return s === 'completed' ? !!t.progress?.release : s === 'attention' || !!t.progress?.attention;
	};
	const bucketOf = (t: Team): Filter => {
		const s = statusOf(t);
		if (waitsForYou(t)) return 'review';
		if (s === 'completed') return 'done';
		if (['cancelled', 'plan_failed', 'start_failed', 'stopped'].includes(s)) return 'ended';
		return 'active';
	};

	const FILTERS: { value: Filter; label: string }[] = [
		{ value: 'all', label: '全部' },
		{ value: 'active', label: '进行中' },
		{ value: 'review', label: '等你处理' },
		{ value: 'done', label: '已完成' },
		{ value: 'ended', label: '已结束' }
	];
	$: counts = (serverCounts ?? { all: teams.length }) as Record<string, number>;
	// what waits for you comes first, as long as something does
	$: filters = counts.review ? [FILTERS[2], ...FILTERS.filter((f) => f.value !== 'review')] : FILTERS;
	// a team that moved to another filter leaves this one at the next refresh
	$: shown = teams;
	$: activeCount = counts.active ?? 0;
	// A team that just finished is still moving while the lead writes and checks its result.
	$: settling = teams.some(
		(t) =>
			t.stage &&
			['concluding', 'illustrating', 'checking', 'archiving', 'deploying'].includes(t.stage.key)
	);

	// 快速开始: from the user's own history (the first page of it) and repositories
	let recent: Team[] = [];
	$: starters = startersFrom(recent, meta?.projects ?? []);
	const useStarter = async (starter: Starter) => {
		if (starter.team) return again(starter.team);
		goal = starter.text;
		if (starter.project) project = starter.project;
		await tick();
		resize();
		composer?.focus();
	};

	// every setting in one line under the box; the panel is a tap away
	let showSettings = false;
	let restored = false;
	$: settingsLine = launchSummary({
		workflow, workPreset, deliveryPolicy, autoStart, autoRelease, leadModel, vaultMode,
		project: project === '' || project === 'none' ? project : (meta?.projects?.find((p) => p.path === project)?.name ?? project),
		repos: many ? repos.length : null,
		engines: Object.values(runnerPrefs).map(runnerLabel)
	});
	$: if (restored)
		saveLaunch(typeof localStorage === 'undefined' ? null : localStorage, { workflow, workPreset, deliveryPolicy, leadModel }, $user?.id);
	// a remembered lead that Hermes no longer has, or that is its default by now: follow the default
	$: if (leadModel && meta?.lead_model?.choices?.length && !modelChoices.includes(leadModel)) leadModel = '';
	let listSection: HTMLElement;
	const showWaiting = () => {
		filter = 'review';
		listSection?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	};

	const resize = () => {
		if (!composer) return;
		composer.style.height = 'auto';
		composer.style.height = `${Math.min(composer.scrollHeight, 320)}px`;
	};

	const keyOf = (t: Team): [number, string] => [t.updated_at, t.id];
	const bucketParam = (f: Filter) => (f === 'all' ? null : f);
	const loadChatTeams = async () => {
		if (!chatId) return;
		try {
			chatTeams = (await listTeams(localStorage.token, { chatId })).teams;
		} catch {
			// the panel is a shortcut; the list below has them too
		}
	};
	const loadMore = async () => {
		const last = teams[teams.length - 1];
		if (loadingMore || !more || !last) return;
		loadingMore = true;
		const q = searched;
		const f = filtered;
		try {
			const page = await listTeams(localStorage.token, {
				limit: PAGE,
				q,
				bucket: bucketParam(f),
				before: cursorAfter(keyOf(last))
			});
			if (q !== searched || f !== filtered) return;
			teams = appendPage(teams, page.teams, (t) => t.id);
			more = !!page.next;
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			loadingMore = false;
		}
	};
	// a filter at once, a search a moment after typing: both over the whole history
	$: if (filter !== filtered) {
		filtered = filter;
		load(true);
	}
	$: if (query.trim() !== searched) {
		if (searchTimer) clearTimeout(searchTimer);
		const wanted = query.trim();
		searchTimer = setTimeout(() => {
			searched = wanted;
			load(true);
		}, 300);
	}

	// the first page: afresh (a new filter or search), or folded into the pages already read
	// 额度受限: read only while a team in the list says it stopped on one
	let quotaHolds: QuotaHold[] = [];
	const loadHolds = async () => {
		if (!teams.some((t) => quotaChip(t))) {
			quotaHolds = [];
			return;
		}
		try {
			quotaHolds = (await getQuotaHolds(localStorage.token)).holds;
		} catch {
			// each team's own page has them too
		}
	};
	const load = async (afresh = false) => {
		const q = searched;
		const f = filtered;
		void loadChatTeams();
		if (loaded && !afresh) for (const list of [groupList, foundGroups]) void list?.load();
		try {
			const page = await listTeams(localStorage.token, { limit: PAGE, q, bucket: bucketParam(f) });
			if (q !== searched || f !== filtered) return;
			if (afresh || !loaded) {
				teams = page.teams;
				more = !!page.next;
			} else {
				({ items: teams, more } = mergeHead(teams, page.teams, !!page.next, more, (t) => t.id, keyOf));
			}
			if (f === 'all' && !q) recent = page.teams;
			if (page.counts) serverCounts = page.counts;
			error = '';
			void loadHolds();
		} catch (e) {
			error = `${e?.message ?? e}`;
		} finally {
			loaded = true;
		}
	};

	const loadMeta = async () => {
		try {
			meta = await getTeamsMeta(localStorage.token);
			metaError = '';
			noHermes = false;
		} catch (e) {
			metaError = `${e?.message ?? e}`;
			noHermes = (e as { status?: number })?.status === 403;
		}
	};

	const recheck = async () => {
		if (checking) return;
		checking = true;
		try {
			const registry = await checkRunners(localStorage.token);
			meta = meta ? { ...meta, registry } : meta;
			if (!meta) await loadMeta();
			metaError = '';
			noHermes = false;
		} catch (e) {
			metaError = `${e?.message ?? e}`;
			noHermes = (e as { status?: number })?.status === 403;
		} finally {
			checking = false;
		}
	};

	// Handed over from a chat or a discussion: the conversation (or conclusion) as background
	// written under the goal, and the way back.
	let background = '';
	let origin: HandoffOrigin | null = null;

	// Files given with the goal (uploaded first, then handed to the team by id).
	let attached: { id: string | null; name: string; size: number; progress?: number; error?: string }[] = [];
	let fileInput: HTMLInputElement;
	$: uploading = attached.some((f) => !f.id && !f.error);
	// the dock takes the goal, its uploaded files and its background to another mode
	afterUpdate(() =>
		setModeDraft('teams', goal, {
			context: background,
			from: origin,
			files: attached.filter((f) => f.id).map((f) => ({ id: f.id!, name: f.name, type: 'file' as const }))
		})
	);
	const ATTACH_MAX = 20;
	const ATTACH_MAX_BYTES = 50 * 1024 * 1024;

	const attach = async (files: FileList | File[] | null) => {
		for (const file of Array.from(files ?? [])) {
			if (attached.length >= ATTACH_MAX) {
				toast.error(`最多带 ${ATTACH_MAX} 个文件`);
				break;
			}
			if (file.size > ATTACH_MAX_BYTES) {
				toast.error(`「${file.name}」超过 50 MB`);
				continue;
			}
			// Same upload as the chat's: a progress ring, resumes after a dropped connection,
			// and a file uploaded before is reused instead of sent again.
			const entry: (typeof attached)[number] = { id: null, name: file.name, size: file.size, progress: 0 };
			attached = [...attached, entry];
			try {
				const { file: res } = await uploadFileReliably(localStorage.token, file, {
					process: false,
					onProgress: ({ percent }) => {
						entry.progress = percent;
						attached = attached;
					}
				});
				entry.id = res?.id ?? null;
				if (!entry.id) throw new Error('上传没有返回文件');
			} catch (e) {
				entry.error = uploadErrorText(e);
				toast.error(`「${file.name}」上传失败：${entry.error}`);
			}
			attached = [...attached];
		}
		if (fileInput) fileInput.value = '';
	};
	const detach = (i: number) => (attached = attached.filter((_, j) => j !== i));

	// 「用于协作」 from the assistant library (/teams?assistant=<ref>): the lead staffs at least one
	// member with it. The name comes from the library (model:<id>) or the templates (builtin:<id>).
	let preferred: { ref: string; name: string; emoji: string } | null = null;
	const loadPreferred = async (ref: string) => {
		if (!/^(model|builtin):.+/.test(ref)) return;
		preferred = { ref, name: '', emoji: '' };
		let found: { name: string; emoji: string } | null = null;
		try {
			if (ref.startsWith('builtin:')) {
				const { default: agents } = await import('$lib/data/agents-zh.json');
				const id = ref.slice('builtin:'.length);
				const hit = (agents as { id: string | number; name: string; emoji?: string }[]).find(
					(a) => String(a.id) === id
				);
				if (hit) found = { name: hit.name, emoji: hit.emoji ?? '' };
			} else {
				const hit = (await listLibrary(localStorage.token)).assistants.find((a) => a.ref === ref);
				if (hit) found = { name: hit.name, emoji: hit.emoji ?? '' };
			}
		} catch {
			// the library could not be read now: keep the pick, the server checks it
			found = { name: ref.replace(/^(model|builtin):/, ''), emoji: '' };
		}
		if (preferred?.ref !== ref) return; // removed (or replaced) meanwhile
		if (found) {
			preferred = { ref, ...found };
		} else {
			preferred = null;
			toast.error('找不到要指定的助手（可能已删除或归档）');
		}
	};

	const createMany = async (text: string) => {
		if (repos.length < 2) return void toast.error('跨项目协作至少选两个仓库');
		if (attached.length) return void toast.error('跨项目协作还不能带附件：先去掉附件，或把内容写进目标');
		creating = true;
		try {
			const group = await createGroup(localStorage.token, {
				goal: text,
				projects: repos,
				max_parallel: maxParallel,
				auto_release: autoRelease,
				workflow: workflow === 'work' ? 'work' : 'auto',
				work_preset: workflow === 'work' ? workPreset : '',
				lead_model: leadModel || null,
				runner_prefs: runnerPrefs,
				vault_mode: vaultMode
			});
			await goto(`/teams/group/${group.id}`);
		} catch (e) {
			toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			creating = false;
		}
	};

	const create = async () => {
		const text = goal.trim() ? goalWithBackground(goal, background, origin) : '';
		if (!text || creating || uploading || noHermes) return;
		if (many) return createMany(text);
		creating = true;
		try {
			const team = await createTeam(
				localStorage.token,
				text,
				chatId,
				leadModel || null,
				project,
				autoStart || workflow === 'work',
				attached.filter((f) => f.id).map((f) => f.id as string),
				preferred ? [preferred.ref] : [],
				false,
				workflow,
				runnerPrefs,
				workflow === 'work' ? workPreset : '',
				vaultMode, deliveryPolicy
			);
			// its chat is in the history from now on (the socket says so too; this covers a lost event)
			chatListRefreshRevision.update((n) => n + 1);
			goto(`/teams/${team.id}`);
		} catch (e) {
			toast.error(`${e?.message ?? e}`);
		} finally {
			creating = false;
		}
	};

	const again = async (team: Team) => {
		goal = team.goal.split('\n\n笔记库里可能相关的笔记（')[0];
		vaultMode = team.vault_mode ?? 'legacy';
		const path = team.project?.path;
		if (path && meta?.projects?.some((p) => p.path === path)) project = path;
		await tick();
		resize();
		composer?.focus();
		composer?.scrollIntoView({ behavior: 'smooth', block: 'center' });
	};

	const askDelete = (team: Team) => {
		pendingDelete = team;
		showDelete = true;
	};
	const confirmDelete = async () => {
		const team = pendingDelete;
		if (!team) return;
		try {
			await deleteTeam(localStorage.token, team.id);
			teams = teams.filter((t) => t.id !== team.id);
			chatTeams = chatTeams.filter((t) => t.id !== team.id);
			if (serverCounts) {
				const b = bucketOf(team);
				serverCounts = { ...serverCounts, all: Math.max(0, serverCounts.all - 1), [b]: Math.max(0, serverCounts[b] - 1) };
			}
			toast.success('已删除');
		} catch (e) {
			toast.error(`${e?.message ?? e}`);
		} finally {
			pendingDelete = null;
		}
	};

	// Teams at work move on their own: refresh the list while any is active and the page is seen.
	const startRefresh = () => {
		if (refreshTimer) return;
		refreshTimer = setInterval(() => {
			if (document.visibilityState === 'visible' && (activeCount > 0 || counts.review || settling || groupsGoing)) load();
		}, 15000);
	};

	onMount(() => {
		warp(520);
		try {
			autoStart = localStorage.getItem(AUTO_START_KEY) === '1';
		} catch {
			autoStart = false;
		}
		({ workflow, workPreset, deliveryPolicy, leadModel } = readLaunch(localStorage, $user?.id));
		restored = true;
		// "发起协作任务" from a chat links here with ?chat=<id> (and an optional ?goal=).
		const params = new URLSearchParams(window.location.search);
		chatId = params.get('chat');
		goal = params.get('goal') ?? '';
		const assistantRef = params.get('assistant');
		if (assistantRef) loadPreferred(assistantRef);
		const incoming = takeHandoff(typeof sessionStorage === 'undefined' ? null : sessionStorage, 'teams', { ownerId: $user?.id ?? '' });
		if (incoming) {
			if (incoming.text) goal = incoming.text;
			origin = incoming.from;
			// a team started from a chat belongs to it: its conclusion comes back there
			if (incoming.from?.kind === 'chat') chatId = incoming.from.id;
			background = incoming.context;
			attached = incoming.files.map((f) => ({ id: f.id, name: f.name, size: 0 }));
		}
		load();
		// 「重新发起」 in 任务中心: a stopped or failed team's goal, to change and send again
		const repeat = params.get('again');
		const ready = loadMeta();
		if (repeat)
			void Promise.all([getTeam(localStorage.token, repeat), ready])
				.then(([{ team }]) => {
					if (!goal.trim()) void again(team);
				})
				.catch((e) => toast.error(`没读到原来的目标：${(e as Error)?.message ?? e}`));
		startRefresh();
		tick().then(resize);
	});
	onDestroy(() => {
		if (refreshTimer) clearInterval(refreshTimer);
		if (searchTimer) clearTimeout(searchTimer);
		clearModeDraft('teams');
	});
</script>

<div
	class="tm-ambient relative flex h-screen max-h-[100dvh] w-full flex-col"
	data-teams-home
	data-teams-ui
	data-sc-kind="team"
>
	<nav class="halo-mode-nav flex flex-nowrap items-center gap-2 px-3 py-2">
		<div class="{$mobile ? '' : 'hidden'} flex flex-none items-center">
			<button
				class="rounded-xl p-1.5 hover:bg-gray-100 dark:hover:bg-gray-850"
				on:click={() => showSidebar.set(!$showSidebar)}
				aria-label="切换侧栏"><MenuLines /></button
			>
		</div>
		<h1 class="sr-only">协作台</h1>
		<ModeDock current="teams" />
		{#if origin}
			<HandoffBack {origin} />
		{:else if chatId}
			<a
				href="/c/{chatId}"
				class="ml-auto rounded-xl px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-100 dark:text-gray-300 dark:hover:bg-gray-850"
				>← 返回对话</a
			>
		{/if}
	</nav>

	<div class="tm-scroll flex-1 overflow-y-auto px-4 pb-16" data-deck-scroll>
		<div class="mx-auto flex max-w-5xl flex-col pt-3 sm:pt-7">
			<!-- one line of who this is, then the box: the first thing to use is the first thing there -->
			<header class="tm-rise mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 px-1">
				<h2 class="tm-display text-lg font-semibold text-gray-900 dark:text-gray-50">把目标交给一支 AI 团队</h2>
				<p class="flex flex-wrap items-baseline gap-x-3 text-xs text-gray-500 dark:text-gray-400" data-teams-figures>
					{#if counts.review}
						<button type="button" class="font-medium text-violet-700 underline-offset-2 hover:underline dark:text-violet-300" on:click={showWaiting} data-teams-waiting
							>等你处理 <b class="tm-num">{counts.review}</b></button
						>
					{/if}
					{#if activeCount}<span>进行中 <b class="tm-num font-semibold">{activeCount}</b></span>{/if}
					<span>共 <b class="tm-num font-semibold">{counts.all ?? teams.length}</b> 个</span>
				</p>
				<span
					class="ml-auto text-2xs text-gray-500 max-sm:hidden dark:text-gray-400"
					title="不在电脑前也行：在 Telegram 给 Hermes 发 /team 目标 即可发起，计划、成员提问和结论都会推送到 Telegram"
					data-teams-tg-hint
				>
					Telegram 里发 <code class="font-mono text-2xs text-cyan-700 dark:text-cyan-300">/team 目标</code> 也行
				</span>
			</header>

			{#if noHermes}
				<p
					class="tm-rise mb-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.07] px-3.5 py-2.5 text-sm leading-6 text-amber-900 dark:text-amber-100"
					style="--i:1"
					role="status"
					data-teams-no-hermes
				>
					{#if $user?.role === 'admin'}
						还没有可用的 Hermes 连接，协作台暂时用不了。到<a
							href="/settings/connections"
							class="mx-0.5 font-medium underline underline-offset-2">设置 → 模型接口</a
						>添加 Hermes 后再来。
					{:else}
						协作台需要管理员为你开通 Hermes，开通前不能提交。
					{/if}
				</p>
			{/if}

			<!-- composer -->
			<form
				class="tm-rise composer tm-card relative flex flex-col"
				style="--i:1"
				on:submit|preventDefault={create}
				on:dragover|preventDefault
				on:drop|preventDefault={(e) => attach(e.dataTransfer?.files ?? null)}
				data-team-composer
				data-scifi-conduit
			>
				<label for="team-goal" class="sr-only">要协作完成的目标</label>
				<textarea
					id="team-goal"
					bind:this={composer}
					bind:value={goal}
					rows="3"
					maxlength="8000"
					class="tm-scroll w-full resize-none bg-transparent px-5 pt-4 pb-2 text-[15px] leading-relaxed text-gray-900 outline-none placeholder:text-gray-400 dark:text-gray-100 dark:placeholder:text-gray-500"
					placeholder="想让团队做什么？目标里点名了项目，就直接在那个项目里做"
					on:input={resize}
					on:paste={(e) => {
						const files = e.clipboardData?.files;
						if (files?.length) {
							e.preventDefault();
							attach(files);
						}
					}}
					on:keydown={(e) => {
						if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
							e.preventDefault();
							create();
						}
					}}
				/>
				{#if chatId}
					<div class="px-5 pb-1 text-xs text-sky-700 dark:text-sky-300">会关联到你刚才的对话</div>
				{/if}
				{#if background}
					<div class="px-4 pb-1.5" data-team-context>
						<span class="pill relative inline-flex max-w-full items-center gap-1.5 rounded-full py-0.5 pr-6 pl-2.5 text-xs" title={background.slice(0, 600)}>
							<svg class="size-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
								><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg
							>
							<span class="truncate">带上{origin ? originLabel(origin) : '之前的对话'}作背景</span>
							<span class="tm-num shrink-0 text-gray-400">{background.length} 字</span>
							<button
								type="button"
								class="absolute right-1 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded-full text-gray-400 hover:bg-gray-500/15 hover:text-gray-700 dark:hover:text-gray-200"
								aria-label="不带背景"
								on:click={() => (background = '')}
								data-team-context-remove>×</button
							>
						</span>
					</div>
				{/if}
				{#if preferred}
					<div class="px-4 pb-1.5" data-team-assistant={preferred.ref}>
						<span
							class="pill relative inline-flex max-w-full items-center gap-1.5 rounded-full py-0.5 pr-6 pl-2.5 text-xs"
							title="负责人会安排至少一位成员用这个助手"
						>
							<span class="shrink-0" aria-hidden="true">{preferred.emoji || '✦'}</span>
							<span class="truncate">指定成员助手：{preferred.name || '读取中…'}</span>
							<button
								type="button"
								class="absolute right-1 top-1/2 grid size-4 -translate-y-1/2 place-items-center rounded-full text-gray-400 hover:bg-gray-500/15 hover:text-gray-700 dark:hover:text-gray-200"
								aria-label="不指定助手"
								on:click={() => (preferred = null)}
								data-team-assistant-remove>×</button
							>
						</span>
					</div>
				{/if}
				{#if attached.length}
					<ul class="flex flex-wrap gap-1.5 px-4 pb-1.5" aria-label="附带的文件" data-team-attachments>
						{#each attached as f, i (f.name + i)}
							<li
								class="pill flex max-w-[16rem] items-center gap-1.5 rounded-full py-0.5 pr-1 pl-2.5 text-xs {f.error
									? '!border-red-400/50 text-red-700 dark:text-red-300'
									: ''}"
								data-attachment-state={f.error ? 'failed' : f.id ? 'ready' : 'uploading'}
							>
								{#if !f.id && !f.error}
									<UploadProgress progress={f.progress} ringClassName="size-3.5" showPercent={false} />
								{/if}
								<span class="min-w-0 truncate" title={f.error ?? f.name}>{f.name}</span>
								{#if !f.id && !f.error}
									<span class="tm-num shrink-0 text-gray-400" data-attachment-progress
										>{(f.progress ?? 0) < 100 ? `${f.progress ?? 0}%` : '处理中'}</span
									>
								{/if}
								<button
									type="button"
									class="grid size-4 shrink-0 place-items-center rounded-full text-gray-400 hover:bg-gray-500/10 hover:text-gray-700 dark:hover:text-gray-200"
									aria-label="去掉 {f.name}"
									on:click={() => detach(i)}>×</button
								>
							</li>
						{/each}
					</ul>
				{/if}
				<button
					type="button"
					class="settings-line mx-3 mb-2 flex min-h-10 items-center gap-2 px-2.5 py-1.5 text-left text-xs text-gray-600 dark:text-gray-300"
					aria-expanded={showSettings}
					aria-controls="team-settings"
					on:click={() => (showSettings = !showSettings)}
					data-team-settings-toggle
				>
					<svg class="size-3.5 shrink-0 text-gray-400" viewBox="0 0 16 16" fill="none" aria-hidden="true"
						><path d="M2 5h7M12.5 5H14M2 11h1.5M7 11h7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /><circle cx="10.75" cy="5" r="1.75" stroke="currentColor" stroke-width="1.3" /><circle cx="5.25" cy="11" r="1.75" stroke="currentColor" stroke-width="1.3" /></svg
					>
					<span class="min-w-0 flex-1 leading-relaxed" data-team-settings-line
						>{settingsLine.join(' · ')}{#if meta && runners.length && !runnersUp}<span class="text-amber-700 dark:text-amber-300"> · 现在没有可用的执行来源</span>{/if}</span
					>
					<span class="shrink-0 text-2xs text-gray-500">{showSettings ? '收起' : '改'}</span>
				</button>
				<div class="flex flex-wrap items-center gap-2 border-t border-gray-100 px-4 py-3 dark:border-gray-800/70">
					<input
						bind:this={fileInput}
						type="file"
						multiple
						class="hidden"
						on:change={(e) => attach(e.currentTarget.files)}
						data-team-file-input
					/>
					<button
						type="button"
						class="pill inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs text-gray-600 dark:text-gray-300"
						title="附带文件或图片：团队开工时会放进工作目录的 inputs/，成员都能读"
						aria-label="附带文件"
						on:click={() => fileInput?.click()}
						data-team-attach
						><svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path
								d="M10.5 4.5 5.4 9.6a1.6 1.6 0 0 0 2.3 2.3l5.2-5.2a3 3 0 0 0-4.3-4.3L3.4 7.6a4.4 4.4 0 0 0 6.2 6.2l4-4"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linecap="round"
								stroke-linejoin="round"
							/></svg
						>附件{attached.length ? ` ${attached.length}` : ''}</button
					>
					{#if goal.trim() && !creating}
						<button
							type="button"
							class="pill inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
							on:click={() => {
								goal = '';
								tick().then(() => {
									resize();
									composer?.focus();
								});
							}}>清空</button
						>
					{/if}
					<div class="ml-auto flex shrink-0 items-center gap-2">
						<SubmitShortcutHint />
						<button
							type="submit"
							class="tm-btn-primary max-sm:!px-3"
							disabled={creating || uploading || !goal.trim() || noHermes || (many && repos.length < 2)}
							title={noHermes ? ($user?.role === 'admin' ? '还没有可用的 Hermes 连接' : '需要管理员开通 Hermes') : undefined}
							aria-label="让负责人做计划"
							data-create-team
						>
							{#if creating}
								<span
									class="size-3.5 animate-spin rounded-full border-2 border-current border-r-transparent"
									aria-hidden="true"
								/>提交中…
							{:else}
								<span class="max-sm:hidden">让负责人做计划</span><span class="sm:hidden">做计划</span>
								<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
									><path
										d="M3 8h9.5M8.5 4l4 4-4 4"
										stroke="currentColor"
										stroke-width="1.7"
										stroke-linecap="round"
										stroke-linejoin="round"
									/></svg
								>
							{/if}
						</button>
					</div>
				</div>
			</form>
			<!-- the settings: hidden, not unmounted, so what is picked stays as it is -->
			<div id="team-settings" class="mt-2 flex-col gap-2 {showSettings ? 'flex' : 'hidden'}" data-team-settings-panel={showSettings}>
				<div class="flex flex-wrap items-center gap-2 px-1">
					<label
						class="pill flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full py-1 pr-1 pl-2.5 text-xs"
						data-lead-model
						title="负责人做计划、写结论用的模型；默认跟随 Hermes 当前的默认模型"
					>
						<TeamAvatar kind="lead" size={16} />
						<span class="shrink-0 text-gray-500 dark:text-gray-400">负责人</span>
						<select
							bind:value={leadModel}
							class="compact-select min-w-0 max-w-[9rem] truncate sm:max-w-[11rem]"
						>
							<option value=""
								>{meta?.lead_model?.model
									? `默认 · ${defaultModel}`
									: 'Hermes 默认'}</option
							>
							{#each modelChoices as model}
								<option value={model}>{model}</option>
							{/each}
						</select>
					</label>
					<label
						class="pill flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full py-1 pr-1 pl-2.5 text-xs"
						data-team-project
						title="团队在哪干活：自动 = 目标里点名了项目就在项目里，否则新目录；项目 = 在这个 git 仓库的独立分支上改（合并与推送按本次交付选择）；新目录 = 一个空的工作目录"
					>
						<svg
							class="size-3.5 shrink-0 text-gray-400"
							viewBox="0 0 16 16"
							fill="none"
							aria-hidden="true"
							><path
								d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.6l1.4 1.5h5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linejoin="round"
							/></svg
						>
						<span class="shrink-0 text-gray-500 dark:text-gray-400">在哪做</span>
						<select
							bind:value={project}
							class="compact-select min-w-0 max-w-[9rem] truncate sm:max-w-[11rem]"
						>
							<option value="" title="目标里点名了项目就在项目里，否则用新目录">自动</option>
							<option value="none">新目录</option>
							{#if (meta?.projects?.length ?? 0) > 1}<option value={MANY} title="一个目标改几个仓库：统一计划、各自开发、联合验收、按顺序发布">多个仓库…</option>{/if}
							{#each meta?.projects ?? [] as p (p.path)}
								<option value={p.path}>项目 · {p.name}</option>
							{/each}
						</select>
					</label>
					{#if $user?.role === 'admin'}
						<label class="pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs">
							个人笔记库
							<select aria-label="本次协作的个人笔记库权限" bind:value={vaultMode} class="compact-select">
								<option value="legacy">按原设置</option>
								<option value="reference">只引用，不写回</option>
								<option value="off">不用笔记库</option>
							</select>
						</label>
						{#if vaultMode === 'reference'}
							<span class="text-xs text-gray-500">最多三篇匹配笔记的摘录会发给本次团队模型。</span>
						{/if}
					{/if}
					<button
						type="button"
						class="pill inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs text-gray-600 dark:text-gray-300"
						aria-expanded={showRunners}
						on:click={() => (showRunners = !showRunners)}
						data-runner-summary
					>
						<span class="flex items-center gap-[3px]" aria-hidden="true">
							{#each runners as r}
								<span
									class="size-1.5 rounded-full {r.available
										? 'bg-emerald-500'
										: r.state === 'not_configured'
											? 'bg-gray-300 dark:bg-gray-600'
											: 'bg-red-500'}"
								/>
							{/each}
						</span>
						{#if !meta && !metaError}
							检测执行来源…
						{:else if noHermes}
							未开通 Hermes
						{:else if metaError}
							执行来源检测失败
						{:else}
							执行来源 <b class="tm-num font-semibold">{runnersUp}/{runners.length}</b> 可用
						{/if}
						<svg
							class="size-3 transition-transform {showRunners ? 'rotate-180' : ''}"
							viewBox="0 0 12 12"
							fill="none"
							aria-hidden="true"
							><path
								d="m3 4.5 3 3 3-3"
								stroke="currentColor"
								stroke-width="1.4"
								stroke-linecap="round"
								stroke-linejoin="round"
							/></svg
						>
					</button>
					<button
						type="button"
						class="pill inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs {autoStart
							? 'pill-on'
							: 'text-gray-600 dark:text-gray-300'}"
						aria-pressed={autoStart}
						on:click={toggleAutoStart}
						title="打开后，负责人做好计划就直接开始，不用你批准（有成员没有可用的执行来源时仍会等你）。计划照样能在工作台里看，运行中也能对负责人说要改什么。"
						data-auto-start
					>
						<svg class="size-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true"
							><path
								d="M9 1.75 3.75 9h3.5L6.5 14.25 12.25 6.75h-3.5L9 1.75Z"
								stroke="currentColor"
								stroke-width="1.3"
								stroke-linejoin="round"
								fill={autoStart ? 'currentColor' : 'none'}
							/></svg
						>
						直接开始
					</button>
				</div>
				{#if showRunners}
					<div transition:slide={{ duration: 220 }}>
						<RunnerStatus
							registry={meta?.registry ?? null}
							{checking}
							error={metaError}
							on:check={recheck}
						/>
					</div>
				{/if}
			<!-- 发射台: the mode, its preset, and the chain of steps it will run -->
			<section
				class="launch dk-panel"
				aria-label="协作流程模式"
				data-team-workflow={workflow}
			>
				<div class="tm-wf-grid launch-modes">
					{#each WORKFLOW_MODES as mode (mode.id)}
						{@const active = workflow === mode.id}
						<button
							type="button"
							class="tm-wf-card flex flex-col items-start gap-1.5 px-3.5 py-2.5 text-left {active
								? 'is-active'
								: ''}"
							data-wf-mode={mode.id}
							data-wf-tone={mode.tone}
							aria-pressed={active}
							on:click={() => {
								if (mode.id === 'work' && deliveryPolicy === 'analysis') {
									toast.info('仅分析使用自由协作。如需开发，请先切换交付方式。');
									return;
								}
								workflow = mode.id;
							}}
						>
							<div class="flex w-full items-center gap-2">
								<span class="tm-wf-icon grid size-7 shrink-0 place-items-center rounded-lg" aria-hidden="true">
									{#if mode.id === 'auto'}
										<svg class="size-4" viewBox="0 0 20 20" fill="none">
											<circle cx="10" cy="10" r="2.6" fill="currentColor" />
											<circle cx="4.5" cy="5.5" r="1.5" stroke="currentColor" stroke-width="1.3" />
											<circle cx="15.5" cy="5.5" r="1.5" stroke="currentColor" stroke-width="1.3" />
											<circle cx="10" cy="16.2" r="1.5" stroke="currentColor" stroke-width="1.3" />
											<path
												d="M8 8.3 5.7 6.5M12 8.3l2.3-1.8M10 12.6v2.1"
												stroke="currentColor"
												stroke-width="1.2"
												stroke-linecap="round"
											/>
										</svg>
									{:else if mode.id === 'work'}
										<svg class="size-4" viewBox="0 0 20 20" fill="none">
											<path
												d="M3.5 5.5h6M3.5 10h9M3.5 14.5h5"
												stroke="currentColor"
												stroke-width="1.4"
												stroke-linecap="round"
											/>
											<path
												d="m12.5 13.6 1.7 1.7 3.3-3.6"
												stroke="currentColor"
												stroke-width="1.5"
												stroke-linecap="round"
												stroke-linejoin="round"
											/>
										</svg>
									{:else}
										<svg class="size-4" viewBox="0 0 20 20" fill="none">
											<circle cx="3.2" cy="10" r="1.8" fill="currentColor" />
											<circle cx="9.6" cy="5.2" r="1.8" stroke="currentColor" stroke-width="1.3" />
											<circle cx="9.6" cy="14.8" r="1.8" stroke="currentColor" stroke-width="1.3" />
											<circle cx="16.6" cy="10" r="2" fill="currentColor" />
											<path
												d="M4.8 9 7.9 6.3M4.8 11l3.1 2.7M11.3 6.3 14.8 9M11.3 13.7 14.8 11"
												stroke="currentColor"
												stroke-width="1.2"
												stroke-linecap="round"
											/>
										</svg>
									{/if}
								</span>
								<span class="tm-display text-[13.5px] font-semibold text-gray-900 dark:text-gray-50"
									>{mode.title}</span
								>
								<span class="tm-wf-badge rounded-full px-1.5 py-[1px] text-2xs font-medium"
									>{mode.badge}</span
								>
								{#if active}
									<span
										class="tm-wf-dot ml-auto size-1.5 shrink-0 rounded-full"
										aria-hidden="true"
									/>
								{/if}
							</div>
							<div class="text-[11.5px] font-medium text-gray-700 dark:text-gray-200">{mode.flow}</div>
							<div class="text-2xs leading-snug text-gray-500 dark:text-gray-400">
								{mode.id === 'auto' && autoStart
									? '通用任务；若改仓库代码按交付选择执行（已开直接开始）'
									: mode.hint}
							</div>
						</button>
					{/each}
				</div>
				<div class="launch-flow dk-row" data-launch-flow>
					<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
						<span class="dk-code">流程</span>
						{#if workflow === 'work'}
							<div
								class="flex flex-wrap items-center gap-1.5"
								role="radiogroup"
								aria-label="工作流档位"
								data-work-preset-bar
								data-selected-work-preset={workPreset}
							>
								{#each WORK_PRESET_OPTIONS as option (option.id)}
									{@const picked = workPreset === option.id}
									<button
										type="button"
										role="radio"
										aria-checked={picked}
										class="pill rounded-full px-2.5 py-0.5 text-xs {picked ? 'pill-on' : 'text-gray-600 dark:text-gray-300'}"
										title={option.hint}
										data-work-preset={option.id || 'default'}
										on:click={() => (workPreset = option.id)}>{option.label}</button
									>
								{/each}
							</div>
						{:else}
							<span class="text-2xs text-gray-500 dark:text-gray-400">负责人按目标挑成员、拆任务，每个任务选合适的引擎</span>
						{/if}
					</div>
					{#if flowNodes.length}
						<div class="mt-3" data-launch-pipeline>
							<PipelineStrip nodes={flowNodes} size="sm" label="这次会怎么走" />
						</div>
						{#if previewStrategy && (previewStrategy.review || previewStrategy.audit)}
							<div class="mt-1.5" data-launch-strategy>
								<StrategyLine strategy={{ ...previewStrategy, presetLabel: '' }} />
							</div>
						{/if}
					{:else if workConfigState === 'loading'}
						<div class="mt-3 h-9 animate-pulse rounded-lg bg-gray-500/[0.06]" aria-busy="true" />
					{:else}
						<p class="mt-2 text-2xs text-gray-500 dark:text-gray-400" data-launch-pipeline-missing>
							{WORK_PRESET_OPTIONS.find((item) => item.id === workPreset)?.hint}
						</p>
					{/if}
					{#if many}
						<p class="mt-3 text-xs leading-relaxed text-gray-600 dark:text-gray-300" data-home-deploy-note="many">
							每个仓库按上面的流程各自做，做完先不发布；全部做好后联合验收，{autoRelease
								? '通过就按依赖顺序自动发布。'
								: '再由你决定发布。'}
						</p>
					{:else}
					<div class="flex gap-2 items-center flex-wrap mt-3 text-xs">
						<label class="inline-flex items-center gap-2"><span class="shrink-0">交付方式</span>
							<select class="pill px-2 py-2" bind:value={deliveryPolicy} aria-label="交付方式"
								on:change={e=>{if(e.currentTarget.value==='analysis')workflow='auto'}}>
								<option value="analysis">仅分析，不修改代码</option>
								<option value="manual">可修改，等我发布</option>
								<option value="auto">有改动时自动发布</option>
							</select>
						</label>
					</div>
					<p class="mt-2.5 text-xs leading-relaxed text-gray-600 dark:text-gray-300" data-home-deploy-note>
				{#if deliveryPolicy==='analysis'}
					只生成分析结论。涉及仓库改动的计划将被拦截，请重新规划。
				{:else if project==='none'}
					在新目录交付结果，不发布仓库。
				{:else if deliveryPolicy==='manual'}
					允许在团队分支修改。交付后保留分支，需你在「变更」里手动发布。
				{:else}
				{#if workflow === 'work' && workPreview}
					{previewStrategy?.audit
						? `这一档包含${previewStrategy.audit.text}`
						: '这一档跳过交付前独立审查'}（可在「设置 → Hermes 模型」调整），完成后自动合并推送部署并清理分支。
				{:else if workflow === 'auto'}
					涉及仓库代码变更时自动切入 /work 快速（默认跳过交付前独立审查，按「设置 → Hermes 模型」中快速精简配置），完成后自动合并推送部署并清理分支；纯调研或零改动自动清理空分支。
				{:else if workPreset === 'deep'}
					深度多模型档默认包含交付前独立审查（按配置执行），完成后自动合并推送部署并清理分支。
				{:else if workPreset === 'fast'}
					快速精简档默认跳过交付前独立审查（可在「设置 → Hermes 模型」调整），完成后自动合并推送部署并清理分支。
				{:else}
					默认工作流档默认跳过交付前独立审查（可在「设置 → Hermes 模型」中按需开启），完成后自动合并推送部署并清理分支。
				{/if}
				{/if}
			</p>
					{/if}
				</div>
			</section>
				<div
					class="tm-card-quiet flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-2.5 text-xs"
					data-team-runner-prefs
				>
					<span class="font-medium text-gray-700 dark:text-gray-200">引擎指定</span>
					<label class="inline-flex items-center gap-1.5 text-gray-600 dark:text-gray-300">
						<span class="text-gray-400">Claude</span>
						<select
							value={claudePref}
							on:change={(e) => (claudePref = e.currentTarget.value)}
							class="compact-select rounded-lg border bg-white py-0.5 pl-2 pr-6 text-xs tm-hairline dark:bg-gray-900"
							data-pref-claude
						>
							<option value="">自动（{claudeFamily.map(runnerLabel).join(' → ')}）</option>
							{#each claudeFamily as name}
								<option value={name}>指定 {runnerLabel(name)}</option>
							{/each}
						</select>
					</label>
					<label class="inline-flex items-center gap-1.5 text-gray-600 dark:text-gray-300">
						<span class="text-gray-400">AGY</span>
						<select
							value={agyPref}
							on:change={(e) => (agyPref = e.currentTarget.value)}
							class="compact-select rounded-lg border bg-white py-0.5 pl-2 pr-6 text-xs tm-hairline dark:bg-gray-900"
							data-pref-agy
						>
							<option value="">自动（{agyFamily.map(runnerLabel).join(' → ')}）</option>
							{#each agyFamily as name}
								<option value={name}>指定 {runnerLabel(name)}</option>
							{/each}
						</select>
					</label>
					<span class="text-2xs text-gray-500">所有 runner 使用默认模型配置 · 手动指定不可用不自动顺延</span>
				</div>
			</div>

			{#if many}
				<div class="mt-2" transition:slide={{ duration: 160 }}>
					<GroupPicker projects={meta?.projects ?? []} bind:picked={repos} bind:maxParallel bind:autoRelease />
				</div>
			{/if}
			<!-- quick starts -->
			<section class="tm-rise mt-6" style="--i:2" aria-label="快速开始">
				<div class="mb-2 flex items-center gap-2">
					<span class="tm-eyebrow">快速开始</span>
				</div>
				<ul class="grid grid-cols-2 gap-2 sm:grid-cols-4">
					{#each starters as q (q.title + q.desc)}
						<li>
							<button
								type="button"
								class="quick tm-card-quiet tm-hover flex h-full w-full flex-col items-start gap-2 px-3 py-2.5 text-left"
								on:click={() => useStarter(q)}
								title={q.text.slice(0, 400)}
								data-quick-start={q.team ? 'mine' : q.project ? 'project' : 'general'}
							>
								<span class="quick-icon grid h-7 w-[3.25rem] shrink-0 place-items-center rounded-lg">
									<!-- the team's shape, not a generic icon: chain / fan-out / three-way check / draft ⇄ review -->
									<svg class="h-5 w-11" viewBox="0 0 44 20" fill="none" aria-hidden="true">
										{#if q.icon === 'research'}
											<path d="M7 10h30" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.3" />
											<circle cx="6" cy="10" r="3" fill="currentColor" />
											<circle cx="22" cy="10" r="3" fill="currentColor" fill-opacity="0.55" />
											<circle cx="38" cy="10" r="3" stroke="currentColor" stroke-width="1.4" fill="none" />
										{:else if q.icon === 'build'}
											<path d="M9 10C20 10 22 3.5 35 3.5M9 10h26M9 10c11 0 13 6.5 26 6.5" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.3" />
											<circle cx="6" cy="10" r="3" fill="currentColor" />
											<circle cx="38" cy="3.5" r="2.4" fill="currentColor" fill-opacity="0.55" />
											<circle cx="38" cy="10" r="2.4" fill="currentColor" fill-opacity="0.55" />
											<circle cx="38" cy="16.5" r="2.4" fill="currentColor" fill-opacity="0.55" />
										{:else if q.icon === 'review'}
											<path d="M8 10c7 0 7-6.5 14-6.5S29 10 36 10M8 10h28M8 10c7 0 7 6.5 14 6.5S29 10 36 10" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.3" />
											<circle cx="6" cy="10" r="2.6" fill="currentColor" fill-opacity="0.55" />
											<circle cx="22" cy="3.5" r="2.4" fill="currentColor" fill-opacity="0.55" />
											<circle cx="22" cy="10" r="2.4" fill="currentColor" fill-opacity="0.55" />
											<circle cx="22" cy="16.5" r="2.4" fill="currentColor" fill-opacity="0.55" />
											<circle cx="38" cy="10" r="3" fill="currentColor" />
										{:else}
											<path d="M14 7.5c4-3.5 12-3.5 16 0M30 12.5c-4 3.5-12 3.5-16 0" stroke="currentColor" stroke-opacity="0.45" stroke-width="1.3" stroke-linecap="round" />
											<path d="m27.5 4.8 2.7 2.8-3.6 1" stroke="currentColor" stroke-opacity="0.6" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" />
											<circle cx="11" cy="10" r="3.2" fill="currentColor" />
											<circle cx="33" cy="10" r="3.2" stroke="currentColor" stroke-width="1.4" fill="none" />
										{/if}
									</svg>
								</span>
								<span class="flex flex-col gap-0.5">
									<span class="line-clamp-2 break-words text-xsm font-medium text-gray-800 dark:text-gray-100"
										>{q.title}</span
									>
									<span class="text-2xs leading-snug text-gray-500 dark:text-gray-400"
										>{q.desc}</span
									>
								</span>
							</button>
						</li>
					{/each}
				</ul>
			</section>

			{#if chatId && chatTeams.length}
				<section class="mt-8" aria-label="这个对话的协作任务">
					<h3 class="mb-2 text-sm font-semibold text-gray-900 dark:text-gray-100">
						这个对话的协作任务
					</h3>
					<ul class="flex flex-col gap-2">
						{#each chatTeams as team (team.id)}
							<li>
								<a
									href="/teams/{team.id}"
									class="tm-card tm-hover flex items-center gap-3 px-4 py-3"
								>
									<span class="min-w-0 flex-1 truncate text-sm font-medium">{team.title}</span>
									<StatusChip
										status={chipOf(statusOf(team))}
										label={PHASE_LABEL[statusOf(team)] ?? statusOf(team)}
									/>
									<span class="text-xs text-sky-700 dark:text-sky-300">打开 →</span>
								</a>
							</li>
						{/each}
					</ul>
				</section>
			{/if}

			<!-- what one spent account stopped, in every team: decided together or one by one -->
			{#if quotaHolds.length}
				<section class="mt-8" aria-label="额度受限的任务" data-teams-quota>
					<h3 class="tm-display mb-3 text-base font-semibold text-gray-900 dark:text-gray-100">额度受限</h3>
					<QuotaDecision holds={quotaHolds} on:changed={() => load()} />
				</section>
			{/if}

			<GroupList bind:this={groupList} bind:going={groupsGoing} />

			<!-- the list -->
			<section class="mt-8 scroll-mt-4" aria-label="我的协作任务" bind:this={listSection}>
				<div class="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
					<h3 class="tm-display text-base font-semibold text-gray-900 dark:text-gray-100">
						我的协作
					</h3>
					{#if counts.all}
						<span class="tm-num text-xs text-gray-500">{counts.all}</span>
					{/if}
					<label class="halo-wb-search ml-auto w-full sm:w-52">
						<svg
							class="size-3.5 shrink-0 text-gray-400"
							viewBox="0 0 16 16"
							fill="none"
							aria-hidden="true"
							><circle cx="7" cy="7" r="4.5" stroke="currentColor" stroke-width="1.5" /><path
								d="m10.5 10.5 3 3"
								stroke="currentColor"
								stroke-width="1.5"
								stroke-linecap="round"
							/></svg
						>
						<span class="sr-only">搜索协作任务和跨项目协作</span>
						<input
							type="search"
							bind:value={query}
							placeholder="搜索标题或目标"
							class="w-full min-w-0 bg-transparent text-xs outline-none placeholder:text-gray-400"
						/>
					</label>
				</div>
				{#if counts.all}
					<div class="tm-scroll tm-fade-x mb-3 overflow-x-auto pb-1">
						<div class="tm-segment" role="tablist" aria-label="按状态筛选">
							{#each filters as f (f.value)}
								<button
									type="button"
									role="tab"
									aria-selected={filter === f.value}
									class="whitespace-nowrap"
									on:click={() => (filter = f.value)}
									data-filter={f.value}
									>{#if f.value === 'review' && counts.review}<i class="sc-lamp mr-1.5" data-tone="attention" aria-hidden="true" />{/if}{f.label}{#if counts[f.value]}<span class="tm-num ml-1 opacity-60"
											>{counts[f.value]}</span
										>{/if}</button
								>
							{/each}
						</div>
					</div>
				{/if}

				{#if searched && filter === 'all'}
					<GroupList bind:this={foundGroups} q={searched} />
				{/if}

				{#if !loaded}
					<ul class="flex flex-col gap-2" aria-busy="true">
						{#each [0, 1, 2] as i}
							<li class="skeleton tm-card-quiet h-[72px]" style="--i:{i}" />
						{/each}
					</ul>
				{:else if error}
					<div class="text-sm text-red-600" role="alert">{error}</div>
				{:else if !counts.all && !searched}
					<div class="tm-card-quiet px-5 py-2" data-teams-empty>
						<StarcoreEmpty
							title="还没有协作任务"
							message="写下目标，负责人会挑好成员、拆出带依赖的任务；你批准后成员并行执行，完成后交付完整结果。"
						>
							<button type="button" class="tm-btn-primary !py-1.5 !text-xs" on:click={() => useStarter(starters[0])}
								>试试「{starters[0].title}」</button
							>
							<button type="button" class="tm-btn-ghost !text-xs" on:click={() => composer?.focus()}>自己写目标</button>
						</StarcoreEmpty>
					</div>
				{:else if shown.length === 0}
					<div class="py-10 text-center text-sm text-gray-500">没有符合条件的协作任务</div>
				{:else}
					<div class="mx-list" data-team-list>
						{#each dayGroups(shown, (t) => t.updated_at, $now) as group, gi (group.key)}
							<section class="mx-group" aria-label={group.label} data-team-group={group.key}>
								<h4 class="mx-group-head"><span>{group.label}</span><i aria-hidden="true" /><b class="tm-num">{group.rows.length}</b></h4>
								<ul class="mx-rows">
									{#each group.rows as team, i (team.id)}
										{@const s = statusOf(team)}
										{@const bucket = bucketOf(team)}
										{@const p = team.progress}
										{@const total = p?.total || team.task_count || 0}
										{@const done = s === 'completed' ? total : (p?.done ?? 0)}
										{@const working = atWork(s)}
										{@const running = working ? (p?.running ?? 0) : 0}
										{@const attention = working ? (p?.attention ?? 0) : 0}
										{@const live = working && s !== 'paused'}
										{@const fullTitle = listTitle(team.title, team.goal)}
										{@const held = releaseChip(team)}
										{@const tone = held ? 'user' : toneOfRow(s)}
										{@const f = rowFacts(team, $now)}
										<li
											class="mx-row mission group {live ? 'sc-row-live' : ''}"
											style="--i:{Math.min(gi * 4 + i, 10)}"
											data-team-row={team.id}
											data-bucket={bucket}
											data-tone={tone}
											data-done={(s === 'completed' && !held) || undefined}
										>
											{#if live}<span class="sc-edge" aria-hidden="true"><i /></span>{/if}
											<!-- the mission's ring: how far it got, in the colour of its state -->
											<span
												class="ring-wrap mx-ring"
												title="{done}/{total} 个任务完成{running ? `，${running} 个执行中` : ''}{attention
													? `，${attention} 个需要你处理`
													: ''}"
												data-team-bar
											>
												<svg class="size-9 -rotate-90" viewBox="0 0 36 36" aria-hidden="true">
													<circle class="ring-track" cx="18" cy="18" r="14" />
													{#if total}
														<circle
															class="ring-fill"
															cx="18"
															cy="18"
															r="14"
															stroke-dasharray={RING}
															stroke-dashoffset={RING * (1 - Math.min(1, done / total))}
														/>
													{/if}
												</svg>
												<span class="ring-core tm-num" aria-hidden="true">
													{#if s === 'completed'}
														<svg class="size-3.5" viewBox="0 0 12 12" fill="none"
															><path d="m2.4 6.3 2.3 2.3 4.9-5.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg
														>
													{:else if total}
														{done}<span class="opacity-60">/{total}</span>
													{:else}
														<i class="ring-dot" />
													{/if}
												</span>
											</span>
											<a href="/teams/{team.id}" class="mx-title" title={fullTitle !== team.title ? fullTitle : undefined}
												><span data-team-title>{fullTitle}</span>{#if s === 'completed' && !held}<span class="sr-only">（已完成）</span>{/if}</a
											>
												{#if team.stage && LIST_STAGES.has(team.stage.key)}
													{@const st = team.stage}
													{@const etaText =
														st.key === 'approval'
															? st.after_approval
																? `批准后${formatEta(st.after_approval, st.after_approval_high)}出结果`
																: ''
															: etaSentence({ seconds: st.eta, high: st.eta_high, overtime: st.overtime }, st.at, $now)}
													<span class="mx-facts" data-team-stage={st.key}>
														<span class="stage-label mx-keep" data-tone={st.key}>{st.label ?? ''}</span>
														{#if f.tag}<span class="mx-tag mx-keep" data-team-workflow-chip title={strategySummary(team) || null}>{f.tag}</span>{/if}
														{#if st.now}<span class="mx-now">{st.now}</span>{/if}
														{#if etaText}<span class="mx-eta tm-num" data-team-eta>{etaText.replace('预计', '')}</span>{/if}
													</span>
											{:else}
													<span class="mx-facts" data-team-facts>
														<span class="mx-keep">{f.when}</span>
														{#if f.tag}<span class="mx-tag mx-keep" data-team-workflow-chip data-team-preset={team.work_preset || undefined} title={strategySummary(team) || null}
																>{f.tag}</span
															>{/if}
														{#each f.facts as fact, k}<span class="mx-fact" data-prio={k}>{fact}</span>{/each}
														{#if team.group}<span class="mx-origin" title={team.group.title ?? ''} data-team-group-tag>跨项目</span>{/if}
														{#if f.origin}<span class="mx-origin" data-team-origin={team.origin}>{f.origin}</span>{/if}
													</span>
											{/if}
											{#if quotaChip(team)}
												<span class="mx-status" data-team-quota={quotaChip(team)}><StatusChip status={quotaChip(team)} /></span>
											{:else if held}
												<span class="mx-status" data-team-release><StatusChip status="waiting_user" label={held} /></span>
											{:else if s !== 'completed'}
												<span class="mx-status"><StatusChip status={chipOf(s)} label={PHASE_LABEL[s] ?? s} /></span>
											{/if}
											<!-- who flies it: the lead and the members, and the engines they run on -->
											<span class="mx-crew" aria-hidden="true" data-team-roster>
												{#if team.roster?.length}
													<span class="mx-faces"><CrewStack lead={{ status: null }} members={team.roster} max={4} size={20} /></span>
												{/if}
												{#if team.executors?.length}
													<span class="mx-engines">
														{#each uniqueEngines(team.executors) as r (r)}<EngineMark runner={r} />{/each}
													</span>
												{/if}
											</span>
											<span class="mx-acts actions">
												{#if s === 'completed' || s === 'stopped'}
													<a
														href="/teams/{team.id}/conclusion"
														class="icon-btn mx-accent"
														title="阅读结论"
														aria-label="阅读「{team.title}」的结论"
														><svg class="size-4" viewBox="0 0 16 16" fill="none" aria-hidden="true"
															><path d="M4 1.8h5.2L12.5 5v9.2H4V1.8Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" /><path
																d="M6 8h4.5M6 10.8h3"
																stroke="currentColor"
																stroke-width="1.4"
																stroke-linecap="round"
															/></svg
														></a
													>
												{/if}
												{#if team.chat_id}
													<a
														href="/c/{team.chat_id}"
														class="icon-btn"
														title="在对话中看：目标、进度和发回的结果，可以接着追问"
														aria-label="打开「{team.title}」的对话"
														data-team-chat-link
														><svg class="size-4" viewBox="0 0 16 16" fill="none" aria-hidden="true"
															><path
																d="M2.75 4.25a1.5 1.5 0 0 1 1.5-1.5h7.5a1.5 1.5 0 0 1 1.5 1.5v5a1.5 1.5 0 0 1-1.5 1.5H7l-2.75 2.5v-2.5h0a1.5 1.5 0 0 1-1.5-1.5v-5Z"
																stroke="currentColor"
																stroke-width="1.3"
																stroke-linejoin="round"
															/></svg
														></a
													>
												{:else}<span class="icon-btn mx-gap" aria-hidden="true" />{/if}
												<button
													type="button"
													class="icon-btn reveal"
													title="用相同目标再发起一次"
													aria-label="用「{team.title}」的目标再发起一次"
													on:click={() => again(team)}
													><svg class="size-4" viewBox="0 0 16 16" fill="none" aria-hidden="true"
														><path
															d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3"
															stroke="currentColor"
															stroke-width="1.4"
															stroke-linecap="round"
															stroke-linejoin="round"
														/></svg
													></button
												>
												{#if team.deletable}
													<button
														type="button"
														class="icon-btn reveal mx-danger"
														title="删除"
														aria-label="删除「{team.title}」"
														on:click={() => askDelete(team)}
														data-delete-team
														><svg class="size-4" viewBox="0 0 16 16" fill="none" aria-hidden="true"
															><path
																d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.6c.05.8.7 1.4 1.5 1.4h2.8c.8 0 1.45-.6 1.5-1.4l.6-8.6"
																stroke="currentColor"
																stroke-width="1.4"
																stroke-linecap="round"
																stroke-linejoin="round"
															/></svg
														></button
													>
												{:else}<span class="icon-btn mx-gap" aria-hidden="true" />{/if}
											</span>
										</li>
									{/each}
								</ul>
							</section>
						{/each}
					</div>
					<LoadMore {more} loading={loadingMore} onMore={loadMore} total={null} shown={teams.length} />
				{/if}
			</section>
		</div>
	</div>
</div>

<ConfirmDialog
	bind:show={showDelete}
	title="删除这个协作任务？"
	message={`「${pendingDelete?.title ?? ''}」会从你的列表里移除，计划、通讯记录入口和结论入口都不再显示。成员写在工作目录里的文件保留在 Hermes 上。`}
	confirmLabel="删除"
	on:confirm={confirmDelete}
/>

<style>
	/* 发射台: the two modes as bays, then the chain the picked one runs */
	.launch-modes {
		padding: 0.75rem 0.75rem 0;
	}
	.launch-flow {
		margin-top: 0.75rem;
		padding: 0.7rem 0.9rem 0.75rem;
	}
	/* a mission row's ring: its progress in the colour of its state (static, drawn per row) */
	.mission {
		--ring: hsl(var(--sc-hue));
	}
	.mission[data-tone='user'] {
		--ring: hsl(var(--tm-violet));
	}
	.mission[data-tone='fail'] {
		--ring: hsl(var(--tm-bad));
	}
	.mission[data-tone='wait'] {
		--ring: hsl(var(--tm-warn));
	}
	.mission[data-tone='stop'] {
		--ring: hsl(var(--tm-muted));
	}
	.mission[data-tone='done'] {
		--ring: hsl(var(--sc-hue) / 0.7);
	}
	.ring-wrap {
		position: relative;
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
	}
	.ring-wrap > svg {
		position: absolute;
		inset: 0;
	}
	.ring-track {
		fill: none;
		stroke: hsl(var(--tm-line-strong));
		stroke-width: 2.4;
	}
	.ring-fill {
		fill: none;
		stroke: var(--ring);
		stroke-width: 2.4;
		stroke-linecap: round;
		transition: stroke-dashoffset 0.6s var(--tm-ease);
	}
	.ring-core {
		position: relative;
		font-size: 10px;
		font-weight: 600;
		color: hsl(var(--tm-ink) / 0.85);
	}
	.mission[data-tone='done'] .ring-core {
		color: var(--ring);
	}
	.mission:is([data-tone='user'], [data-tone='fail']) .ring-core {
		color: var(--ring);
	}
	.ring-dot {
		display: block;
		width: 6px;
		height: 6px;
		border-radius: 9999px;
		background: var(--ring);
	}
	.stage-label {
		color: hsl(214 90% 44%);
	}
	.stage-label[data-tone='attention'] {
		color: hsl(262 70% 52%);
	}
	.stage-label[data-tone='approval'],
	.stage-label[data-tone='paused'] {
		color: hsl(30 90% 38%);
	}
	:global(.dark) .stage-label {
		color: hsl(var(--tm-accent));
	}
	:global(.dark) .stage-label[data-tone='attention'] {
		color: hsl(var(--tm-violet));
	}
	:global(.dark) .stage-label[data-tone='approval'],
	:global(.dark) .stage-label[data-tone='paused'] {
		color: hsl(var(--tm-warn));
	}
	.composer {
		border-radius: 1.4rem;
		transition:
			box-shadow 0.3s var(--tm-ease),
			border-color 0.3s ease;
	}
	.composer:focus-within {
		border-color: hsl(var(--tm-accent) / 0.45);
		box-shadow:
			0 0 0 4px hsl(var(--tm-accent) / 0.1),
			var(--tm-shadow-lift);
	}
	.settings-line {
		border-radius: 0.8rem;
		background-color: hsl(var(--tm-surface-2));
		transition: background-color 0.15s ease;
	}
	.settings-line:hover {
		background-color: hsl(var(--tm-line));
	}
	.pill {
		border: 1px solid hsl(var(--tm-line));
		/* only the colour: the `background` shorthand would take the arrow off a select */
		background-color: hsl(var(--tm-surface-2));
		transition:
			border-color 0.15s ease,
			background-color 0.15s ease;
	}
	.pill:hover {
		border-color: hsl(var(--tm-line-strong));
	}
	.pill-on {
		color: hsl(var(--tm-accent));
		border-color: hsl(var(--tm-accent) / 0.4);
		background-color: hsl(var(--tm-accent) / 0.1);
	}
	/* The app's global `select` rule (unlayered) outranks Tailwind's utilities: size these here. */
	.compact-select {
		font-size: 0.75rem;
		line-height: 1rem;
		padding: 0.15rem 1.5rem 0.15rem 0.2rem;
		background-color: transparent;
		background-size: 1em 1em;
		border: 0;
		color: inherit;
		box-shadow: none;
		font-weight: 500;
	}
	.quick-icon {
		color: hsl(var(--tm-accent));
		background: hsl(var(--tm-accent) / 0.09);
		box-shadow: inset 0 0 0 1px hsl(var(--tm-accent) / 0.14);
	}
	.icon-btn {
		display: grid;
		place-items: center;
		width: 1.85rem;
		height: 1.85rem;
		border-radius: 0.6rem;
		color: hsl(var(--tm-muted));
		transition:
			background 0.15s ease,
			color 0.15s ease,
			opacity 0.2s ease;
	}
	.icon-btn:hover {
		background: hsl(var(--tm-line));
		color: hsl(var(--tm-ink));
	}
	@media (hover: none) and (pointer: coarse) {
		.mx-acts .icon-btn {
			height: 2.5rem;
		}
	}
	@media (hover: hover) and (pointer: fine) {
		.mx-row .reveal {
			opacity: 0;
		}
		.mx-row:hover .reveal,
		.mx-row:focus-within .reveal {
			opacity: 1;
		}
	}

	/* 我的协作: rows in day groups, each group one panel; every row the same grid, so the same
	   column lines up from row to row (ring | title + read-outs | status | crew | actions) */
	.mx-list {
		display: flex;
		flex-direction: column;
		gap: 1.15rem;
		container: mx-list / inline-size;
	}
	.mx-group-head {
		display: flex;
		align-items: center;
		gap: 0.6rem;
		margin: 0 0 0.45rem;
		padding: 0 0.3rem;
		font: 600 10.5px/1 var(--font-mono);
		letter-spacing: 0.18em;
		color: hsl(var(--tm-muted));
	}
	.mx-group-head > span {
		display: inline-flex;
		align-items: center;
		gap: 0.45rem;
	}
	.mx-group-head > span::before {
		content: '';
		width: 5px;
		height: 5px;
		border-radius: 1px;
		background: hsl(var(--sc-hue));
	}
	.mx-group-head > i {
		height: 1px;
		flex: 1;
		background: hsl(var(--tm-line-strong));
	}
	.mx-group-head > b {
		font-weight: 600;
		letter-spacing: 0;
	}
	.mx-rows {
		margin: 0;
		padding: 0;
		list-style: none;
		border-radius: 14px;
		border: 1px solid hsl(var(--tm-line-strong));
		background: hsl(var(--tm-surface));
		box-shadow: var(--sc-panel-shadow, var(--tm-shadow));
	}
	:global(html.halo-scifi.dark) .mx-rows {
		background: linear-gradient(180deg, hsl(228 40% 9.5% / 0.94), hsl(230 42% 7% / 0.9));
	}
	.mx-row {
		position: relative;
		display: grid;
		grid-template-columns: 2.25rem minmax(0, 1fr) 6.75rem 11rem 8rem;
		grid-template-rows: auto auto;
		column-gap: 0.85rem;
		row-gap: 0.2rem;
		align-items: center;
		min-height: 60px;
		margin: 0;
		padding: 0.55rem 0.75rem 0.55rem 0.85rem;
		animation: tm-rise 0.45s var(--tm-ease) both;
		animation-delay: calc(var(--i, 0) * 30ms);
	}
	.mx-row::marker {
		content: none;
	}
	.mx-row + .mx-row {
		border-top: 1px solid hsl(var(--tm-line));
	}
	.mx-row:first-child {
		border-top-left-radius: inherit;
		border-top-right-radius: inherit;
	}
	.mx-row:last-child {
		border-bottom-left-radius: inherit;
		border-bottom-right-radius: inherit;
	}
	@media (hover: hover) {
		.mx-row:hover {
			background: hsl(var(--tm-line) / 0.55);
		}
	}
	.mx-row.sc-row-live {
		background: linear-gradient(90deg, hsl(var(--sc-hue) / 0.08), transparent 55%);
		box-shadow: inset 2px 0 0 hsl(var(--sc-hue));
	}
	.mx-row[data-tone='user'] {
		background: linear-gradient(90deg, hsl(var(--tm-violet) / 0.08), transparent 55%);
		box-shadow: inset 2px 0 0 hsl(var(--tm-violet));
	}
	.mx-ring {
		grid-column: 1;
		grid-row: 1 / 3;
	}
	.mx-title {
		grid-column: 2;
		grid-row: 1;
		align-self: end;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 14px;
		font-weight: 550;
		line-height: 1.35;
		color: hsl(var(--tm-ink));
	}
	/* the title is the row's link: the whole row is its hit area (the actions sit above it) */
	.mx-title::after {
		content: '';
		position: absolute;
		inset: 0;
		border-radius: inherit;
	}
	.mx-title:focus-visible {
		outline: none;
	}
	.mx-title:focus-visible::after {
		outline: 2px solid hsl(var(--sc-hue) / 0.7);
		outline-offset: -2px;
	}
	.mx-row[data-done] .mx-title,
	.mx-row[data-done] .mx-facts {
		grid-column: 2 / 4;
	}
	.mx-facts {
		grid-column: 2;
		grid-row: 2;
		align-self: start;
		display: flex;
		min-width: 0;
		align-items: center;
		overflow: hidden;
		white-space: nowrap;
		font: 11px/1.5 var(--font-mono);
		font-variant-numeric: tabular-nums;
		color: hsl(var(--tm-muted));
		container: mx-facts / inline-size;
	}
	.mx-facts > * {
		flex: none;
	}
	.mx-facts > * + *::before {
		content: '·';
		margin: 0 0.4rem;
		opacity: 0.7;
	}
	.mx-facts > .mx-now {
		flex: 0 1 auto;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		font-family: var(--font-sans);
		color: hsl(var(--tm-ink) / 0.72);
	}
	.mx-tag {
		border-radius: 4px;
		padding: 0.05rem 0.35rem;
		font-family: var(--font-sans);
		font-size: 10.5px;
		font-weight: 600;
		color: hsl(30 90% 30%);
		background: hsl(38 92% 50% / 0.15);
	}
	.mx-tag::before {
		display: none;
	}
	.mx-facts > .mx-tag + *::before,
	.mx-facts > * + .mx-tag {
		margin-left: 0.4rem;
	}
	:global(.dark) .mx-tag {
		color: hsl(var(--tm-warn));
		background: hsl(var(--tm-warn) / 0.14);
	}
	.mx-origin {
		color: hsl(212 80% 40%);
	}
	:global(.dark) .mx-origin {
		color: hsl(var(--sc-hue));
	}
	/* a line too short for every part drops whole parts, least useful first (never half a part) */
	@container mx-facts (max-width: 460px) {
		.mx-origin {
			display: none;
		}
	}
	@container mx-facts (max-width: 390px) {
		.mx-fact[data-prio='0'] {
			display: none;
		}
	}
	@container mx-facts (max-width: 320px) {
		.mx-fact[data-prio='2'] {
			display: none;
		}
	}
	@container mx-facts (max-width: 250px) {
		.mx-fact[data-prio='1'],
		.mx-eta {
			display: none;
		}
	}
	.mx-status {
		grid-column: 3;
		grid-row: 1 / 3;
		display: flex;
		justify-content: flex-start;
	}
	.mx-crew {
		grid-column: 4;
		grid-row: 1 / 3;
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.6rem;
	}
	.mx-faces {
		display: inline-flex;
		flex: none;
	}
	.mx-engines {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 0.2rem;
	}
	.mx-acts {
		position: relative;
		z-index: 1;
		grid-column: 5;
		grid-row: 1 / 3;
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 0.1rem;
	}
	/* what a row does not offer keeps its place: the same action is in one column down the list */
	.mx-gap {
		visibility: hidden;
	}
	.mx-accent {
		color: hsl(var(--sc-hue));
	}
	.mx-danger:hover {
		color: hsl(var(--tm-bad)) !important;
	}
	/* a foldable / small tablet: the engines stand for the crew */
	@container mx-list (max-width: 899px) {
		.mx-row {
			grid-template-columns: 2.25rem minmax(0, 1fr) 6.75rem 5.5rem 8rem;
			column-gap: 0.7rem;
		}
		.mx-faces {
			display: none;
		}
	}
	/* a phone: two lines — the ring and the title (with the status, when not done) across the row;
	   then the read-outs and the actions (always shown on touch) */
	@container mx-list (max-width: 599px) {
		.mx-row {
			grid-template-columns: 2.25rem minmax(0, 1fr) auto;
			column-gap: 0.55rem;
			row-gap: 0.1rem;
			padding: 0.55rem 0.45rem 0.45rem 0.65rem;
		}
		.mx-title,
		.mx-row[data-done] .mx-title {
			grid-column: 2 / 4;
		}
		.mx-row:has(.mx-status) .mx-title {
			grid-column: 2;
		}
		.mx-facts,
		.mx-row[data-done] .mx-facts {
			grid-column: 2;
			align-self: center;
		}
		.mx-status {
			grid-column: 3;
			grid-row: 1;
			justify-content: flex-end;
		}
		.mx-crew {
			display: none;
		}
		.mx-acts {
			grid-column: 3;
			grid-row: 2;
			margin-right: -0.15rem;
		}
		.mx-acts :global(.icon-btn) {
			width: 1.9rem;
		}
		.mx-gap {
			display: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.mx-row {
			animation: none;
		}
	}
	.skeleton {
		position: relative;
		overflow: hidden;
	}
	.skeleton::after {
		content: '';
		position: absolute;
		inset: 0;
		background: linear-gradient(90deg, transparent, hsl(var(--tm-line)), transparent);
		animation: skeleton 1.4s ease-in-out infinite;
		animation-delay: calc(var(--i) * 120ms);
	}
	@keyframes skeleton {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(100%);
		}
	}
</style>
