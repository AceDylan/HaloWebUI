import { WEBUI_API_BASE_URL, WEBUI_BASE_URL } from '$lib/constants';
import type { AssistantChoice } from '$lib/apis/assistant-library';
import type { ModeCard } from '$lib/apis/discussions';
import type { DecisionTrace } from '$lib/apis/decision-model';

/** 协作台 (agent teams) API — see backend/open_webui/routers/teams.py. */

/** A Hermes agent, or one of the runners Hermes drives (each brings its own model and account). */
export type TeamExecutor =
	| 'hermes'
	| 'reclaude'
	| 'cchclaude'
	| 'anyclaude'
	| 'officlaude'
	| 'codex'
	| 'agy'
	| 'offiagy';

/** What a member's work is, which decides the runner it starts on (see the plugin's runners.py). */
export type TaskKind = 'code' | 'codex' | 'ui' | 'complex' | 'research' | 'writing' | 'image';

/** Collaboration workflow preset: free-form lead planning vs multi-model dev pipeline; `work` is
 * the `/work` command's fixed flow (AGY plans → Codex builds → Claude reviews and fixes → release). */
export type TeamWorkflow = 'auto' | 'dev_pipeline' | 'dev_lite' | 'work';
export type WorkPreset = '' | 'deep' | 'fast';

/** The assistant the lead staffed a member with: one of the user's (助手库, `model:<id>`), a
 * built-in template (`builtin:<id>`, src/lib/data/agents-zh.json), or one it proposes to create.
 * Plans from before the library carry only {id, name, emoji, kind, description} of a template. */
export type AssistantRef = {
	id: string;
	name: string;
	emoji?: string;
	kind?: TaskKind;
	description?: string;
	/** `model:<id>` / `builtin:<id>`; empty for a new one. */
	ref?: string;
	domain?: string;
	/** What approval will do: use / template as it is, update (a new version), create (saved),
	 * temporary (this team only). */
	action?: 'use' | 'template' | 'update' | 'create' | 'temporary';
	/** The lead's one sentence on why it fits. */
	reason?: string;
	/** Why it is not quite what the lead asked for (limits, permissions, an existing namesake). */
	note?: string;
	/** Key into the plan's assistant_proposals (update / create / temporary). */
	proposal?: string;
	/** The library version the lead read (or, once started, the version the member works with). */
	version?: number | null;
};

/** An upgrade or a new assistant the lead proposes — recorded only; written at approval. */
export type AssistantProposal = {
	key: string;
	action: 'update' | 'create' | 'temporary';
	/** The assistant an upgrade rewrites (`model:<id>`). */
	ref?: string;
	name: string;
	emoji?: string;
	domain?: string;
	description?: string;
	/** The complete new system prompt. */
	system_prompt: string;
	/** One line: what it can do now. */
	change?: string;
	from?: string;
	version?: number | null;
};

/** What approval did with each member's assistant (`team:<id>` is the run in the library). */
export type AssistantsApplied = {
	run_ref: string;
	at: number;
	members: Record<string, AssistantChoice>;
};

export type TeamPlanMember = {
	name: string;
	role: string;
	/** Where the member's runner chain starts: the user's / the goal's choice, else the kind's default. */
	executor: TeamExecutor;
	focus?: string;
	kind?: TaskKind;
	assistant?: AssistantRef | null;
	/** The user asked for this assistant (「用于协作」). */
	assistant_preferred?: boolean;
	/** Live members: why the planned assistant is not used (it was gone at approval). */
	assistant_note?: string;
	/** auto = picked by task kind; goal = named in the goal; user = changed by the user;
	 * decision = picked by the user's 辅助决策模型. */
	executor_source?: 'auto' | 'goal' | 'user' | 'decision';
	/** The kind's default runner. */
	recommended?: TeamExecutor;
	/** The runner that will actually run it now (null: nothing on the chain is available). */
	runner?: TeamExecutor | null;
	/** Why runner differs from executor. */
	runner_note?: string;
	/** The model the member runs on whenever it runs on Hermes (its own runner or the fallback). */
	model?: string;
	/** lead = the lead recommended it; default = Hermes' default model; user = you picked it;
	 * decision = the 辅助决策模型 picked it. */
	model_source?: 'lead' | 'default' | 'user' | 'decision';
	/** What the lead recommended (「恢复推荐」 goes back to it). */
	model_recommended?: string;
};

/** A model Hermes has configured that a Hermes member can run on. */
export type HermesModel = { model: string; default: boolean; hint: string };

export type LeadModel = {
	model: string;
	source?: string;
	label?: string;
	fallback_from?: string[];
	fallback_reason?: string;
	fallbacks?: string[];
	/** The model this team asked for (when not Hermes' default). */
	requested?: string;
	/** Models Hermes has configured that the lead can use (the default first). */
	choices?: string[];
};

export type TeamPlanTask = {
	key: string;
	title: string;
	description: string;
	member: string;
	depends_on: string[];
};

export type TeamPlan = {
	title: string;
	summary?: string;
	lead?: { name: string; role: string; model?: string };
	lead_model?: LeadModel;
	/** 辅助决策模型: which model picked members' executors / models / assistants, or why not. */
	decider?: DecisionTrace | null;
	members: TeamPlanMember[];
	tasks: TeamPlanTask[];
	layers?: string[][];
	max_parallel?: number;
	widest_layer?: number;
	executors?: TeamExecutor[];
	/** Optional workflow template & promotion metadata. */
	workflow?: TeamWorkflow;
	promoted_from?: string | null;
	work_preset?: 'deep' | 'fast' | null;
	codex_review?: boolean;
	runner_prefs?: Record<string, string>;
	/** Project teams: false = an analysis only, nothing to ship. */
	repo_change?: boolean;
	/** Where the team will work: a git repository (``auto``: the goal named it). */
	project?: {
		path: string;
		name: string;
		branch?: string;
		head?: string;
		dirty?: boolean;
		auto?: boolean;
		deploy_profile?: DeployProfile;
	} | null;
	/** About how long the plan takes once approved (tasks, result, acceptance), from this machine's history. */
	estimate?: StageEta | null;
	/** quick: the lead read the goal as one simple question / fact check — one member answers it directly. */
	effort?: 'quick';
	/** Upgrades and new assistants the lead proposes (written only when the plan is approved). */
	assistant_proposals?: AssistantProposal[];
	/** may_write false: upgrades and new assistants are for this team only. */
	assistant_library?: { may_write: boolean };
	/** Once approved: what was used, upgraded or created per member. */
	assistants_applied?: AssistantsApplied | null;
};

