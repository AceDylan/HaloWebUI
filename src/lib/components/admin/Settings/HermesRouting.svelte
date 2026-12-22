<script context="module" lang="ts">
	import type { HermesRoutingSnapshot as RoutingRead } from '$lib/apis/hermes';

	// The last routing read in this tab: coming back to the page shows it at once while a fresh
	// read runs (the gateway takes up to a second to answer, 2026-12-07); see load().
	let lastRouting: RoutingRead | null = null;
	// and HaloWebUI's own default thinking effort, read beside it (getHaloClawConfig)
	let lastHaloEffort = '';
	/** Tests: each mount starts from nothing read. */
	export const forgetLastHermesRouting = () => {
		lastRouting = null;
		lastHaloEffort = '';
	};
</script>

<script lang="ts">
	// 「Hermes 模型」: which model hermes answers with, what it falls back to, and the side
	// models for sub-agents, auxiliary tasks and media. Hermes owns the write and the history
	// (hermes_cli/routing_admin.py); config.yaml stays the one source, so Telegram and the CLI
	// follow the same routing. A save applies from the next message, no restart.
	// 「AGY 优先」 rides along: the HTML card's offiagy model (a HaloWebUI setting) and where team UI
	// tasks start (hermes' halo-teams-runners.json); so do the background runners' own models and
	// the /work workflow. One save bar for all.
	//
	// Layout: the head (title, the gateway's chips, the route map of every lane), then five tabs
	// kept in the address (?tab=, HaloSegTabs): 对话路由, 后台任务, Runner, /work 策略, 模型库. Every
	// draft lives here; the tabs (HermesRouting/*Tab.svelte) edit them through `bind:` and the
	// setters below, and stay mounted while hidden, so switching tabs keeps everything. The
	// save bar lists the unsaved changes by tab and jumps back to each (hermes-routing-nav.ts).
	import { onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import {
		applyHermesModelSync,
		getHermesStatus,
		type HermesModelSyncResult,
		type HermesModelSyncState,
		type HermesStatusSnapshot,
		getHermesAgyPrefs,
		getHermesRouting,
		getHermesRunnerSettings,
		getHermesWorkConfig,
		previewHermesModelSync,
		probeHermesRoutingModel,
		rollbackHermesRouting,
		rollbackHermesWorkConfig,
		workHistory,
		saveHermesAgyPrefs,
		saveHermesRouting,
		saveHermesRunnerSettings,
		saveHermesWorkConfig,
		saveHermesWorkStrategy,
		type HermesAgyPrefs,
		type HermesRouting,
		type HermesRoutingModel,
		type HermesRoutingSnapshot,
		type HermesRunnerRow,
		type HermesRunnerSettings,
		type HermesWorkConfigResponse,
		type WorkPresetKey,
		type WorkStrategy,
		type WorkWorkflowConfig
	} from '$lib/apis/hermes';
	import { rebaseStrategy } from '$lib/utils/work-strategy-rebase';
	import { getHaloClawConfig } from '$lib/apis/haloclaw';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import HaloSegTabs from '$lib/components/common/HaloSegTabs.svelte';
	import { formatError } from '$lib/utils/format-error';
	import { tabFromUrl, urlForTab } from '$lib/utils/url-tab';
	import {
		agyChanges,
		agyDraftFrom,
		diffRouting,
		effortLabel,
		isOAuthModelId,
		isValidMediaTimeout,
		withPrimary,
		workChanges,
		workDraftFrom,
		type AgyDraft
	} from '$lib/utils/hermes-routing';
	import {
		rebaseRunnerDrafts,
		runnerChanges,
		runnerDraftsFrom,
		type RunnerDrafts
	} from '$lib/utils/runner-settings';
	import {
		hasStrategy,
		locateStrategyError,
		strategyChanges,
		strategyDraftFrom,
		strategyPayload
	} from '$lib/utils/work-strategy';
	import {
		HERMES_TABS,
		HERMES_TAB_IDS,
		changeCountsByTab,
		changedLanes,
		hermesChangeItems,
		laneSpot,
		runnerSpot,
		type HermesSpot,
		type HermesTab,
		workSpot
	} from '$lib/utils/hermes-routing-nav';
	import GatewayChips from './HermesRouting/GatewayChips.svelte';
	import RouteMap from './HermesRouting/RouteMap.svelte';
	import ChatRoutingTab from './HermesRouting/ChatRoutingTab.svelte';
	import BackgroundTab from './HermesRouting/BackgroundTab.svelte';
	import RunnersTab from './HermesRouting/RunnersTab.svelte';
	import WorkStrategyTab from './HermesRouting/WorkStrategyTab.svelte';
	import ModelLibraryTab from './HermesRouting/ModelLibraryTab.svelte';
	import SaveBar from './HermesRouting/SaveBar.svelte';
	import './HermesRouting/hermes-routing.css';

	// The gateway's state rides in the head as one row of chips; reading it never holds up
	// (or fails) the routing below.
	let status: HermesStatusSnapshot | null = null;
	let statusLoading = false;
	let statusError = '';

	async function loadStatus() {
		if (statusLoading) return;
		statusLoading = true;
		try {
			status = await getHermesStatus(localStorage.token);
			statusError = '';
		} catch (e) {
			statusError = formatError(e);
		} finally {
			statusLoading = false;
		}
	}

	let loading = true;
	let refreshing = false;
	let routingRefreshing = false;
	let loadError = '';
	let saving = false;
	let snap: HermesRoutingSnapshot | null = null;
	let baseline: HermesRouting | null = null;
	let draft: HermesRouting | null = null;
	let haloEffort = '';
	let conflict = false;
	let confirmRollback = '';
	let confirmTimer: ReturnType<typeof setTimeout> | undefined;
	type ProbeState = { state: 'run' | 'ok' | 'fail'; ms?: number; reply?: string; error?: string };
	let probes: Record<string, ProbeState> = {};
	let agyPrefs: HermesAgyPrefs | null = null;
	let agyDraft: AgyDraft | null = null;
	let agyError = '';
	let agyRefreshing = false;
	// the runners' settings, read when their tab is first opened (Hermes asks every CLI)
	let runnerRows: HermesRunnerRow[] | null = null;
	let runnerDrafts: RunnerDrafts = {};
	let runnerError = '';
	let runnerLoading = false;
	let workRes: HermesWorkConfigResponse | null = null;
	let workDraft: WorkWorkflowConfig | null = null;
	let workError = '';
	let workLoading = false;
	// the /work strategy (version 2) when the gateway has it: its draft, the last save's error,
	// and the place a jump opened in its editor
	let strategyDraft: WorkStrategy | null = null;
	let workSaveError = '';
	let workConflict: HermesWorkConfigResponse | null = null;
	let conflictReadFailed = false;
	let workFocus: { jump: string; n: number } | null = null;
	let selectedOAuthModel = '';
	// UI state that outlives a tab switch: the /work preset being edited, the open
	// auxiliary rows
	let workPreset: WorkPresetKey = 'default';
	let auxOpen: Record<string, boolean> = {};
	// HaloWebUI → Hermes model sync state and inline preview
	let syncState: HermesModelSyncState | null = null;
	let syncPreview: HermesModelSyncResult | null = null;
	let syncPreviewing = false;
	let syncApplying = false;
	let syncError = '';

	const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

	const normalizeRouting = (next: HermesRoutingSnapshot, fallbackEffort: string): HermesRouting => {
		const r = clone(next.routing);
		const effectiveEffort =
			next.halo_reasoning_effort || r.reasoning_effort || fallbackEffort || '';
		if (effectiveEffort) r.reasoning_effort = effectiveEffort;
		r.reasoning_overrides = { ...(r.reasoning_overrides ?? {}) };
		return r;
	};

	const adopt = (next: HermesRoutingSnapshot) => {
		snap = next;
		lastRouting = next;
		if (next.model_sync) {
			const recovered = Boolean(next.model_sync.auto_recovered);
			syncState = next.model_sync;
			if (recovered) {
				toast.success('已自动补同步 HaloWebUI 最新模型到 Hermes');
			}
		}
		if (next.halo_reasoning_effort) haloEffort = next.halo_reasoning_effort;
		baseline = normalizeRouting(next, haloEffort);
		draft = clone(baseline);
		conflict = false;
		const oauth = (next.models ?? []).filter((m) => m.auth_kind === 'oauth');
		if (oauth.length) {
			if (isOAuthModelId(draft.main) && oauth.some((m) => m.id === draft!.main)) {
				selectedOAuthModel = draft.main;
			} else if (!oauth.some((m) => m.id === selectedOAuthModel)) {
				selectedOAuthModel = oauth[0].id;
			}
		} else {
			selectedOAuthModel = '';
		}
	};

	const adoptAgy = (next: HermesAgyPrefs) => {
		agyPrefs = next;
		agyDraft = agyDraftFrom(next);
	};

	const loadAgy = async (opts?: { refresh?: boolean }) => {
		agyError = '';
		try {
			adoptAgy(await getHermesAgyPrefs(localStorage.token, opts));
		} catch (e) {
			agyError = `${(e as Error)?.message ?? e}`;
		}
	};

	/** Values just read or saved; edits not saved yet stay unless *fresh*. */
	const adoptRunners = (next: HermesRunnerSettings, fresh = false) => {
		runnerDrafts =
			runnerRows && !fresh
				? rebaseRunnerDrafts(runnerRows, runnerDrafts, next.runners)
				: runnerDraftsFrom(next.runners);
		runnerRows = next.runners;
		const offiagy = next.runners.find((row) => row.name === 'offiagy');
		if (offiagy && agyPrefs) {
			const saved = [offiagy.model, offiagy.effort].filter(Boolean).join('-');
			agyPrefs = { ...agyPrefs, teams: { ...agyPrefs.teams, offiagy_model: saved } };
		}
	};
	const loadRunners = async (opts?: { refresh?: boolean }) => {
		if (runnerLoading) return;
		runnerLoading = true;
		runnerError = '';
		try {
			adoptRunners(await getHermesRunnerSettings(localStorage.token, opts));
		} catch (e) {
			runnerError = `${(e as Error)?.message ?? e}`;
		}
		runnerLoading = false;
	};

	const strategyOf = (res: HermesWorkConfigResponse) =>
		hasStrategy(res) && res.strategy ? strategyDraftFrom(res.strategy) : null;

	const adoptWork = (next: HermesWorkConfigResponse) => {
		workConflict = null;
		conflictReadFailed = false;
		workDraft = workDraftFrom(next);
		strategyDraft = strategyOf(next);
		workSaveError = '';
		workRes = next;
	};

	/** Back to the /work config before the last save: takes effect at once (Hermes keeps one). */
	const rollbackWork = async () => {
		try {
			adoptWork(await rollbackHermesWorkConfig(localStorage.token));
			toast.success('已回退到上一次保存之前的 /work 配置，之后的新任务按它跑');
		} catch (e) {
			toast.error(`回退没成功：${(e as Error)?.message ?? e}`);
		}
	};

	const changeHistory = async (action: 'restore' | 'mark', id: string, revision: string) => {
		const next = await workHistory(localStorage.token, action, id, revision);
		if (action === 'restore') adoptWork(next);
		else if (strategyDirty && next.save_revision !== workRes?.save_revision) {
			// Another writer may have saved between marking and reading back the label.
			// Don't replace the draft's base revision under it.
			workConflict = next;
		} else workRes = next; // changing a label must not discard an unsaved draft
	};

	// Reading a conflicting version must not adopt it (that would erase the unsaved draft).
	const readConflict = async () => {
		try {
			const next = await getHermesWorkConfig(localStorage.token);
			if (!next.save_revision || !strategyOf(next)) throw new Error('当前网关不支持版本校验');
			workConflict = next;
			conflictReadFailed = false;
		} catch {
			conflictReadFailed = true;
		}
	};
	const loadWork = async () => {
		if (workLoading) return;
		workLoading = true;
		workError = '';
		try {
			adoptWork(await getHermesWorkConfig(localStorage.token));
		} catch (e) {
			workError = `${(e as Error)?.message ?? e}`;
		} finally {
			workLoading = false;
		}
	};

	const refreshAgyModels = async () => {
		if (agyRefreshing) return;
		agyRefreshing = true;
		agyError = '';
		try {
			const next = await getHermesAgyPrefs(localStorage.token, { refresh: true });
			if (agyDirty && agyDraft) {
				agyPrefs = next;
			} else {
				adoptAgy(next);
			}
			const count = next.teams.offiagy_models?.length ?? 0;
			if (next.teams.offiagy_models_error) {
				toast.error(next.teams.offiagy_models_error);
			} else if (next.teams.error) {
				toast.error(next.teams.error);
			} else {
				toast.success(`已刷新 AGY 模型列表（${count} 个）`);
			}
		} catch (e) {
			agyError = `${(e as Error)?.message ?? e}`;
			toast.error(`刷新失败：${agyError}`);
		}
		agyRefreshing = false;
	};

	const load = async (opts?: { refresh?: boolean }) => {
		loading = !snap;
		loadError = '';
		try {
			const next = await getHermesRouting(localStorage.token, opts);
			if (routingDirty && draft) {
				// Editing already began on the copy from the last visit: the draft stays, and so does
				// the revision it was read at unless nothing changed since, so saving a stale draft
				// meets Hermes' revision check instead of overwriting what changed meanwhile.
				if (snap && next.revision === snap.revision) snap = next;
				lastRouting = next;
			} else {
				adopt(next);
			}
		} catch (e) {
			loadError = `${e}`;
		}
		loading = false;
	};

	const refreshRoutingModels = async () => {
		if (routingRefreshing) return;
		routingRefreshing = true;
		try {
			const next = await getHermesRouting(localStorage.token, { refresh: true });
			if (routingDirty && draft) {
				snap = next;
			} else {
				adopt(next);
			}
			const oauthCount = (next.models ?? []).filter((m) => m.auth_kind === 'oauth').length;
			toast.success(`已刷新模型列表（已登录账号模型 ${oauthCount} 个）`);
		} catch (e) {
			toast.error(`刷新失败：${(e as Error)?.message ?? e}`);
		}
		routingRefreshing = false;
	};

	const reloadAll = async () => {
		if (refreshing) return;
		refreshing = true;
		await Promise.all([
			load({ refresh: true }),
			loadAgy(),
			loadWork(),
			loadStatus(),
			...(runnerRows ? [loadRunners({ refresh: true })] : [])
		]);
		refreshing = false;
	};

	const openModelSyncPreview = async (jumpToModels = false) => {
		if (syncPreviewing || syncApplying) return;
		if (jumpToModels) {
			void jumpTo({ tab: 'models', jump: 'models' });
		}
		syncPreviewing = true;
		syncError = '';
		try {
			const res = await previewHermesModelSync(localStorage.token);
			syncPreview = res;
			if (res.sync_state) syncState = res.sync_state;
		} catch (e) {
			syncError = formatError(e);
			toast.error(`同步预览失败：${syncError}`);
		} finally {
			syncPreviewing = false;
		}
	};

	const cancelModelSyncPreview = () => {
		syncPreview = null;
		syncError = '';
	};

	const confirmModelSync = async () => {
		if (syncApplying) return;
		syncApplying = true;
		syncError = '';
		try {
			const res = await applyHermesModelSync(localStorage.token);
			if (res.sync_state) syncState = res.sync_state;
			syncPreview = null;
			await load();
			const parts: string[] = [];
			if (res.added.length) parts.push(`新增 ${res.added.length} 个`);
			if (res.updated.length) parts.push(`更新 ${res.updated.length} 个`);
			if (res.removed.length) parts.push(`删除 ${res.removed.length} 个`);
			const summaryText = parts.length
				? `已同步：${parts.join('、')}`
				: 'Hermes 已与 HaloWebUI 保持一致';
			const protectedNote = res.protected.length
				? `（${res.protected.length} 个因仍在使用已保留）`
				: '';
			toast.success(`${summaryText}${protectedNote}`);
		} catch (e) {
			syncError = formatError(e);
			toast.error(`同步失败：${syncError}`);
		} finally {
			syncApplying = false;
		}
	};

	onMount(() => {
		void loadStatus();
		if (lastRouting) {
			haloEffort = lastHaloEffort;
			adopt(lastRouting);
			loading = false;
		}
		load();
		loadAgy();
		loadWork();
		getHaloClawConfig(localStorage.token)
			.then((cfg) => {
				if (!cfg || typeof cfg !== 'object' || !('default_reasoning_effort' in cfg)) return;
				const eff = String(cfg.default_reasoning_effort ?? '').trim();
				if (!eff) return;
				haloEffort = eff;
				lastHaloEffort = eff;
				if (snap && !snap.halo_reasoning_effort && baseline && draft && !routingDirty) {
					baseline.reasoning_effort = eff;
					draft.reasoning_effort = eff;
					baseline = baseline;
					draft = draft;
				}
			})
			.catch(() => {});
		return () => {
			clearTimeout(confirmTimer);
			clearTimeout(flashTimer);
		};
	});

	$: models = snap?.models ?? [];
	$: customModels = models.filter((m) => m.auth_kind !== 'oauth');
	$: modelIds = models.map((m) => m.id);
	$: mediaModelIds = models.filter((m) => m.media_capable !== false).map((m) => m.id);
	$: modelById = Object.fromEntries(models.map((m) => [m.id, m])) as Record<
		string,
		HermesRoutingModel
	>;
	$: changes = baseline && draft ? diffRouting(baseline, draft) : [];
	$: routingDirty = changes.length > 0;
	$: effortOutOfSync = Boolean(
		snap &&
			haloEffort &&
			snap.routing.reasoning_effort &&
			haloEffort !== snap.routing.reasoning_effort
	);
	$: agy =
		agyPrefs && agyDraft
			? agyChanges(agyDraftFrom(agyPrefs), agyDraft)
			: { update: {}, lines: [] as string[], items: [] };
	$: agyDirty = agy.lines.length > 0;
	$: workDiff =
		workRes && workDraft
			? workChanges(workDraftFrom(workRes), workDraft)
			: { changed: false, lines: [] as string[], items: [] };
	$: workDirty = workDiff.changed;
	$: savedStrategy = workRes ? strategyOf(workRes) : null;
	$: strategyDiff =
		savedStrategy && strategyDraft
			? strategyChanges(savedStrategy, strategyDraft)
			: { changed: false, lines: [] as string[], items: [] };
	$: strategyDirty = strategyDiff.changed;
	$: conflictStrategy = workConflict ? strategyOf(workConflict) : null;
	$: remoteChanges =
		savedStrategy && conflictStrategy ? strategyChanges(savedStrategy, conflictStrategy).lines : [];
	$: rebase =
		savedStrategy && strategyDraft && conflictStrategy
			? rebaseStrategy(savedStrategy, strategyDraft, conflictStrategy)
			: null;
	const resolveConflict = (keep: boolean) => {
		if (!workConflict || !rebase) return;
		const nextDraft = rebase.merged;
		adoptWork(workConflict);
		if (keep) strategyDraft = nextDraft; // still needs a new explicit, revision-checked save
	};
	$: runnerDiff = runnerChanges(runnerRows ?? [], runnerDrafts);
	$: runnersDirty = runnerDiff.items.length > 0;
	$: runnersChanged = new Set(runnerDiff.items.map((item) => item.name));
	$: dirty = routingDirty || agyDirty || workDirty || strategyDirty || runnersDirty;
	// every unsaved change with its tab and block: the save bar's list, the tabs' marks, the
	// route map's changed lanes, the auxiliary rows' marks
	$: changeItems = hermesChangeItems(
		changes,
		agy.items,
		[...workDiff.items, ...strategyDiff.items],
		runnerDiff.items
	);
	$: tabCounts = changeCountsByTab(changeItems);
	$: lanesChanged = changedLanes(changeItems);
	$: auxChanged = new Set(changeItems.map((item) => item.task).filter(Boolean) as string[]);
	$: agyChoices = agyPrefs?.teams.ui_choices ?? [];
	$: uiChain =
		agyChoices.find((c) => c.name === agyDraft?.ui_runner)?.chain ??
		(agyDraft?.ui_runner ? [agyDraft.ui_runner] : []);
	$: mainModel = draft ? modelById[draft.main] : undefined;
	$: mediaTimeoutInvalid = Boolean(draft && !isValidMediaTimeout(draft.media.timeout));
	$: anyProbing = Object.values(probes).some((p) => p.state === 'run');

	const touch = () => (draft = draft);

	const setMain = (id: string) => {
		if (!draft) return;
		draft.main = id;
		draft.fallback = withPrimary(draft.fallback, id);
		// When delegation follows main, its chain cannot contain the new main model either.
		if (!draft.delegation.model) {
			draft.delegation.fallback = withPrimary(draft.delegation.fallback, id);
		}
		if (isOAuthModelId(id)) selectedOAuthModel = id;
		touch();
	};
	const setEffort = (effort: string) => {
		if (!draft) return;
		draft.reasoning_effort = effort;
		touch();
	};
	const setOverride = (key: string, effort: string) => {
		if (!draft) return;
		const next = { ...(draft.reasoning_overrides ?? {}) };
		if (!effort) {
			delete next[key];
		} else {
			next[key] = effort;
		}
		draft.reasoning_overrides = next;
		touch();
	};
	const setDelegation = (id: string) => {
		if (!draft) return;
		draft.delegation.model = id;
		draft.delegation.fallback = withPrimary(draft.delegation.fallback, id || draft.main);
		touch();
	};
	const setAux = (task: string, id: string) => {
		if (!draft) return;
		const row = draft.auxiliary[task];
		row.model = id;
		// Following the main model means following its chain too.
		row.fallback = id ? withPrimary(row.fallback, id) : [];
		touch();
	};

	const discard = () => {
		if (baseline) draft = clone(baseline);
		if (agyPrefs) agyDraft = agyDraftFrom(agyPrefs);
		if (runnerRows) runnerDrafts = runnerDraftsFrom(runnerRows);
		if (workConflict || workRes) adoptWork((workConflict ?? workRes)!);
	};

	const errorStatus = (e: unknown) =>
		e && typeof e === 'object' && 'status' in e ? Number(e.status) || 0 : 0;

	const save = async () => {
		if (
			!snap ||
			!draft ||
			!dirty ||
			mediaTimeoutInvalid ||
			saving ||
			workConflict ||
			conflictReadFailed
		)
			return;
		saving = true;
		let saved = 0;
		const savedSections: string[] = [];
		let savingSection = 'Hermes 路由';
		try {
			if (routingDirty) {
				const payload = clone(draft);
				if (!payload.reasoning_effort) delete payload.reasoning_effort;
				const next = await saveHermesRouting(localStorage.token, payload, snap.revision);
				saved += next.changes?.length ?? 0;
				adopt(next);
				savedSections.push(savingSection);
			}
			if (agyDirty) {
				savingSection = 'AGY 优先';
				const n = agy.lines.length;
				adoptAgy(await saveHermesAgyPrefs(localStorage.token, agy.update));
				saved += n;
				savedSections.push(savingSection);
			}
			if (runnersDirty) {
				savingSection = 'Runner';
				const n = runnerDiff.items.length;
				adoptRunners(await saveHermesRunnerSettings(localStorage.token, runnerDiff.changes), true);
				saved += n;
				savedSections.push(savingSection);
			}
			if (workDirty && workDraft) {
				savingSection = '/work 工作流';
				const n = workDiff.lines.length;
				adoptWork(await saveHermesWorkConfig(localStorage.token, workDraft));
				saved += n;
				savedSections.push(savingSection);
			}
			if (strategyDirty && strategyDraft) {
				savingSection = '/work 策略';
				const n = strategyDiff.lines.length;
				workSaveError = '';
				if (!workRes?.save_revision)
					throw new Error('当前 Hermes 不支持跨端保存校验；请更新插件并重载网关，草稿未发送');
				adoptWork(
					await saveHermesWorkStrategy(
						localStorage.token,
						strategyPayload(strategyDraft),
						workRes.save_revision
					)
				);
				saved += n;
				savedSections.push(savingSection);
			}
			toast.success(saved ? `已保存 ${saved} 处改动，下一次任务起生效` : '没有需要保存的改动');
		} catch (e) {
			if (savingSection === 'Hermes 路由' && errorStatus(e) === 409) conflict = true;
			const msg = `${(e as Error)?.message ?? e}`;
			// changed on the server meanwhile: show the new values, with this page's edits kept
			if (savingSection === 'Runner' && errorStatus(e) === 409) void loadRunners();
			if (savingSection === '/work 策略' && strategyDraft) {
				// Hermes says which profile and step: show it there
				workSaveError = errorStatus(e) === 409 ? '' : msg;
				if (errorStatus(e) === 409) await readConflict();
				const spot = locateStrategyError(msg, strategyDraft.seats);
				void jumpTo(workSpot(spot.preset, spot.jump ?? 'work-strategy'));
			}
			toast.error(
				savedSections.length
					? `${savedSections.join('、')}已保存，${savingSection}保存失败：${msg}`
					: msg
			);
		}
		saving = false;
	};

	const syncEffortNow = async () => {
		if (!snap || !draft || saving || !haloEffort) return;
		saving = true;
		try {
			const next = await saveHermesRouting(
				localStorage.token,
				{ ...clone(draft), reasoning_effort: haloEffort },
				snap.revision
			);
			adopt(next);
			toast.success(`已同步思考强度为「${effortLabel(haloEffort)}」`);
		} catch (e) {
			if (errorStatus(e) === 409) conflict = true;
			toast.error(`${(e as Error)?.message ?? e}`);
		}
		saving = false;
	};

	const askRollback = (id: string) => {
		clearTimeout(confirmTimer);
		confirmRollback = id;
		confirmTimer = setTimeout(() => (confirmRollback = ''), 5000);
	};

	const rollback = async (id: string) => {
		if (!snap) return;
		confirmRollback = '';
		saving = true;
		try {
			const next = await rollbackHermesRouting(localStorage.token, id, snap.revision);
			adopt(next);
			toast.success(
				next.changes?.length ? '已回滚，下一条消息起生效' : '当前已经是那次改动之前的样子'
			);
		} catch (e) {
			if (errorStatus(e) === 409) conflict = true;
			toast.error(`${(e as Error)?.message ?? e}`);
		}
		saving = false;
	};

	const probe = async (id: string) => {
		if (!id) return;
		probes = { ...probes, [id]: { state: 'run' } };
		try {
			const r = await probeHermesRoutingModel(localStorage.token, id);
			probes = {
				...probes,
				[id]: r.ok
					? { state: 'ok', ms: r.latency_ms, reply: r.reply }
					: { state: 'fail', ms: r.latency_ms, error: r.error || '无回复' }
			};
		} catch (e) {
			probes = { ...probes, [id]: { state: 'fail', error: `${(e as Error)?.message ?? e}` } };
		}
	};
	const probeAll = () => {
		if (anyProbing) return;
		const targets = customModels.map((m) => m.id);
		if (draft?.main && isOAuthModelId(draft.main) && !targets.includes(draft.main)) {
			targets.push(draft.main);
		}
		targets.forEach((id) => probe(id));
	};

	const onBeforeUnload = (e: BeforeUnloadEvent) => {
		if (!dirty) return;
		e.preventDefault();
		e.returnValue = '';
	};

	// ---- tabs and jumps ----
	// The tab is the address's (?tab=, the first tab leaves it clean): reload, Back and a shared
	// link land on the same tab.
	$: tab = tabFromUrl($page.url, HERMES_TAB_IDS) as HermesTab;

	$: if (tab === 'runners' && !runnerRows && !runnerError) void loadRunners();

	let scroller: HTMLElement;
	// where the tab strip sits before it sticks (a stuck element's own offsetTop moves with it)
	let dockMark: HTMLElement;
	let dockStuck = false;
	let jumping = false;
	let flashTimer: ReturnType<typeof setTimeout> | undefined;

	// A new tab starts at its top (just under the stuck tab strip), unless a jump is taking
	// the page somewhere in it.
	let shownTab: HermesTab | '' = '';
	$: if (tab !== shownTab) {
		const first = !shownTab;
		shownTab = tab;
		if (!first && !jumping) void tick().then(settleScroll);
	}
	const settleScroll = () => {
		if (!scroller || !dockMark) return;
		if (scroller.scrollTop > dockMark.offsetTop) scroller.scrollTop = dockMark.offsetTop;
	};
	// the strip gets its backing only while content scrolls under it
	const onScroll = () => {
		const stuck = Boolean(dockMark) && scroller.scrollTop > dockMark.offsetTop + 1;
		if (stuck !== dockStuck) dockStuck = stuck;
	};

	const reducedMotion = () =>
		typeof window !== 'undefined' &&
		Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

	/** Open a place on the page: its tab, the preset or row it needs, then scroll there and
	 * light it once. */
	const jumpTo = async (spot: HermesSpot) => {
		jumping = true;
		try {
			if (spot.preset) workPreset = spot.preset;
			if (spot.tab === 'work') workFocus = { jump: spot.jump, n: (workFocus?.n ?? 0) + 1 };
			if (spot.task && !auxOpen[spot.task]) auxOpen = { ...auxOpen, [spot.task]: true };
			if (spot.tab !== tab) {
				await goto(urlForTab($page.url, spot.tab, HERMES_TAB_IDS), {
					replaceState: true,
					noScroll: true,
					keepFocus: true
				});
			}
			await tick();
			const target = scroller?.querySelector<HTMLElement>(`[data-jump="${spot.jump}"]`);
			if (!target) return;
			target.scrollIntoView?.({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' });
			clearTimeout(flashTimer);
			scroller.querySelectorAll('[data-flash]').forEach((el) => el.removeAttribute('data-flash'));
			target.setAttribute('data-flash', '');
			flashTimer = setTimeout(() => target.removeAttribute('data-flash'), 1600);
		} finally {
			jumping = false;
		}
	};
</script>

<svelte:window on:beforeunload={onBeforeUnload} />

<div class="hr-page flex flex-col h-full text-sm" data-halo-mode="hermes" data-hermes-routing>
	<div
		class="hr-scroll relative overflow-y-scroll scrollbar-hidden h-full min-h-0"
		bind:this={scroller}
		on:scroll={onScroll}
		data-hermes-scroll
	>
		<section class="halo-settings-head glass-section hr-headsec">
			<div class="hr-head">
				<div class="glass-icon-badge">
					<svg
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						class="size-[18px]"
						aria-hidden="true"
					>
						<circle cx="12" cy="12" r="3.2" />
						<ellipse cx="12" cy="12" rx="9" ry="3.6" />
						<ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)" />
						<ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(-60 12 12)" />
					</svg>
				</div>
				<div
					class="hr-head-title halo-settings-title text-base font-semibold text-gray-800 dark:text-gray-100"
				>
					Hermes 模型
				</div>
				<button
					type="button"
					class="hr-head-action halo-wb-opt hr-nowrap"
					disabled={refreshing || saving || dirty}
					title={dirty ? '请先保存或放弃当前改动' : '重新读取最新配置和网关状态'}
					on:click={reloadAll}
				>
					{refreshing ? '刷新中…' : '刷新配置'}
				</button>
				<!-- under the title; on a phone across the whole head, not in a column beside the icon -->
				<div class="hr-head-body">
					<p class="halo-settings-desc text-xs text-gray-500 dark:text-gray-400">
						和 Telegram、命令行共用一份配置，保存后下一条消息起生效，不用重启。
					</p>
					<GatewayChips
						{status}
						error={statusError}
						loading={statusLoading}
						on:retry={loadStatus}
					/>
				</div>
			</div>

			{#if !loading && !loadError && snap && draft}
				<RouteMap
					{draft}
					{agyDraft}
					{agyPrefs}
					{uiChain}
					{workDraft}
					strategy={strategyDraft}
					workRunners={workRes?.runners ?? []}
					changed={lanesChanged}
					current={tab}
					on:jump={(e) => jumpTo(laneSpot(e.detail))}
				/>
			{/if}

			{#if syncState?.pending}
				<div class="hr-sync-banner" role="status" data-model-sync-pending>
					<div class="hr-sync-banner-copy">
						<span class="hr-tag hr-tag-warn">待同步</span>
						<span>HaloWebUI 模型或 UA 有改动尚未同步到 Hermes</span>
						{#if syncState.last_error}
							<span class="hr-sync-banner-err" title={syncState.last_error}>
								（上次失败：{syncState.last_error}）
							</span>
						{/if}
					</div>
					<button
						type="button"
						class="hr-mini-btn hr-nowrap"
						disabled={syncPreviewing || syncApplying || saving}
						on:click={() => openModelSyncPreview(true)}
						data-model-sync-pending-btn
					>
						{syncPreviewing ? '检查中…' : '预览并同步'}
					</button>
				</div>
			{/if}
		</section>

		{#if loading}
			<div class="flex items-center justify-center py-10"><Spinner /></div>
		{:else if loadError || !snap || !draft}
			<section class="glass-section p-5" data-hermes-routing-error>
				<p class="text-xs text-rose-600 dark:text-rose-500">读取失败：{loadError}</p>
				<button type="button" class="halo-wb-opt mt-3" on:click={() => load()}>重试</button>
			</section>
		{:else}
			<div class="hr-dock-mark" bind:this={dockMark} aria-hidden="true"></div>
			<div class="hr-dock" data-stuck={dockStuck ? '' : undefined}>
				<HaloSegTabs
					tabs={HERMES_TABS}
					value={tab}
					ariaLabel="Hermes 模型分组"
					className="hr-tabs"
					let:tab={item}
				>
					<span class="min-w-0 truncate">{item.label}</span>
					{#if tabCounts[item.id]}
						<span class="hr-tab-dirty" title="{tabCounts[item.id]} 处未保存的改动"
							>{tabCounts[item.id]}</span
						>
					{/if}
				</HaloSegTabs>
			</div>

			<div
				class="hr-panel"
				role="tabpanel"
				aria-label="对话路由"
				data-tab-panel="chat"
				hidden={tab !== 'chat'}
			>
				<ChatRoutingTab
					bind:draft
					{modelIds}
					{mainModel}
					{haloEffort}
					savedEffort={snap.routing.reasoning_effort ?? ''}
					{effortOutOfSync}
					{dirty}
					{saving}
					{setMain}
					{setEffort}
					{setOverride}
					{syncEffortNow}
				/>
			</div>
			<div
				class="hr-panel"
				role="tabpanel"
				aria-label="后台任务"
				data-tab-panel="background"
				hidden={tab !== 'background'}
			>
				<BackgroundTab
					bind:draft
					bind:agyDraft
					bind:auxOpen
					{modelIds}
					{mediaModelIds}
					{agyPrefs}
					{agyError}
					{agyRefreshing}
					{uiChain}
					{auxChanged}
					{mediaTimeoutInvalid}
					{setDelegation}
					{setAux}
					loadAgy={() => loadAgy()}
					{refreshAgyModels}
					openRunners={() => jumpTo(runnerSpot('offiagy'))}
				/>
			</div>
			<div
				class="hr-panel"
				role="tabpanel"
				aria-label="Runner"
				data-tab-panel="runners"
				hidden={tab !== 'runners'}
			>
				<RunnersTab
					rows={runnerRows}
					bind:drafts={runnerDrafts}
					error={runnerError}
					refreshing={runnerLoading}
					disabled={saving}
					changed={runnersChanged}
					load={() => loadRunners()}
					refresh={() => loadRunners({ refresh: true })}
				/>
			</div>
			<div
				class="hr-panel"
				role="tabpanel"
				aria-label="/work 策略"
				data-tab-panel="work"
				hidden={tab !== 'work'}
			>
				{#if workConflict || conflictReadFailed}
					<div class="hr-sync-preview hr-work-conflict" data-work-conflict role="status">
						<div class="hr-sync-preview-head">
							<span class="hr-model-name">另一处已修改 /work 策略，本页草稿还在</span>
							<span class="hr-tag hr-tag-warn">未保存</span>
						</div>
						{#if workConflict && rebase}
							<div class="hr-sync-groups">
								<div class="hr-sync-group">
									<div class="hr-sync-group-title">
										<span class="hr-tag hr-tag-halo">其他设备的改动 {remoteChanges.length}</span>
									</div>
									<ul class="hr-sync-list">
										{#each remoteChanges as line}<li class="hr-sync-item">{line}</li>{/each}
									</ul>
								</div>
								<div class="hr-sync-group">
									<div class="hr-sync-group-title">
										<span class="hr-tag">本页未保存的改动 {strategyDiff.lines.length}</span>
									</div>
									<ul class="hr-sync-list">
										{#each strategyDiff.lines as line}<li class="hr-sync-item">{line}</li>{/each}
									</ul>
								</div>
							</div>
							{#if rebase.overlaps.length}
								<p class="hr-note hr-note-warn">
									以下设置两边都改了，合并时采用其他设备的值：{rebase.overlaps.join(
										'、'
									)}。可在合并后重新编辑。
								</p>
							{/if}
							<div class="hr-sync-actions">
								<button
									class="hr-mini-btn"
									type="button"
									data-work-take-latest
									on:click={() => resolveConflict(false)}>放弃本页策略改动，采用新版</button
								>
								<button
									class="halo-wb-opt hr-nowrap"
									type="button"
									data-work-rebase
									on:click={() => resolveConflict(true)}>合并未冲突的改动到草稿</button
								>
							</div>
						{:else}
							<div class="hr-sync-actions">
								<button class="hr-mini-btn" type="button" on:click={readConflict}
									>重新读取新版以比较</button
								>
							</div>
						{/if}
					</div>
				{/if}
				{#if workRes && !hasStrategy(workRes)}
					<p class="hr-note hr-note-warn">
						旧版工作流不支持跨设备保存校验，请勿同时在其他设备编辑。
					</p>
				{/if}
				<WorkStrategyTab
					response={workRes}
					bind:draft={workDraft}
					bind:strategy={strategyDraft}
					bind:activePreset={workPreset}
					focus={workFocus}
					changes={strategyDiff.items}
					saveError={workSaveError}
					error={workError}
					disabled={saving || workLoading}
					retry={loadWork}
					rollback={rollbackWork}
					{changeHistory}
					on:jump={(e) => jumpTo(workSpot(e.detail.preset, e.detail.jump))}
				/>
			</div>
			<div
				class="hr-panel"
				role="tabpanel"
				aria-label="模型库"
				data-tab-panel="models"
				hidden={tab !== 'models'}
			>
				<ModelLibraryTab
					{models}
					authProviders={snap.auth_providers ?? []}
					history={snap.history}
					{probes}
					bind:selectedOAuthModel
					main={draft.main}
					{routingRefreshing}
					{confirmRollback}
					{saving}
					{dirty}
					{syncState}
					{syncPreview}
					{syncPreviewing}
					{syncApplying}
					{syncError}
					{probe}
					{probeAll}
					{refreshRoutingModels}
					{setMain}
					{askRollback}
					{rollback}
					openModelSyncPreview={() => openModelSyncPreview(false)}
					{cancelModelSyncPreview}
					{confirmModelSync}
				/>
			</div>
		{/if}
	</div>

	{#if snap && draft}
		<SaveBar
			items={changeItems}
			{saving}
			{conflict}
			{mediaTimeoutInvalid}
			workConflict={Boolean(workConflict || conflictReadFailed)}
			on:save={save}
			on:discard={discard}
			on:reload={reloadAll}
			on:jump={(e) => jumpTo(e.detail)}
		/>
	{/if}
</div>