export type TeamStatus =
	| 'planning'
	| 'plan_ready'
	| 'plan_failed'
	| 'starting'
	| 'start_failed'
	| 'running'
	| 'cancelled';

/** 阶段: where a team stands — the same keys for every status (HaloWebUI knows planning /
 *  approval / starting itself, Hermes the rest). */
export type StageKey =
	| 'planning'
	| 'approval'
	| 'starting'
	| 'running'
	| 'attention'
	| 'paused'
	| 'concluding'
	| 'illustrating'
	| 'checking'
	| 'archiving'
	| 'deploying'
	| 'done'
	| 'stopped'
	| 'plan_failed'
	| 'start_failed'
	| 'cancelled';

/** An estimate in seconds, counted from the stage's `at` (high: the slow end). */
export type StageEta = { seconds: number; high?: number; overtime?: boolean; basis?: string };

export type StageRunningLine = {
	key: string;
	member: string;
	executor?: string;
	model?: string;
	title?: string;
	/** what the member is doing now (its latest tool call / runner event) */
	text: string;
	/** when that happened, and when the task's current attempt started */
	at?: number | null;
	since?: number | null;
	/** how long this kind of task usually takes here (median / slow end) */
	typical?: number;
	typical_high?: number;
};

/** A finished team's release that did not go out and waits for you (`recovering`: goes on by itself). */
export type ReleaseState = 'held' | 'skipped' | 'failed' | 'interrupted' | 'recovering';
export type TeamRelease = {
	state: ReleaseState;
	label: string;
	reason?: string;
	/** what the acceptance held it back for */
	gaps?: { title: string; result?: 'fail' | 'unverified'; detail?: string }[];
	gaps_total?: number;
};

export type TeamStage = {
	key: StageKey;
	label?: string;
	/** one line: what is happening right now */
	now?: string;
	/** when this stage's numbers were computed (epoch seconds) and when the stage began */
	at?: number;
	started_at?: number | null;
	eta?: StageEta | null;
	/** plan ready: about how long the plan takes once approved */
	after_approval?: StageEta | null;
	steps?: {
		key: 'plan' | 'approve' | 'run' | 'conclude' | 'check';
		state: 'done' | 'active' | 'pending';
	}[];
	running?: StageRunningLine[];
	done?: number;
	total?: number;
	model?: string | null;
	attempt?: number | null;
	task?: string;
	/** `done`, but what it made is not out yet */
	release?: TeamRelease;
};

/** What the team list carries of a stage. */
export type StageBrief = {
	key: StageKey;
	label?: string;
	now?: string;
	at?: number;
	started_at?: number;
	eta?: number;
	eta_high?: number;
	overtime?: boolean;
	after_approval?: number;
	after_approval_high?: number;
	release?: ReleaseState;
};

export type DeployProfile = {
	configured: boolean;
	label: string;
	has_ci: boolean;
	has_command: boolean;
	has_verify?: boolean;
	codex_review?: boolean;
	cleanup: boolean;
	/** Set when the project's deploy entry point is missing: shipping is refused instead of push-only. */
	blocked?: string;
};

export type DeployStep = {
	key: 'review' | 'merge' | 'push' | 'ci' | 'deploy' | 'cleanup' | 'verify' | string;
	label: string;
	status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
	detail?: string;
	at?: number;
};

export type TeamDeployState = {
	status: 'running' | 'interrupted' | 'succeeded' | 'failed' | 'skipped';
	by?: 'auto' | 'user' | 'telegram' | string;
	step?: string;
	steps?: DeployStep[];
	started_at?: number;
	finished_at?: number | null;
	seconds?: number | null;
	sha?: string;
	base_branch?: string;
	ci_url?: string;
	ci_run_id?: number | null;
	cleanup?: boolean;
	codex_review?: boolean;
	error?: string;
	note?: string;
	log?: string;
	profile_label?: string;
	/** The id of the quota pause the release stands in (its review or repair ran out of quota). */
	quota_hold?: string;
	/** The user ended the release at a quota pause. */
	ended_by_user?: boolean;
	/** An automatic release held because the acceptance left something open: the user decides. */
	hold?: 'acceptance';
};

export type TeamVaultMode = 'legacy' | 'reference' | 'off';

/** 「挑一遍」: what models of other companies found in the plan that waits for approval. */
export type PlanCritiqueItem = {
	id: string;
	kind: 'missing' | 'extra' | 'change';
	/** The task it is about ("" = the plan as a whole). */
	task: string;
	problem: string;
	fix: string;
	by: string[];
};
export type PlanCritique = {
	status: 'running' | 'done' | 'failed';
	started_at?: number | null;
	reviewers?: string[] | null;
	items?: PlanCritiqueItem[] | null;
	error?: string | null;
};

export type Team = {
	vault_mode?: TeamVaultMode;
	id: string;
	chat_id: string | null;
	title: string;
	goal: string;
	status: TeamStatus;
	phase: string | null;
	plan?: TeamPlan | null;
	/** Of the plan on screen; gone once the lead plans again. */
	plan_critique?: PlanCritique | null;
	auto_deploy?: boolean;
	delivery_policy?: 'manual'|'analysis'|'auto'|null;
	workflow?: TeamWorkflow;
	promoted_from?: string | null;
	work_preset?: 'deep' | 'fast' | null;
	runner_prefs?: Record<string, string>;
	error: string | null;
	board: string | null;
	created_at: number;
	updated_at: number;
	approved_at: number | null;
	finished_at: number | null;
	member_count: number;
	task_count: number;
	executors: TeamExecutor[];
	/** The model this team asked the lead to use (null = Hermes' default). */
	lead_model?: string | null;
	/** Tasks done / running / needing you / total, as last read from Hermes (running teams). */
	progress?: {
		done: number;
		running: number;
		attention: number;
		total: number;
		/** tasks paused on a spent quota: waiting for your choice / for the reset */
		quota?: { ask: number; waiting: number };
		/** finished, but its release did not go out and waits for you */
		release?: { state: ReleaseState; label: string; reason?: string };
	} | null;
	/** Nothing runs in it (never approved, cancelled, failed or finished): it can be removed. */
	deletable?: boolean;
	/** Who is on the team (list view: names and roles only). */
	roster?: { name: string; role: string }[];
	/** Started outside the browser ("telegram": with /team in Hermes' Telegram chat). */
	origin?: string | null;
	/** 「直接开始」: the plan was (or will be) approved as soon as it was ready. */
	auto_start?: boolean;
	/** The git repository the plan works in (its own branch), when it is a project team. */
	project?: { name: string; path: string } | null;
	/** Where the conclusion went: the version (generated_at) posted to the team's chat / saved
	 *  in the user's 「协作结论」 knowledge base. */
	outputs?: {
		knowledge: { id: string; generated_at: number } | null;
		chat_posted: { generated_at: number; message_id?: string } | null;
	};
	/** list only: the stage of a team at work (and of one that just finished) */
	stage?: StageBrief;
	/** Names of the files given with the goal (in the workspace's inputs/ once it starts). */
	inputs?: string[];
	input_receipt?: { state: 'blocked' | 'delivered'; key?: string | null; expected: number; received: number; missing?: { slot: number; name: string; reason: string }[] };
	/** 「用于协作」: assistants the user asked a member to use (model:<id> / builtin:<id>). */
	preferred_assistants?: string[];
	/** 再来一次: the team this one repeats (its goal and plan, no new planning). */
	repeat_of?: string | null;
	/** Started by a 定时 of the team it repeats. */
	scheduled?: boolean;
	/** One repository's part of a 跨项目协作 (key "acceptance": its joint acceptance). */
	group?: { id: string; key: string; name?: string; title?: string } | null;
};

/** 协作台定时: the team runs again (直接开始) every day / week / month at a time. */
export type TeamScheduleFreq = 'daily' | 'weekly' | 'monthly';
export type TeamSchedule = {
	schedule_id: string;
	rule_revision: string;
	team_id: string;
	freq: TeamScheduleFreq;
	/** "HH:MM" in ``tz`` */
	time: string;
	/** weekly: 0 = Monday … 6 = Sunday */
	weekday: number | null;
	/** monthly: 1-28 */
	day: number | null;
	tz: string;
	enabled: boolean;
	/** seconds */
	next_run_at: number | null;
	last_run_at: number | null;
	last_team_id: string | null;
	last_error: string | null;
	/** 每天 09:00 / 每周一 09:00 / 每月 1 号 09:00 */
	label: string;
};
export type TeamScheduleInput = (
	| { schedule_id: null; rule_revision?: never }
	| { schedule_id: string; rule_revision: string }
) & {
	freq: TeamScheduleFreq;
	time: string;
	weekday?: number | null;
	day?: number | null;
	tz?: string;
	enabled?: boolean;
};
export type TeamScheduleOccurrence = {
	due_at: number;
	outcome: 'unknown' | 'started' | 'failed' | 'waiting' | 'planning' | 'skipped';
	team_id: string | null;
	detail: string | null;
};
export type TeamScheduleListItem = TeamSchedule & {
	/** Automatic triggers only. Absent on older servers: they never claimed to track history. */
	occurrences?: TeamScheduleOccurrence[];
	team: { id: string; title: string; goal: string };
	last_team: { id: string; title: string; status: TeamStatus; phase: string | null; chat_id: string | null } | null;
};

export type SubStatus =
	| 'queued'
	| 'waiting_deps'
	| 'running'
	/** paused on a spent quota: waiting for your choice / for the reset you picked / kept paused by you */
	| 'quota_ask'
	| 'quota_wait'
	| 'quota_paused'
	| 'waiting_user'
	| 'failed'
	| 'blocked'
	| 'stopped'
	| 'done'
	| 'review'
	| 'triage'
	| 'scheduled'
	| 'archived';

export type LiveTask = {
	id: string;
	key: string;
	seq: number;
	title: string;
	member: string;
	executor: TeamExecutor;
	/** The model a Hermes worker runs this task on (pinned from its member when it was created). */
	model?: string;
	status: string;
	sub_status: SubStatus;
	parents: string[];
	children: string[];
	created_at: number;
	started_at: number | null;
	completed_at: number | null;
	attempts: number;
	/** of those, the ones that crashed, timed out or gave up (absent from an older plugin) */
	failed_runs?: number;
	current_run: Record<string, any> | null;
	result: string;
	block_reason: string;
	consecutive_failures: number;
	/** Where the task's runner chain starts (the member's choice) and how it got to executor. */
	chosen?: TeamExecutor;
	chosen_by?: 'auto' | 'goal' | 'user' | 'lead';
	trail?: RunnerStep[];
	pending_fallback?: RunnerStep | null;
	/** The lead's reading of a failed / blocked task's current attempt, with one suggested action. */
	diagnosis?: TaskDiagnosis;
	/** 额度受限: the pause this task is in, until the user decides. */
	quota?: QuotaHold;
	/** The last 换人: who took over from whom, and the summary written for the new runner. */
	handoff?: { path?: string; from?: string; to?: string; at?: number } | null;
	/** The user ended this task at a quota pause (what it had done is kept). */
	terminated?: boolean;
};

// --- 额度决策 ---------------------------------------------------------------------------------

export type QuotaAction = 'wait' | 'retry' | 'switch' | 'keep' | 'terminate';

/** One pause on a spent quota: a task of a team, or its release pipeline (task_id "release"). */
export type QuotaHold = {
	id: string;
	task_id: string;
	key?: string;
	member?: string;
	title?: string;
	/** ask: waiting for you · waiting: goes on after the reset · paused: you keep it paused */
	state: 'ask' | 'waiting' | 'paused';
	phase?: string;
	step?: string;
	runner: string;
	runner_label?: string;
	/** the account (and model) that is spent: holds that share it are one notice */
	group: string;
	window?: string;
	window_label?: string;
	model?: string;
	reason?: string;
	status?: string;
	/** seconds; missing when the runner did not say */
	reset_at?: number | null;
	next_check?: number | null;
	check_minutes?: number;
	rounds?: number;
	created_at?: number;
	/** the original conversation can go on (else the task starts over in the kept workspace) */
	session?: boolean;
	progress?: { done?: string[]; open?: string[] };
	/** the commit its unfinished changes were kept in ('' = there was nothing to commit) */
	saved?: string;
	decided_by?: string;
	decided_via?: 'web' | 'telegram' | 'qq' | 'auto' | string;
	decided_at?: number;
	note?: string;
	/** the step's configured backups, in order: suggested first when you pick another runner */
	backup?: string[];
	text?: string;
	/** only in the list over all teams */
	team_id?: string;
	team_title?: string;
	project?: string;
};

export type QuotaRunner = {
	name: string;
	label: string;
	family?: string;
	engine?: string;
	/** green: can take over · red: spent · grey: cannot work now · white: not known */
	light: 'green' | 'red' | 'grey' | 'white';
	text: string;
	available: boolean;
	/** one run of it can be given another model */
	takes_model?: boolean;
	/** what it can be switched to, when its list is known (else the model is typed) */
	models?: { id: string; name?: string }[];
	remaining?: number | null;
	reset_at?: number | null;
	windows?: Record<string, unknown>[];
	checked_at?: number;
};

export type QuotaDecision = {
	action: QuotaAction;
	/** missing: every pause of the team that waits for a decision */
	holds?: { task_id: string; hold_id: string }[];
	runner?: string;
	model?: string;
	/** switch: this task only, or every later task of the round that would use the runner */
	scope?: 'task' | 'round';
	/** wait without a known reset: how often to look */
	check_minutes?: number;
};

export type QuotaDecisionResult = {
	results: { task_id: string; key: string; ok: boolean; changed: boolean; message: string }[];
	holds: QuotaHold[];
};

export type DiagnosisAction = 'retry' | 'retry_with_note' | 'switch_runner' | 'skip' | 'ask_user';

export type TaskDiagnosis = {
	status: 'thinking' | 'ready' | 'failed';
	cause?: string;
	action?: DiagnosisAction;
	action_label?: string;
	note?: string;
	runner?: TeamExecutor;
	model?: string;
	error?: string;
	applied_at?: number;
};

/** A plan change the lead proposes after 对负责人说 (nothing changes until it is applied). */
export type ChangeProposal = {
	reply: string;
	add_members: (TeamPlanMember & { runner?: TeamExecutor; runner_note?: string })[];
	add_tasks: {
		key: string;
		title: string;
		description: string;
		member: string;
		depends_on: string[];
	}[];
	cancel_tasks: { key: string; task_id: string; title: string; state: string }[];
	edit_tasks: {
		key: string;
		task_id: string;
		title: string;
		description: string;
		retry: boolean;
		member?: string;
	}[];
	notes: string[];
};

export type TeamChangeRequest = {
	id: string;
	/** thinking → ready (a change to apply) | answered (a reply only) | failed; then applied / discarded */
	status: 'thinking' | 'ready' | 'answered' | 'failed' | 'applied' | 'discarded' | 'superseded';
	text: string;
	by?: string;
	via?: 'web' | 'telegram';
	source?: 'user' | 'acceptance';
	requested_at: number;
	proposal?: ChangeProposal;
	model?: string;
	error?: string;
	decided_at?: number;
	decided_by?: string;
	applied?: { added: string[]; members: string[]; cancelled: string[]; edited: string[] };
};

export type AcceptanceEvidence = {
	kind: 'test' | 'screenshot' | 'review' | 'code' | 'result';
	text?: string;
	/** in the team's directory; only what is under .halo/evidence/ outlives a release */
	path?: string;
};

/** One requirement of the goal, judged on its own. */
export type AcceptanceItem = {
	title: string;
	result: 'pass' | 'fail' | 'unverified';
	evidence?: AcceptanceEvidence[];
	/** why it did not pass, and what to do */
	detail?: string;
	/** missing / unverified hold an automatic release; after_release is looked at once it is live */
	grade?: 'missing' | 'unverified' | 'after_release' | 'minor';
	/** judged on the live service after the release */
	online?: boolean;
};

export type Acceptance = {
	status: 'checking' | 'ready' | 'failed';
	verdict?: 'met' | 'partial' | 'unmet';
	summary?: string;
	/** (missing on teams judged before every requirement had its own result) */
	items?: AcceptanceItem[];
	gaps?: { title: string; detail: string; grade?: AcceptanceItem['grade'] }[];
	/** times the team went back to work on what the check found missing, by itself */
	refills?: { at: number; tasks?: string[]; titles?: string[] }[];
	/** the look at the live service after the release */
	online?: { status: 'running' | 'done' | 'failed'; failed?: number; open?: number; error?: string; at?: number };
	model?: string;
	error?: string;
	at?: number;
};

/** One move of a task to another runner. */
export type RunnerStep = {
	from: TeamExecutor;
	to: TeamExecutor | null;
	reason: string;
	at: number;
	phase: 'plan' | 'launch' | 'runtime' | 'retry' | 'user' | 'lead';
	fail_kind?: string;
};

export type VaultArchive = {
	status: 'pending' | 'running' | 'saved' | 'skipped' | 'failed';
	action?: 'create' | 'update' | 'append';
	path?: string;
	reason?: string;
	error?: string;
	model?: string;
	started_at?: number;
	at?: number;
};

export type ConclusionEntry = {
	/** outdated: the team got new work after this report; it is rewritten when the team finishes again */
	status?: 'generating' | 'ready' | 'failed' | 'outdated';
	source?: 'lead' | 'assembled';
	model?: string;
	model_label?: string;
	fallback_reason?: string;
	generated_at?: number;
	started_at?: number;
	seconds?: number;
	chars?: number;
	tasks_done?: number;
	tasks_total?: number;
	by?: string;
	error?: string;
	acceptance?: Acceptance;
	vault_archive?: VaultArchive | null;
	/** 2: the conclusion is the task's complete result (older ones were a report about the work) */
	format?: number;
	/** workspace files the lead placed in the result in full */
	included?: string[];
	illustration?: ConclusionIllustration | null;
};

export type WorkspaceFile = {
	path: string;
	size: number;
	mtime: number;
	kind: 'image' | 'text' | 'binary';
};

export type TeamConclusion = {
	status: 'none' | 'generating' | 'ready' | 'failed' | 'outdated';
	entry: ConclusionEntry;
	markdown: string;
	tasks: {
		id: string;
		key: string;
		title: string;
		member: string;
		executor: string;
		status: string;
		result: string;
		error: string;
		attempts: number;
	}[];
	files: WorkspaceFile[];
	workspace?: string;
	/** 结论卡片 of this written version (utils/mode_card.py), once it is designed. */
	card?: ModeCard | null;
};

export type RunnerLayer = { layer: string; ok: boolean; detail: string };

export type RunnerInfo = {
	name: TeamExecutor;
	label: string;
	engine: string;
	family?: string;
	note: string;
	native: boolean;
	quota_wait: boolean;
	available: boolean;
	state: string;
	reason: string;
	resume_at?: string | null;
	checked_at: number;
	layers: RunnerLayer[];
};

export type TeamsMeta = {
	lead_model: LeadModel;
	/** Models a Hermes member can run on (the default first). */
	hermes_models?: HermesModel[];
	registry: {
		runners: RunnerInfo[];
		kinds: { value: TaskKind; label: string; hint: string; default: TeamExecutor }[];
		order: TeamExecutor[];
		families?: Record<string, TeamExecutor[]>;
		family_labels?: Record<string, string>;
		cache_seconds: number;
	};
	assistants: AssistantRef[];
	/** Members the host runs at the same time (an older plugin does not say). */
	parallel_cap?: number;
	/** Git repositories on the Hermes host a team can work in (its own branch, a worktree). */
	projects?: { path: string; name: string; aliases: string[] }[];
	/** The user's own image templates (HaloWebUI 生图模板): styles 「为结果配图」 can draw in. */
	image_templates?: ImageTemplateRef[];
};

export type ImageTemplateRef = { id: string; name: string; tags?: string[]; aspect?: string };

/** 「为结果配图」: a gpt-image picture for the result, placed under its title. */
export type ConclusionIllustration = {
	status: 'generating' | 'ready' | 'failed';
	path?: string;
	prompt_path?: string;
	template?: string;
	started_at?: number;
	at?: number;
	seconds?: number;
	error?: string;
	step?: 'condense' | 'draw' | '';
	/** 'auto': drawn on its own right after the lead wrote the conclusion. */
	by?: 'auto' | 'user';
};

export type LiveMember = TeamPlanMember & {
	status: string;
	task_ids: string[];
	current_task: string | null;
};

export type LiveSnapshot = {
	team: {
		team_id: string;
		board: string;
		title: string;
		goal: string;
		summary: string;
		chat_id: string;
		workspace: string;
		state: string;
		archived: boolean;
		phase: string;
		created_at: number;
		approved_at: number;
		completed_at: number | null;
		stopped_at: number | null;
		stop_confirmed?: boolean;
		unconfirmed_tasks?: PendingTeamStop[];
		max_parallel: number;
		lead: { name: string; role: string; status: string; model?: string };
		lead_model?: LeadModel;
		conclusion?: ConclusionEntry;
		/** How many times new work reopened the finished team. */
		round?: number;
		/** A project team that changed nothing: its branch was cleaned up, no 变更 to show. */
		project_cleaned?: boolean;
		/** Whether this project team auto-merges, pushes, deploys and cleans up on completion. */
		auto_deploy?: boolean;
		workflow?: TeamWorkflow;
		promoted_from?: string | null;
		work_preset?: 'deep' | 'fast' | null;
		runner_prefs?: Record<string, string>;
		/** Live / latest push-and-deploy pipeline status for a project team. */
		deploy?: TeamDeployState | null;
		/** The open 对负责人说 request / proposal, and the latest decided ones. */
		change?: TeamChangeRequest | null;
		changes_log?: TeamChangeRequest[];
		/** 阶段 + what is happening now + estimate (Hermes' view of a started team) */
		stage?: TeamStage | null;
		/** 额度受限: every pause of the team (its tasks, and its release). */
		quota_holds?: QuotaHold[];
	};
	members: LiveMember[];
	tasks: LiveTask[];
	counts: Record<string, number>;
	latest_seq: number;
	generated_at: number;
};

export type TeamEvent = {
	id: string;
	seq: number;
	ts: number;
	task_id: string | null;
	key: string | null;
	member: string | null;
	kind: string;
	run_id: number | null;
	type:
		| 'status'
		| 'attempt'
		| 'message'
		| 'handoff'
		| 'tool'
		| 'subagent'
		| 'delivery'
		| 'runner'
		| 'team';
	text?: string;
	status?: string | null;
	sub_status?: string | null;
	who?: 'user' | 'member' | 'system' | 'lead';
	author?: string;
	data?: Record<string, any>;
};

export type TeamEventsPage = {
	events: TeamEvent[];
	next_after: number;
	has_more: boolean;
	latest_seq: number;
	total_raw_events?: number;
	truncated?: boolean;
	reconcile: { task_id: string; key: string; history: string | null; live: string }[];
};

export type TaskAttempt = {
	n: number;
	id: number;
	status: string;
	outcome: string | null;
	started_at: number;
	ended_at: number | null;
	summary: string;
	error: string;
	runner?: string;
	runner_run_id?: string;
	runner_phase?: string;
	resume_at?: string;
	question?: string;
	parent_runner_run_id?: string;
};

export type TaskDetail = {
	task_id: string;
	key: string;
	member: string;
	executor: TeamExecutor;
	title: string;
	body: string;
	status: string;
	result: string;
	runner?: { chosen: TeamExecutor; chosen_by: string; actual: TeamExecutor; trail: RunnerStep[] };
	attempts: TaskAttempt[];
	comments: { id: number; who: string; author: string; text: string; created_at: number }[];
	log?: { text: string; source: string; truncated?: boolean; note?: string };
};

export class TeamsApiError extends Error {
	status: number;
	constructor(status: number, detail: string) {
		super(detail);
		this.name = 'TeamsApiError';
		this.status = status;
	}
}

const headers = (token: string) => ({
	Accept: 'application/json',
	'Content-Type': 'application/json',
	authorization: `Bearer ${token}`
});

const request = async <T>(
	token: string,
	method: string,
	path: string,
	body?: unknown
): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/teams${path}`, {
		method,
		headers: headers(token),
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	if (!res.ok) {
		const data = await res.json().catch(() => ({}));
		let detail = data?.detail;
		if (Array.isArray(detail)) {
			detail = detail
				.map((d) => d?.msg ?? '')
				.filter(Boolean)
				.join('；');
		}
		throw new TeamsApiError(res.status, detail || `${res.status} ${res.statusText}`);
	}
	return res.json();
};

const id = (value: string) => encodeURIComponent(value);

/** The 协作台 list's filters. */
export type TeamBucket = 'active' | 'review' | 'done' | 'ended';

/**
 * The user's teams. A page of the history, newest first (`before` = the `next` of the page before,
 * null at the end), in one filter and matching `q`; the first page brings `counts` per filter.
 * `chatId`: the teams of one chat. `scope: 'current'`: what the sidebar badge follows (at work,
 * waiting, or changed in the last two hours), never the whole history.
 */
export type TeamPage = {
	teams: Team[];
	next: string | null;
	total: number | null;
	counts: (Record<TeamBucket, number> & { all: number }) | null;
};

export const listTeams = (
	token: string,
	opts: {
		chatId?: string | null;
		limit?: number;
		before?: string | null;
		q?: string;
		bucket?: TeamBucket | null;
		scope?: 'current';
	} = {}
) => {
	const params = new URLSearchParams();
	if (opts.chatId) params.set('chat_id', opts.chatId);
	if (opts.limit) params.set('limit', String(opts.limit));
	if (opts.before) params.set('before', opts.before);
	if (opts.q?.trim()) params.set('q', opts.q.trim());
	if (opts.bucket) params.set('bucket', opts.bucket);
	if (opts.scope) params.set('scope', opts.scope);
	const query = params.toString();
	return request<TeamPage>(token, 'GET', query ? `/?${query}` : '/');
};

/** ``project``: a repository path, "none" for a fresh directory, empty = the one the goal names. */
export const createTeam = (
	token: string,
	goal: string,
	chatId?: string | null,
	leadModel?: string | null,
	project?: string | null,
	autoStart = false,
	files: string[] = [],
	assistants: string[] = [],
	autoDeploy = false,
	workflow: TeamWorkflow = 'auto',
	runnerPrefs: Record<string, string> = {},
	workPreset: WorkPreset = '',
	vaultMode: TeamVaultMode = 'legacy',
	deliveryPolicy: 'analysis'|'manual'|'auto'|''=''
) =>
	request<Team>(token, 'POST', '/', {
		goal,
		...(vaultMode !== 'legacy' ? { vault_mode: vaultMode } : {}),
		chat_id: chatId || null,
		lead_model: leadModel || null,
		project: project || null,
		auto_start: autoStart,
		...(autoDeploy ? { auto_deploy: true } : {}),
		...(deliveryPolicy?{delivery_policy:deliveryPolicy}:{}),
		...(workflow && workflow !== 'auto' ? { workflow } : {}),
		...(workflow === 'work' && workPreset ? { work_preset: workPreset } : {}),
		...(Object.keys(runnerPrefs).length ? { runner_prefs: runnerPrefs } : {}),
		...(files.length ? { files } : {}),
		...(assistants.length ? { assistants } : {})
	});

export const getTeam = (token: string, teamId: string) =>
	request<{
		team: Team;
		live: LiveSnapshot | null;
		live_error: string | null;
		stage?: TeamStage | null;
	}>(token, 'GET', `/${id(teamId)}`);

/** 「挑一遍」: two models of other companies look at the plan; what they find comes with getTeam. */
export const critiqueTeamPlan = (token: string, teamId: string) =>
	request<Team>(token, 'POST', `/${id(teamId)}/plan/critique`);

/** ``project``: undefined keeps the plan's place; "" or "none" = a fresh directory; a path = that repository. */
export const replanTeam = (token: string, teamId: string, feedback: string, project?: string) =>
	request<Team>(
		token,
		'POST',
		`/${id(teamId)}/replan`,
		project === undefined ? { feedback } : { feedback, project }
	);

export type TeamCommit = {
	sha: string;
	subject: string;
	author: string;
	at: number;
	task_key: string | null;
	member: string | null;
};

export type TeamChanges = {
	project: {
		path: string;
		name: string;
		base_branch: string;
		base_sha: string;
		branch: string;
		merged_at?: number | null;
		merged_sha?: string | null;
		pushed?: { branch?: number; base?: number } | null;
		discarded_at?: number | null;
		/** The team changed nothing, so its branch was cleaned up on its own. */
		auto_cleaned?: boolean;
		/** The team shipped its code and cleaned up its branch & worktree. */
		shipped_cleaned?: boolean;
	} | null;
	available?: boolean;
	commits?: TeamCommit[];
	files?: { path: string; added: number | null; removed: number | null; binary: boolean }[];
	pending?: string[];
	added?: number;
	removed?: number;
	base_moved?: number;
	merged?: boolean;
	deploy?: TeamDeployState | null;
	deploy_profile?: DeployProfile | null;
	auto_deploy?: boolean;
	/** Taking what was released back out: a revert on the base branch, pushed and deployed again. */
	rollback?: TeamDeployState | null;
	can_rollback?: boolean;
};

export const getTeamChanges = (token: string, teamId: string) =>
	request<TeamChanges>(token, 'GET', `/${id(teamId)}/changes`);

export const getTeamChangeDiff = (token: string, teamId: string, path: string) =>
	request<{ path: string; diff: string }>(
		token,
		'GET',
		`/${id(teamId)}/changes/diff?path=${encodeURIComponent(path)}`
	);

export const mergeTeamChanges = (token: string, teamId: string) =>
	request<{ merged: boolean; how: string; sha: string; base_branch: string }>(
		token,
		'POST',
		`/${id(teamId)}/changes/merge`
	);

export const pushTeamChanges = (token: string, teamId: string, what: 'branch' | 'base') =>
	request<{ pushed: boolean; ref: string }>(token, 'POST', `/${id(teamId)}/changes/push`, { what });

export const discardTeamChanges = (token: string, teamId: string) =>
	request<{ discarded: boolean }>(token, 'POST', `/${id(teamId)}/changes/discard`);

export const deployTeamChanges = (
	token: string,
	teamId: string,
	cleanup = true,
	codexReview?: boolean
) =>
	request<{ deploy: TeamDeployState }>(token, 'POST', `/${id(teamId)}/changes/deploy`, {
		cleanup,
		...(codexReview === undefined ? {} : { codex_review: codexReview })
	});

export const rollbackTeamChanges = (token: string, teamId: string) =>
	request<{ rollback: TeamDeployState }>(token, 'POST', `/${id(teamId)}/changes/rollback`);

export const setTeamAutoDeploy = (token: string, teamId: string, enabled: boolean) =>
	request<{ auto_deploy: boolean }>(token, 'POST', `/${id(teamId)}/changes/auto-deploy`, {
		enabled
	});

export const editTeamPlan = (
	token: string,
	teamId: string,
	members: {
		name: string;
		/** Leave out to keep the runner (only the model changes). */
		executor?: TeamExecutor;
		source?: 'user' | 'auto';
		model?: string;
		/** auto = back to what the lead recommended. */
		model_source?: 'user' | 'auto';
	}[]
) => request<Team>(token, 'PUT', `/${id(teamId)}/plan`, { members });

export const getTeamsMeta = (token: string) => request<TeamsMeta>(token, 'GET', '/meta');

export const checkRunners = (token: string, names: string[] = []) =>
	request<TeamsMeta['registry']>(token, 'POST', '/runners/check', { names });

export const getTeamConclusion = (token: string, teamId: string) =>
	request<TeamConclusion>(token, 'GET', `/${id(teamId)}/conclusion`);

export const writeTeamConclusion = (token: string, teamId: string) =>
	request<ConclusionEntry>(token, 'POST', `/${id(teamId)}/conclusion`);

/** 「在对话里追问」: the team's chat (the conclusion is added if it is not there yet), or a new
 *  chat that opens with it. */
export const followUpTeamConclusion = (token: string, teamId: string) =>
	request<{ chat_id: string; created: boolean; posted: boolean; busy?: boolean }>(
		token,
		'POST',
		`/${id(teamId)}/conclusion/chat`
	);

/** 「存入知识库」: the conclusion into the user's own 「协作结论」 knowledge base. */
export const saveTeamConclusionToKnowledge = (token: string, teamId: string) =>
	request<{
		knowledge_id: string;
		knowledge_name: string;
		file_id: string;
		replaced: boolean;
		duplicate: boolean;
		generated_at: number;
	}>(token, 'POST', `/${id(teamId)}/conclusion/knowledge`);

/** 「生成 HTML 卡片」: the result's card, designed by AGY from the conclusion on screen (async). */
export const makeTeamConclusionCard = (token: string, teamId: string) =>
	request<{ card: ModeCard & { generated_at?: number } }>(token, 'POST', `/${id(teamId)}/conclusion/card`, {});

/** 「为结果配图」: draw the result in one of the user's image templates (none: Hermes' hand-drawn infographic). */
export const illustrateTeamConclusion = (token: string, teamId: string, templateId?: string) =>
	request<ConclusionIllustration>(
		token,
		'POST',
		`/${id(teamId)}/conclusion/illustrate`,
		templateId ? { template_id: templateId } : {}
	);

/** A workspace file's path on this site (the session cookie authenticates it). Markdown images
 *  take this form: the chat's Image component adds WEBUI_BASE_URL itself. */
export const teamFilePath = (teamId: string, path: string) =>
	`/api/v1/teams/${id(teamId)}/files/${path.split('/').map(encodeURIComponent).join('/')}`;

/** A workspace file as a full URL for <img src> / <a href>. */
export const teamFileUrl = (teamId: string, path: string) =>
	`${WEBUI_BASE_URL}${teamFilePath(teamId, path)}`;

/** The plan a /work team works by, written by its planner (work_strategy.py). */
export const PLAN_DOC = '.halo/plan.md';

/** A text file of the workspace. The error carries the response's `status`. */
export const teamFileText = async (token: string, teamId: string, path: string): Promise<string> => {
	const res = await fetch(teamFileUrl(teamId, path), {
		headers: { Accept: 'text/plain', Authorization: `Bearer ${token}` }
	});
	if (!res.ok) {
		const detail = await res.json().then((body) => body?.detail, () => '');
		throw Object.assign(new Error(typeof detail === 'string' && detail ? detail : `HTTP ${res.status}`), { status: res.status });
	}
	return res.text();
};

/** After 「撤销升级」 (undoAssistantRun with `team:<id>`): record on the team that it was undone. */
export const markTeamAssistantReverted = (token: string, teamId: string, assistantId: string) =>
	request<Team>(token, 'POST', `/${id(teamId)}/assistants/reverted`, { id: assistantId });

export const repairTeamInputs = (token: string, teamId: string, key: string, replacements: Record<number, string | null>) =>
	request<Team>(token, 'POST', `/${id(teamId)}/inputs/repair`, { key, replacements });

export const approveTeam = (token: string, teamId: string) =>
	request<Team>(token, 'POST', `/${id(teamId)}/approve`);

export const cancelTeam = (token: string, teamId: string) =>
	request<Team>(token, 'POST', `/${id(teamId)}/cancel`);

/** 再来一次: a new team with this one's goal, plan and settings; ``autoStart`` = 直接开始. */
export const repeatTeam = (token: string, teamId: string, autoStart: boolean, operationId: string) =>
	request<Team>(token, 'POST', `/${id(teamId)}/repeat`, { auto_start: autoStart, operation_id: operationId });

export const getTeamSchedule = (token: string, teamId: string) =>
	request<{ schedule: TeamSchedule | null; repeatable: boolean }>(token, 'GET', `/${id(teamId)}/schedule`);

/** The browser's time zone: the schedule's times are wall-clock times there. */
export const browserTimeZone = () => {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
	} catch {
		return 'Asia/Shanghai';
	}
};

export const setTeamSchedule = (token: string, teamId: string, input: TeamScheduleInput) =>
	request<{ schedule: TeamSchedule }>(token, 'PUT', `/${id(teamId)}/schedule`, {
		tz: browserTimeZone(),
		...input
	});

export const setTeamScheduleEnabled = (token: string, teamId: string, scheduleId: string, enabled: boolean) =>
	request<{ schedule: TeamSchedule }>(token, 'PATCH', `/${id(teamId)}/schedule`, {
		schedule_id: scheduleId,
		enabled
	});

export const deleteTeamSchedule = (token: string, teamId: string, scheduleId: string, ruleRevision: string) =>
	request<{ ok: boolean }>(
		token, 'DELETE', `/${id(teamId)}/schedule?schedule_id=${id(scheduleId)}&rule_revision=${id(ruleRevision)}`
	);

export const listTeamSchedules = (token: string) =>
	request<{ schedules: TeamScheduleListItem[] }>(token, 'GET', '/schedules');

/** Remove a team nothing runs in from your list (its workspace files stay on Hermes). */
export const deleteTeam = (token: string, teamId: string) =>
	request<{ ok: boolean; id: string }>(token, 'DELETE', `/${id(teamId)}`);

/** ``visible``: the page is in front of the user — Hermes holds back this team's Telegram notices. */
export const getTeamEvents = (
	token: string,
	teamId: string,
	after: number,
	limit = 1000,
	visible = false
) =>
	request<TeamEventsPage>(
		token,
		'GET',
		`/${id(teamId)}/events?after=${after}&limit=${limit}${visible ? '&visible=1' : ''}`
	);

export const getTeamTask = (token: string, teamId: string, taskId: string, log = false) =>
	request<TaskDetail>(token, 'GET', `/${id(teamId)}/tasks/${id(taskId)}${log ? '?log=true' : ''}`);

export const sendTeamMessage = (token: string, teamId: string, taskId: string, body: string) =>
	request<{ comment_id: number; delivery: string; expect: string }>(
		token,
		'POST',
		`/${id(teamId)}/tasks/${id(taskId)}/messages`,
		{ body }
	);

export const retryTeamTask = (
	token: string,
	teamId: string,
	taskId: string,
	executor?: TeamExecutor
) =>
	request<{ retried: boolean; executor?: TeamExecutor }>(
		token,
		'POST',
		`/${id(teamId)}/tasks/${id(taskId)}/retry`,
		executor ? { executor } : {}
	);

export const adjustTeam = (token: string, teamId: string, text: string) =>
	request<TeamChangeRequest>(token, 'POST', `/${id(teamId)}/adjust`, { text });

/** 「让团队补上」: the tasks went on the board (`added`), or the lead is writing them (`status: 'thinking'`). */
export const fillTeamGaps = (token: string, teamId: string) =>
	request<{ status?: string; added?: string[]; titles?: string[] }>(token, 'POST', `/${id(teamId)}/adjust/gaps`);

export const fillGapsSaid = (result: { added?: string[] } | null | undefined): string =>
	result?.added?.length
		? `已加任务开做（${result.added.join('、')}），做完重新验收`
		: '已交给负责人，任务写好就开做';

export const decideTeamChange = (
	token: string,
	teamId: string,
	changeId: string,
	action: 'apply' | 'discard'
) =>
	request<{ applied?: boolean; discarded?: boolean; reopened?: boolean; added?: string[] }>(
		token,
		'POST',
		`/${id(teamId)}/change/${id(changeId)}/${action}`
	);

export const taskDiagnosis = (
	token: string,
	teamId: string,
	taskId: string,
	action: 'apply' | 'again'
) =>
	request<{ applied?: DiagnosisAction } & Partial<TaskDiagnosis>>(
		token,
		'POST',
		`/${id(teamId)}/tasks/${id(taskId)}/diagnosis/${action}`
	);

export type PendingTeamStop = { task_id: string; runner: string; runner_run_id?: string };
export type TeamControlResult = {
	state: string;
	changed: boolean;
	dispatch_stopped?: boolean;
	stop_confirmed?: boolean;
	unconfirmed_tasks?: PendingTeamStop[];
	terminal_tasks?: string[];
	/** 接着做: the keys of the tasks that go on, and of those that still wait for the user. */
	continued?: string[];
	waiting?: string[];
};

export const controlTeam = (
	token: string,
	teamId: string,
	action: 'pause' | 'resume' | 'stop' | 'continue'
) =>
	request<TeamControlResult>(token, 'POST', `/${id(teamId)}/control`, { action });

/** Carry out one decision for paused tasks. A 409 says they were decided elsewhere already. */
export const decideQuota = (token: string, teamId: string, decision: QuotaDecision) =>
	request<QuotaDecisionResult>(token, 'POST', `/${id(teamId)}/quota/decide`, decision);

/** Every quota pause of the user's teams: what one spent account stopped in all of them. */
export const getQuotaHolds = (token: string) =>
	request<{ holds: QuotaHold[] }>(token, 'GET', '/quota/holds');

/** 战绩 of one executor at one kind of work, over the user's own teams (the last `recent` ones). */
export type TeamRecord = {
	executor: string;
	/** `step:<role>` of /work, or `kind:<kind>`. */
	group: string;
	label: string;
	runs: number;
	/** Of them, how many a review judged, and how many its first round let through. */
	judged: number;
	first_pass: number;
	/** Finished without a failed attempt. */
	clean: number;
	/** Seconds. */
	median: number | null;
	items: {
		team_id: string;
		team: string;
		key: string;
		title: string;
		at: number;
		seconds: number | null;
		done: boolean;
		failed: number;
		passed: boolean | null;
		/** false: that team was deleted here */
		open?: boolean;
	}[];
};
export type TeamRecords = { records: TeamRecord[]; min: number; recent: number };

/** `records` is null with a Hermes plugin from before it. */
export const getTeamRecords = (token: string) =>
	request<Omit<TeamRecords, 'records'> & { records: TeamRecord[] | null }>(token, 'GET', '/records') as Promise<TeamRecords>;

/** Who can take over: each runner and what is left on its account (`refresh` asks again). */
export const getQuotaRunners = (token: string, refresh = false) =>
	request<{ runners: QuotaRunner[] }>(token, 'GET', `/quota/runners${refresh ? '?refresh=true' : ''}`);
