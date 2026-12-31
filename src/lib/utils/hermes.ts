import { getModelSelectionId, parseModelSelectionId } from '$lib/utils/model-identity';
import {
	parseRunSuggestions,
	runCardLinks,
	type RunCardLink,
	type RunSuggestion
} from '$lib/utils/run-suggestions';
import { parseRunQuestions, type RunQuestion } from './run-questions';
import { formatRunDuration } from '$lib/utils/tool-call-preview';

export const DEFAULT_HERMES_AGENT_MODEL_IDS = ['hermes-agent'];

/**
 * The upstream model id behind whatever the UI holds for a message or a
 * selection: a `modelref::…::<id>` selection id, a legacy `<conn>.<id>`
 * prefixed id, or the bare id itself.
 */
export const getUpstreamModelId = (value: unknown): string => {
	const raw = typeof value === 'string' ? value.trim() : '';
	if (!raw) return '';
	const parsed = parseModelSelectionId(raw);
	if (parsed?.modelId) return parsed.modelId;
	return raw;
};

/**
 * True when `value` (message.model, a selection id or a bare id) targets a
 * model served by hermes's /v1/runs, i.e. one whose reply can be steered.
 * `hermesModelIds` comes from `/api/config` (`hermes_agent_model_ids`).
 */
export const isHermesAgentModelId = (
	value: unknown,
	hermesModelIds: readonly string[] | null | undefined = DEFAULT_HERMES_AGENT_MODEL_IDS
): boolean => {
	const ids =
		Array.isArray(hermesModelIds) && hermesModelIds.length > 0
			? hermesModelIds
			: DEFAULT_HERMES_AGENT_MODEL_IDS;
	const upstream = getUpstreamModelId(value);
	if (!upstream) return false;
	if (ids.includes(upstream)) return true;
	// Legacy "<connection-prefix>.<id>" ids.
	const dot = upstream.indexOf('.');
	return dot > 0 && ids.includes(upstream.slice(dot + 1));
};

type ModelIdentity = {
	id?: unknown;
	selection_id?: unknown;
	original_id?: unknown;
	model_id?: unknown;
	model_ref?: Record<string, unknown> | null;
};

/**
 * True when a resolved model entry is served by hermes. `original_id` /
 * `model_id` / `model_ref.model_id` carry the upstream id even when `id` is
 * connection-prefixed (same order as the backend's `_model_upstream_id`).
 */
export const isHermesAgentModel = (
	model: ModelIdentity | null | undefined,
	hermesModelIds: readonly string[] | null | undefined = DEFAULT_HERMES_AGENT_MODEL_IDS
): boolean => {
	if (!model) return false;
	const upstream = [
		model.original_id,
		model.model_id,
		model.model_ref?.model_id,
		model.id,
		model.selection_id
	].find((value) => typeof value === 'string' && value.trim() !== '');
	return isHermesAgentModelId(upstream, hermesModelIds);
};

/** The account's Hermes model as a chat handoff names it ("" when there is none). */
export const hermesModelSelection = (
	models: readonly ModelIdentity[] | null | undefined,
	hermesModelIds: readonly string[] | null | undefined
): string => {
	const hermes = (models ?? []).find((model) => isHermesAgentModel(model, hermesModelIds));
	return hermes ? getModelSelectionId(hermes) : (hermesModelIds?.[0] ?? '');
};

/**
 * State the backend attaches to an assistant message once its hermes run
 * ends (`chat:completion` → `hermes_run`). `active: false` arrives before
 * the post-processing that keeps the message streaming, so the composer
 * stops offering to steer a run that can no longer take input.
 */
export type HermesRunState = {
	active: boolean;
	run_id?: string | null;
	steers?: number;
	/** Guidance hermes accepted after its final reply and never read. */
	pending_steer?: string;
	/** Set locally when a steer was refused: the run is treated as ended. */
	reason?: string;
};

type SteerableMessage = {
	role?: string;
	done?: boolean;
	model?: string | null;
	hermesRun?: HermesRunState | null;
};

/**
 * True when `message` is the reply of a hermes run that still takes
 * guidance: an assistant message that is not done, served by a hermes model,
 * and not yet flagged by the backend (or a refused steer) as ended.
 * `fallbackModel` covers a reply whose `model` is not set yet.
 */
export const isHermesRunSteerable = (
	message: SteerableMessage | null | undefined,
	hermesModelIds: readonly string[] | null | undefined = DEFAULT_HERMES_AGENT_MODEL_IDS,
	fallbackModel: unknown = null
): boolean => {
	if (!message || message.role !== 'assistant' || message.done) {
		return false;
	}
	if (message.hermesRun && message.hermesRun.active === false) {
		return false;
	}
	return isHermesAgentModelId(message.model ?? fallbackModel, hermesModelIds);
};

/** Payload of the `hermes:approval` socket call (see backend hermes_agent.py). */
export type HermesApprovalRequest = {
	request_id: string;
	run_id?: string;
	chat_id?: string;
	title?: string;
	description?: string;
	command?: string;
	choices?: string[];
	timeout?: number;
	requested_at?: number;
};

/**
 * Per-chat choices for how a hermes run starts (the composer's "Hermes 选项"):
 * `dispatch` puts /reclaude, /cchclaude, /anyclaude, /officlaude, /codex, /agy or /offiagy in front of the message; `model`
 * (+ `provider`) overrides hermes' configured default for this chat. Empty
 * strings mean "hermes decides". The thinking level is HaloWebUI's (see
 * _inherited_reasoning_effort in the backend), not a hermes option.
 *
 * In the panel, `dispatch: ''` follows the chat: right after a runner's report
 * the message goes back to that run ("接着上次", see findHermesContinuation),
 * otherwise to hermes; `'hermes'` is hermes even then. A sent message records
 * what that resolved to: a runner plus `continue_run` for a follow-up.
 *
 * `dispatch` is shared by the composer's two controls: 方式 (ModePicker: 精答 / 讨论 / 协作 /
 * 自动, for every model) and 谁来执行 (HermesRunOptions: Hermes itself or a runner). One value,
 * so picking one clears the other. With a model other than Hermes only 精答 / 讨论 / 协作 are
 * sent (modeOptionsForMessage).
 */
/** 协作: 做完自动发布 / 我来发布 (the branch is kept) / 只分析 (nothing is changed). */
export type TeamDelivery = 'auto' | 'manual' | 'analysis';
export const TEAM_DELIVERIES: { value: TeamDelivery; label: string; short: string; hint: string }[] = [
	{ value: 'auto', label: '做完自动发布', short: '自动发布', hint: '改代码的活做完会自动合并、推送、部署并清理分支' },
	{ value: 'manual', label: '我来发布', short: '我来发布', hint: '改完留在分支上，等你点发布' },
	{ value: 'analysis', label: '只分析', short: '只分析', hint: '只给结论，不改文件、不提交、不部署' }
];

export type HermesRunOptions = {
	dispatch:
		| ''
		| 'hermes'
		| 'reclaude'
		| 'cchclaude'
		| 'anyclaude'
		| 'officlaude'
		| 'codex'
		| 'agy'
		| 'offiagy'
		| 'auto'
		| 'answer'
		| 'discuss'
		| 'team';
	model: string;
	provider: string;
	/**
	 * The chat's own 思考强度 for Hermes' turns (absent: the Message Gateway default). Kept for
	 * the chat like the model; the backend records it so hermes' reasoning-sync plugin applies
	 * it (utils/hermes_chat_effort.py).
	 */
	effort?: HermesEffort;
	/** 协作 only: what becomes of the code it changed (absent: the team's default, released when done). */
	delivery?: TeamDelivery;
	/** The run a sent follow-up went back to (its session resumed, not a new task). */
	continue_run?: string;
};

/** The levels the Hermes panel offers for one chat. */
export const HERMES_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type HermesEffort = (typeof HERMES_EFFORTS)[number];
const HERMES_EFFORT_SET = new Set<string>(HERMES_EFFORTS);

export const EMPTY_HERMES_RUN_OPTIONS: HermesRunOptions = {
	dispatch: '',
	model: '',
	provider: ''
};

/**
 * A new chat defaults to direct Hermes (empty dispatch). Users can still pick 自动 or another
 * 方式 / 执行者 for a message when needed.
 */
export const NEW_CHAT_HERMES_RUN_OPTIONS: HermesRunOptions = {
	...EMPTY_HERMES_RUN_OPTIONS
};

// cchclaude: the reclaude runner driving Claude Code through the user's own cch hub;
// anyclaude: the same on anyrouter (free and slow); officlaude: official claude.ai subscription OAuth.
const HERMES_RUNNERS = new Set([
	'reclaude',
	'cchclaude',
	'anyclaude',
	'officlaude',
	'codex',
	'agy',
	'offiagy'
]);
// The composer's 方式 (ModePicker): the message goes to another mode instead of a Hermes run —
// 'answer' a 精答 run, 'discuss' a discussion (mode_dispatch in the backend), 'team' a team
// (agent_team_dispatch), 'auto' lets Hermes pick. The result comes back into the chat.
const MODE_DISPATCHES = new Set(['auto', 'answer', 'discuss', 'team']);
// The 方式 any model takes (main.py hands them over before a model turn); 自动 may answer with
// Hermes itself, so it is offered with Hermes only, as the runners are.
const PORTABLE_MODE_DISPATCHES = new Set(['answer', 'discuss', 'team']);
const HERMES_DISPATCHES = new Set([...HERMES_RUNNERS, ...MODE_DISPATCHES, 'hermes']);

/** True for a dispatch that hands the message to 精答 / 讨论 / 协作 / 自动 (no Hermes run). */
export const isModeDispatch = (dispatch: unknown): dispatch is 'auto' | 'answer' | 'discuss' | 'team' =>
	MODE_DISPATCHES.has(String(dispatch ?? ''));

/** True for 精答 / 讨论 / 协作: the 方式 that work with every model, not only Hermes. */
export const isPortableModeDispatch = (
	dispatch: unknown
): dispatch is 'answer' | 'discuss' | 'team' => PORTABLE_MODE_DISPATCHES.has(String(dispatch ?? ''));
// A run id as the runners name them: "20260927-005655-f2dd355f", an answer round "…-a1".
const RUNNER_RUN_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{6,32}(?:-a\d+)*$/;
// "/reclaude …", "/model": a typed command wins over the panel ("/root/x" is a path).
const SLASH_COMMAND_RE = /^\s*\/[A-Za-z][\w-]*(?:\s|$)/;

export const RELEASE_INSTRUCTION = '按发布流程做';

// Commands such as /work and /ed have their own semantics. Only a runner command
// with an actual task can take the same instruction as a regular Hermes message.
export const canAppendRelease = (text: string): boolean => {
	if (!text.trim() || text.includes(RELEASE_INSTRUCTION)) return false;
	const command = SLASH_COMMAND_RE.exec(text);
	return !command || (HERMES_RUNNERS.has(command[0].trim().slice(1)) && !!text.slice(command[0].length).trim());
};

export const normalizeHermesRunOptions = (value: unknown): HermesRunOptions => {
	const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
	const text = (key: string) =>
		typeof record[key] === 'string' ? (record[key] as string).trim() : '';
	const dispatch = text('dispatch');
	const model = text('model').slice(0, 200);
	const continueRun = text('continue_run');
	const effort = text('effort').toLowerCase();
	const delivery = TEAM_DELIVERIES.find((d) => d.value === text('delivery'))?.value;
	return {
		dispatch: (HERMES_DISPATCHES.has(dispatch) ? dispatch : '') as HermesRunOptions['dispatch'],
		model,
		provider: model ? text('provider').slice(0, 200) : '',
		...(HERMES_EFFORT_SET.has(effort) ? { effort: effort as HermesEffort } : {}),
		...(HERMES_RUNNERS.has(dispatch) && RUNNER_RUN_ID_RE.test(continueRun)
			? { continue_run: continueRun }
			: {}),
		...(dispatch === 'team' && delivery ? { delivery } : {})
	};
};

/** Only the choices that differ from the default, for the request body; null when none do. */
export const hermesRunOptionsForRequest = (
	options: HermesRunOptions | null | undefined
): Partial<HermesRunOptions> | null => {
	const normalized = normalizeHermesRunOptions(options);
	const picked = Object.fromEntries(
		Object.entries(normalized).filter(([, value]) => value !== '')
	) as Partial<HermesRunOptions>;
	return Object.keys(picked).length > 0 ? picked : null;
};

/**
 * "接着上次": the run whose report ends the chat's current branch. The next
 * message goes back to that run's own session, which remembers what it read
 * and did; hermes' model only knows the report as text and used to answer on
 * its own. Null while a run is still going or once anything was said after
 * its report, and for a run that never started.
 */
export type HermesContinuation = {
	runner: 'reclaude' | 'cchclaude' | 'anyclaude' | 'officlaude' | 'codex' | 'agy' | 'offiagy';
	runId: string;
	status: string;
};

type ChatHistoryLike =
	| {
			currentId?: string | null;
			messages?: Record<string, any>;
	  }
	| null
	| undefined;

/** The delivered discussion at the tip of the branch the composer will continue. */
export const discussionRoomForReply = (history: ChatHistoryLike): string | null => {
	const reply = history?.currentId ? history.messages?.[history.currentId] : null;
	if (reply?.role !== 'assistant' || !reply.done) return null;
	const parent = history?.messages?.[reply.parentId];
	const notice = parent?.hermes_notice;
	if (parent?.role !== 'user' || notice?.source !== 'discuss') return null;
	return /^discuss:([\w-]+):[\w-]+$/.exec(notice.run_id)?.[1] ?? null;
};

export const findHermesContinuation = (history: ChatHistoryLike): HermesContinuation | null => {
	const last = history?.currentId ? history.messages?.[history.currentId] : null;
	if (!last || last.role !== 'assistant' || last.done !== true || !last.parentId) return null;
	const notice = parseHermesRunNotice(history?.messages?.[last.parentId]);
	if (!notice || notice.status === 'quota_blocked') return null;
	// Stopped before it had a session (agy before its first result): nothing to go back to.
	if (notice.status === 'stopped' && !notice.sessionId && notice.runId) return null;
	const runner = notice.agent.toLowerCase().replace(/-runner$/, '');
	if (!HERMES_RUNNERS.has(runner) || !RUNNER_RUN_ID_RE.test(notice.runId)) return null;
	return {
		runner: runner as HermesContinuation['runner'],
		runId: notice.runId,
		status: notice.status
	};
};

/**
 * A one-tap reply under a runner's report ("按推荐做", "继续"): `text` is sent as typed, so it goes
 * back to the run like any message left on "直接". `release`: the text also says 按发布流程做,
 * which is the go-ahead to publish, so the button's own label says 发布 too. `hint`: what the
 * button does, where its text is a command that does not say it.
 */
export type HermesQuickReply = { label: string; text: string; release?: boolean; hint?: string };

// Does the report recommend or leave something, however loosely put? That makes it worth another
// model's opinion, and no more: 按推荐做 goes by the suggestion list alone, because reports that are
// done use these words too. Same rule as Hermes gateway/runner_buttons.py (proposes) — keep the
// three patterns and the steps below identical on both sides:
// 1. drop everything from "**Obsidian 归档" on (the receipt the runner appends);
// 2. line by line, skip lines matching FOOT (quota / usage / links footers);
// 3. remove PAST matches (advice already followed, "剩余：无", quoted or `code` text), then any
//    PROPOSES match left in the line counts.
const REPORT_FOOT_RE = /额度|quota|用量|🌐|https?:\/\//i;
const REPORT_PROPOSES_RE =
	/可以考虑|下一步|还没做|还没有做|未部署|未推送|没部署|没推送|待部署|待推送|要做的话|想做的话|回一句|回「|如果同意|待你决定|需要你(?:决定|拍板|来做)|尚未修改|(?:这次|本次)没(?:有)?改(?:代码|任何)|(?:剩余|剩下|遗留)(?:的)?(?:工作|事项|任务|问题|步骤|\s*[:：*])|推荐|建议/;
const REPORT_PAST_RE =
	/(?:上次|上一轮|上轮|之前|此前|原先|原来)[^，。；]{0,12}(?:建议|推荐)|(?:建议|推荐)(?:已|都已|均已)|按(?:你|我|上次)?(?:的)?(?:推荐|建议)|(?:剩余|剩下|遗留|风险)[^，。；]{0,6}[:：]?\**\s*(?:无|没有)|(?:没有|无|不再|没)[^，。；]{0,8}(?:建议|推荐|剩余|遗留|下一步|需要你)|不需要你|「[^」]*(?:推荐|建议|下一步)[^」]*」|`[^`]*`/g;
// The line breaks Python's str.splitlines() splits on, so both sides see the same lines.
// eslint-disable-next-line no-control-regex -- \x1c-\x1e are separators to splitlines() too
const LINE_BREAK_RE = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

export const reportProposes = (text: string): boolean =>
	text
		.split('**Obsidian 归档')[0]
		.split(LINE_BREAK_RE)
		.some(
			(line) =>
				!REPORT_FOOT_RE.test(line) && REPORT_PROPOSES_RE.test(line.replace(REPORT_PAST_RE, ''))
		);

// A report's own first lines, which name the run and how it ended.
const head = (text: string) => text.trimStart().split('\n', 2).join('\n');
// A codex review's report line ("✅ codex 运行 <id> · 审计通过"): a verdict, nothing to carry out.
const CODEX_AUDIT_RE = /·\s*审计(?:通过|发现问题|受阻|结果待核验)/;
// "⏳ … 额度用完，暂停中，约 21:00 自动接着跑（不用管）": the run goes on by itself.
const SCHEDULED_RESUME_RE = /自动接着跑/;

// The report that ends the chat (or the one in reply `id`), and the digest its notice carries
// (the session copy).
const reportTexts = (
	history: ChatHistoryLike,
	id = history?.currentId
): { reportText: string; noticeDigest: string } => {
	const report = id ? history?.messages?.[id] : null;
	const notice = report?.parentId ? history?.messages?.[report.parentId] : null;
	const reportText = typeof report?.content === 'string' ? report.content : '';
	const noticeText = typeof notice?.content === 'string' ? notice.content : '';
	// The notice's own first lines name the run and tell hermes what to do; only a digest after
	// them is the report.
	const noticeDigest = noticeText.includes('\n\n') ? noticeText.slice(noticeText.indexOf('\n\n') + 2) : '';
	return { reportText, noticeDigest };
};

/** The suggestion list of the run whose report ends the chat, to pick from ([] without one). */
export const hermesSuggestions = (
	continuation: HermesContinuation | null,
	history: ChatHistoryLike
): RunSuggestion[] => {
	if (continuation?.status !== 'success' && continuation?.status !== 'question') return [];
	const { reportText, noticeDigest } = reportTexts(history);
	const items = parseRunSuggestions(reportText);
	return items.length ? items : parseRunSuggestions(noticeDigest);
};

/** What the run whose report ends the chat asked, as choices ([] when there is nothing to tap). */
export const hermesQuestions = (
	continuation: HermesContinuation | null,
	history: ChatHistoryLike
): RunQuestion[] => {
	if (continuation?.status !== 'question') return [];
	const { reportText, noticeDigest } = reportTexts(history);
	const questions = parseRunQuestions(reportText);
	return questions.length ? questions : parseRunQuestions(noticeDigest);
};

/**
 * The quick replies for the run whose report ends the chat (`continuation` from
 * findHermesContinuation on the same history). The report is the reply's text; a notice that
 * carries the digest itself (the session copy: notice line, a note, then the digest) counts too.
 *
 * - question, or success whose report has a suggestion list: 按推荐做 / 按推荐做并发布;
 * - max_turns, stopped and failures (error, timeout, …): 继续, or 换 X 接手;
 * - a report that says it resumes by itself once the quota resets: 换 X 接手 only;
 * - a codex review (审计通过 / 发现问题 …) and anything else: none.
 */
export const hermesQuickReplies = (
	continuation: HermesContinuation | null,
	history: ChatHistoryLike
): HermesQuickReply[] => {
	if (!continuation) return [];
	const { reportText, noticeDigest } = reportTexts(history);
	const status = continuation.status;
	if (status === 'success' || status === 'question') {
		if (
			continuation.runner === 'codex' &&
			(CODEX_AUDIT_RE.test(head(reportText)) || CODEX_AUDIT_RE.test(head(noticeDigest)))
		) {
			return [];
		}
		if (status === 'success' && !hermesSuggestions(continuation, history).length) return [];
		return [
			{ label: '按推荐做', text: '按你推荐的做' },
			{ label: '按推荐做并发布', text: '按你推荐的做，按发布流程做', release: true }
		];
	}
	if (!status || status === 'quota_blocked') return [];
	const waits = [reportText, noticeDigest].some((text) => SCHEDULED_RESUME_RE.test(head(text)));
	// Another runner takes the task over, as under the same report on Telegram (Hermes
	// gateway/runner_buttons.py, _choice_buttons).
	const handoffs = hermesHandoffRunners(continuation.runner).map((runner) => ({
		label: `换 ${dispatchLabel(runner)} 接手`,
		text: hermesHandoffText(runner, continuation.runId),
		hint: `${waits ? '不等额度重置，' : ''}换 ${dispatchLabel(runner)} 接着做，带上你的原话、已有的结果和日志`
	}));
	if (waits) return handoffs;
	// max_turns / stopped, and any other ending (error, timeout, …): taken up again with 继续.
	return [{ label: '继续', text: '继续' }, ...handoffs];
};

// A report that was itself a second opinion, or put several together, and the run it was about:
// "🔍 codex 运行 <id> · 复核完成（对象 officlaude 运行 <id>）", "🧩 … · 复核汇总完成（对象 …）".
// One of a 联合复核 says so too ("…，等另一份）", "…，正在汇总）"): the rest comes by itself.
const REVIEW_REPORT_RE = /·\s*复核(汇总)?完成(?:（对象 ([a-z]+) 运行 ([\w-]+)(，(?:等另一份|正在汇总))?）)?/;
// The model behind each runner, and the runners offered to judge another model's report. Same as
// Hermes gateway/runner_review.py (MODELS, REVIEWERS).
const RUNNER_MODEL: Record<string, string> = {
	officlaude: 'Claude',
	reclaude: 'Claude',
	cchclaude: 'Claude',
	anyclaude: 'Claude',
	codex: 'Codex',
	agy: 'Gemini',
	offiagy: 'Gemini'
};
const REVIEWERS = ['officlaude', 'codex', 'offiagy'];
// SUMMARIZER, SUMMED_UP there.
const SUMMARIZER = 'officlaude';
const SUMMED_UP = 4;

/** Who can take a task over from `runner` (Hermes runner_dispatch.py, HANDOFF_RUNNERS). */
export const hermesHandoffRunners = (runner: string): string[] =>
	['officlaude', 'offiagy', 'codex'].filter((other) => other !== runner);

/** Hands the run to another runner, with `text` as what to do or mind; a run still going is stopped first. */
export const hermesHandoffText = (runner: string, runId: string, text = ''): string =>
	`/${runner} 接手 ${runId} ${text}`.trimEnd();

// What the banner of a running task puts in front of the draft: "/codex 补充", "/codex 改",
// "/offiagy 接手 <run id>".
const RUN_COMMAND_RE = new RegExp(
	`^\\s*/(?:${[...HERMES_RUNNERS].join('|')})\\s+(?:补充|改|接手(?:\\s+\\d{8}-\\d{6}-[0-9a-f]{6,32}(?:-a\\d+)*)?)(?=\\s|$)\\s*`
);

/** `command` in front of the draft, in place of such a command already there; the draft's words stay. */
export const withRunCommand = (command: string, draft: string): string =>
	`${command.trimEnd()} ${draft.replace(RUN_COMMAND_RE, '').trimStart()}`;

/** The run a second opinion in reply `id` was about; `summary`: it put several together. */
const reviewIn = (history: ChatHistoryLike, id = history?.currentId) => {
	const { reportText, noticeDigest } = reportTexts(history, id);
	const match =
		REVIEW_REPORT_RE.exec(head(reportText)) ?? REVIEW_REPORT_RE.exec(head(noticeDigest));
	return match
		? {
				summary: Boolean(match[1]),
				runner: match[2] ?? '',
				runId: match[3] ?? '',
				going: Boolean(match[4])
			}
		: null;
};

/** The runners whose second opinions on `judged` this branch of the chat holds, one per review. */
const reviewersOf = (history: ChatHistoryLike, judged: string): string[] => {
	const found = new Map<string, string>();
	const seen = new Set<string>();
	let id = history?.currentId;
	while (id && !seen.has(id)) {
		seen.add(id);
		const message = history?.messages?.[id];
		const review = message?.role === 'assistant' ? reviewIn(history, id) : null;
		if (review && !review.summary && review.runId === judged) {
			const notice = parseHermesRunNotice(history?.messages?.[message.parentId]);
			if (notice?.status === 'success')
				found.set(notice.runId, notice.agent.toLowerCase().replace(/-runner$/, ''));
		}
		id = message?.parentId;
	}
	return [...found.values()];
};

/**
 * 「让 Codex 复核」 under a finished report that proposes, changed or asks something: another
 * model reads the same request, report and code and judges by itself, read-only. 「联合复核」 asks
 * both others at once and has them summed up (Hermes gateway/runner_joint.py). Under a second
 * opinion: the model still to be asked about the same report, and 「汇总 2 份复核」 once two models
 * gave theirs. None under a plain answer, a codex audit, such a summary, or while a 联合复核 goes on.
 */
export const hermesReviewReplies = (
	continuation: HermesContinuation | null,
	history: ChatHistoryLike
): HermesQuickReply[] => {
	if (continuation?.status !== 'success' && continuation?.status !== 'question') return [];
	const { reportText, noticeDigest } = reportTexts(history);
	const texts = [reportText, noticeDigest];
	const review = reviewIn(history);
	if (review) {
		if (review.summary || review.going || !review.runId) return [];
		const given = reviewersOf(history, review.runId);
		const models = new Set(given.map((runner) => RUNNER_MODEL[runner]));
		const others = REVIEWERS.filter(
			(runner) =>
				RUNNER_MODEL[runner] !== RUNNER_MODEL[review.runner] && !models.has(RUNNER_MODEL[runner])
		).map((runner) => ({
			label: `再让 ${RUNNER_MODEL[runner]} 复核`,
			text: `/${runner} 复核 ${review.runId}`
		}));
		return models.size > 1
			? [
					{
						label: `汇总 ${Math.min(given.length, SUMMED_UP)} 份复核`,
						text: `/${SUMMARIZER} 汇总复核 ${review.runId}`
					},
					...others
				]
			: others;
	}
	const worth = (text: string) =>
		parseRunSuggestions(text).length > 0 ||
		/^\s*(?:\*\*)?(?:RESULT|QUESTION)[:：]/m.test(text) ||
		reportProposes(text);
	if (texts.some((text) => CODEX_AUDIT_RE.test(head(text))) || !texts.some(worth)) return [];
	const own = RUNNER_MODEL[continuation.runner];
	const others = REVIEWERS.filter((runner) => RUNNER_MODEL[runner] !== own);
	return [
		{
			label: `🔍 联合复核（${others.map((runner) => RUNNER_MODEL[runner]).join(' + ')}）`,
			text: `/${SUMMARIZER} 联合复核 ${continuation.runId}`
		},
		...others.map((runner) => ({
			label: `让 ${RUNNER_MODEL[runner]} 复核`,
			text: `/${runner} 复核 ${continuation.runId}`
		}))
	];
};

/** The pages the report's usage card says to open. */
export const hermesReportLinks = (
	continuation: HermesContinuation | null,
	history: ChatHistoryLike
): RunCardLink[] => {
	if (!continuation) return [];
	const { reportText, noticeDigest } = reportTexts(history);
	const links = runCardLinks(reportText);
	return links.length ? links : runCardLinks(noticeDigest);
};

/**
 * The choices a message was sent with, kept on the user message: 派发方式 is
 * for that one message (the panel falls back to "直接" once it is sent), the
 * model stays for the chat. Regenerating a reply reuses what its message was
 * sent with, not whatever the panel shows now. Left on "直接" right after a
 * runner's report, the message goes back to that run (`continuation`), unless
 * it starts with a command of its own.
 */
export const hermesOptionsForMessage = (
	options: HermesRunOptions | null | undefined,
	continuation: HermesContinuation | null = null,
	prompt: unknown = ''
): HermesRunOptions => {
	const { continue_run: _stale, ...picked } = normalizeHermesRunOptions(options);
	if (picked.dispatch === 'hermes') return { ...picked, dispatch: '' };
	// A command typed into the message wins over 精答 / 讨论 / 协作台 too: it goes to Hermes as
	// typed (as it wins over a runner, which the backend then does not put in front).
	if (isModeDispatch(picked.dispatch) && SLASH_COMMAND_RE.test(String(prompt ?? ''))) {
		return hermesOptionsToKeep(picked);
	}
	if (!picked.dispatch && continuation && !SLASH_COMMAND_RE.test(String(prompt ?? ''))) {
		return { ...picked, dispatch: continuation.runner, continue_run: continuation.runId };
	}
	return picked;
};

/**
 * What a message to a model other than Hermes carries: 精答 / 讨论 / 协作 as the dispatch alone
 * (no runner, no 自动, no Hermes model), null for anything else. A command typed into the
 * message wins, as it does with Hermes.
 */
export const modeOptionsForMessage = (
	options: HermesRunOptions | null | undefined,
	prompt: unknown = ''
): HermesRunOptions | null => {
	const { dispatch, delivery } = normalizeHermesRunOptions(options);
	if (!isPortableModeDispatch(dispatch) || SLASH_COMMAND_RE.test(String(prompt ?? ''))) return null;
	return { ...EMPTY_HERMES_RUN_OPTIONS, dispatch, ...(delivery ? { delivery } : {}) };
};

/** The request body's hermes_options for a model other than Hermes: `{dispatch}` (协作 with what
 * becomes of its changes) or null. */
export const modeOptionsForRequest = (
	options: unknown
): { dispatch: 'answer' | 'discuss' | 'team'; delivery?: TeamDelivery } | null => {
	const { dispatch, delivery } = normalizeHermesRunOptions(options);
	return isPortableModeDispatch(dispatch) ? { dispatch, ...(delivery ? { delivery } : {}) } : null;
};

/**
 * The composer's dispatch once the model changes: off Hermes, a runner, 自动 and "Hermes 自己"
 * ('hermes') no longer apply and it goes back to 直接; 精答 / 讨论 / 协作 stay.
 */
export const dispatchForModel = (
	dispatch: HermesRunOptions['dispatch'],
	hermes: boolean
): HermesRunOptions['dispatch'] => (hermes || isPortableModeDispatch(dispatch) ? dispatch : '');

/** What the chat remembers between messages: the model, never a dispatch. */
export const hermesOptionsToKeep = (value: unknown): HermesRunOptions => {
	const { continue_run: _sent, ...kept } = normalizeHermesRunOptions(value);
	delete kept.delivery;
	return { ...kept, dispatch: '' };
};

/**
 * The panel's 派发方式 for a message taken back into the input (edited from
 * the queue, or not sent at all): what was picked, not what it resolved to.
 */
export const hermesDispatchToRestore = (sent: unknown): HermesRunOptions['dispatch'] => {
	const options = normalizeHermesRunOptions(sent);
	return options.continue_run ? '' : options.dispatch;
};

/**
 * The options a reply is (re)generated with: those recorded on its user
 * message; for a message sent before they were recorded, the panel's model
 * without a dispatch (a typed "/reclaude …" is in the text itself).
 */
export const hermesOptionsForReply = (
	recorded: unknown,
	panel: HermesRunOptions | null | undefined
): HermesRunOptions =>
	recorded && typeof recorded === 'object'
		? normalizeHermesRunOptions(recorded)
		: hermesOptionsToKeep(panel);

/** The run details the backend records on a hermes reply (`hermes_run`). */
export type HermesRunDetails = {
	active?: boolean;
	dispatch?: string;
	requested_model?: string;
	model?: string;
	provider?: string;
	fallback_from?: string;
	runner_run_id?: string;
	fast_dispatch?: boolean;
	/** "/reclaude 进度" answered from the run directories: nothing launched. */
	progress_check?: boolean;
	/** "服务器健康吗" answered by hermes' fleet report: no model, no run. */
	health_check?: boolean;
	/** The run a follow-up went back to ("接着上次"). */
	continued_from?: string;
};

const DISPATCH_LABELS: Record<string, string> = {
	reclaude: 'reclaude',
	cchclaude: 'cchclaude',
	anyclaude: 'anyclaude',
	officlaude: '官方 Claude',
	codex: 'codex',
	agy: 'agy',
	offiagy: 'offiagy',
	auto: '自动',
	answer: '精答',
	discuss: '讨论',
	team: '协作'
};

/** "官方 Claude", "精答", "协作": a dispatch's name as the composer shows it. */
export const dispatchLabel = (dispatch: unknown): string => {
	const value = String(dispatch ?? '');
	return DISPATCH_LABELS[value] ?? value;
};

// What a reply handed to another mode says it was (the model picked did not answer it).
const MODE_DISPATCH_LINES: Record<string, string> = {
	auto: '自动选择方式：日常和本机小事由 Hermes 直接回答，其余交给精答、讨论或协作，结果发回这个对话',
	answer: '用精答：调度器挑最合适的助手来回答，答完发回这个对话（没有经过所选模型）',
	discuss: '用讨论：几个模型讨论，主持人写的结论发回这个对话（没有经过所选模型）',
	team: '用协作：负责人做计划、成员分工执行，结果会发回这个对话（没有经过所选模型）'
};

/**
 * "codex · claude-chat", "gemini-chat → deepseek-chat": who answered a hermes
 * reply, for its header. `run` is what the backend recorded (hermes' actual
 * model when it reports one), `sent` what the user message was sent with.
 * Null when there is nothing to say.
 */
export const describeHermesReply = (
	run: HermesRunDetails | null | undefined,
	sent: Partial<HermesRunOptions> | null | undefined
): { label: string; title: string; fallback: boolean } | null => {
	const dispatch = String(run?.dispatch || sent?.dispatch || '').trim();
	const requested = String(run?.requested_model || sent?.model || '').trim();
	const used = String(run?.model || '').trim();
	const fallbackFrom = String(run?.fallback_from || '').trim();
	const continuedFrom = String(run?.continued_from || '').trim();
	const askedToContinue = String(sent?.continue_run || '').trim();
	// Asked to go back to the run, but hermes' model took the message (the run
	// was still going, or could not be resumed): the model answered.
	const handedToModel =
		Boolean(askedToContinue) && !continuedFrom && run?.active === false && !run.fast_dispatch;
	const parts: string[] = [];
	const lines: string[] = [];
	if (run?.health_check) {
		// Whatever 派发方式 it was sent with: the report ran, nothing was launched.
		parts.push('服务器体检');
		lines.push('直接读取各台服务器、代理线路和网站的状态（没有经过模型，没有启动任务）');
	} else if (dispatch && run?.progress_check) {
		parts.push(`${DISPATCH_LABELS[dispatch] ?? dispatch} · 进度`);
		lines.push('直接读取后台任务的运行状态（没有经过模型，没有启动新任务）');
	} else if (dispatch && continuedFrom) {
		parts.push(`${DISPATCH_LABELS[dispatch] ?? dispatch} · 接着上次`);
		lines.push(`交回 ${dispatch} 运行 ${continuedFrom} 的原会话继续（没有经过模型）`);
		if (run?.runner_run_id) lines.push(`run ${run.runner_run_id}`);
	} else if (handedToModel) {
		// Visible, not only in the tooltip (phones have none): the person meant
		// the runner to get this and should know it did not.
		parts.push(`未交回 ${DISPATCH_LABELS[dispatch] ?? dispatch}`);
		lines.push(`没能直接交回 ${dispatch} 运行 ${askedToContinue}，由 Hermes 处理`);
	} else if (isModeDispatch(dispatch)) {
		// The model picked for Hermes did not take part: no model in the label, no runner line.
		return {
			label: DISPATCH_LABELS[dispatch],
			title: MODE_DISPATCH_LINES[dispatch],
			fallback: false
		};
	} else if (dispatch) {
		parts.push(DISPATCH_LABELS[dispatch] ?? dispatch);
		lines.push(
			run?.fast_dispatch
				? `交给 ${dispatch} 执行（直接启动，没有经过模型）`
				: `交给 ${dispatch} 执行`
		);
		if (run?.runner_run_id) lines.push(`run ${run.runner_run_id}`);
	}
	if (run?.fast_dispatch) {
		// No hermes model took part: the runner's own model does the work.
	} else if (fallbackFrom && used) {
		parts.push(`${fallbackFrom} → ${used}`);
		lines.push(`${fallbackFrom} 不可用，已改用 ${used}`);
	} else if (used || requested) {
		parts.push(used || requested);
		lines.push(
			used
				? `Hermes 使用的模型：${used}${run?.provider ? `（${run.provider}）` : ''}`
				: `选择的模型：${requested}`
		);
	}
	if (parts.length === 0) return null;
	if (dispatch && !run?.fast_dispatch && !handedToModel) {
		lines.push('模型只管 Hermes 这一轮，不影响 runner 自己用什么模型');
	}
	return {
		label: parts.join(' · '),
		title: lines.join('\n'),
		fallback: Boolean(fallbackFrom) || handedToModel
	};
};

/**
 * A background runner's completion notice ("[后台任务完成通知] reclaude 运行
 * <id> 已结束，状态：success，Claude 会话：<id>。"), which hermes needs in the
 * transcript but the person did not write. Null for anything else.
 */
export type HermesRunNotice = {
	agent: string;
	runId: string;
	status: string;
	sessionLabel: string;
	sessionId: string;
};

const RUN_NOTICE_RE =
	/^\s*\[后台任务完成通知\]\s*(\S+)\s+运行\s+(\S+)\s+已结束，状态：([^，。\s]+)(?:，([^：\n]+)：([^。\n]+))?/;

export const parseHermesRunNotice = (
	message:
		| {
				role?: string;
				content?: unknown;
				hermes_notice?: unknown;
		  }
		| null
		| undefined
): HermesRunNotice | null => {
	if (!message || message.role !== 'user') return null;
	const content = typeof message.content === 'string' ? message.content : '';
	const match = content.match(RUN_NOTICE_RE);
	if (match) {
		return {
			agent: match[1],
			runId: match[2],
			status: match[3],
			sessionLabel: (match[4] ?? '').trim(),
			sessionId: (match[5] ?? '').trim()
		};
	}
	if (message.hermes_notice && typeof message.hermes_notice === 'object') {
		const notice = message.hermes_notice as Record<string, unknown>;
		return {
			agent: String(notice.source ?? 'runner'),
			runId: String(notice.run_id ?? ''),
			status: '',
			sessionLabel: '',
			sessionId: ''
		};
	}
	return null;
};

/**
 * A 协作台 team's conclusion posted into its chat ("[协作任务结论] 「标题」已完成，…"; run id
 * "team:<team id>:<version>"): the line reads as the team's, and links back to its page.
 */
export const describeTeamNotice = (
	notice: HermesRunNotice,
	content: unknown
): { headline: string; teamId: string } | null => {
	if (notice.agent !== 'team') return null;
	const text = typeof content === 'string' ? content : '';
	const match = text.match(/「(.+?)」(已完成|已停止)/);
	const teamId = notice.runId.match(/^team:([^:]+):/)?.[1] ?? '';
	return {
		headline: match ? `🤝 协作「${match[1]}」${match[2]} · 负责人的结论` : '🤝 协作的结论',
		teamId
	};
};

/**
 * A 精答 answer or a 讨论台 conclusion posted back into the chat it was dispatched from
 * ("[精答结果] 「问题」由「助手」回答…"; run id "answer:<chat id>:<message id>" /
 * "discuss:<chat id>:<message id>"): the line reads as the mode's, and links to its page.
 */
export const describeModeNotice = (
	notice: HermesRunNotice,
	content: unknown
): { kind: 'answer' | 'discuss'; headline: string; href: string; label: string } | null => {
	if (notice.agent !== 'answer' && notice.agent !== 'discuss') return null;
	const kind = notice.agent;
	const text = typeof content === 'string' ? content : '';
	const chatId = notice.runId.match(/^(?:answer|discuss):([^:]+):/)?.[1] ?? '';
	const question = text.match(/「(.+?)」/)?.[1] ?? '';
	const by = text.match(/由「(.+?)」回答/)?.[1] ?? '';
	const format = text.match(/：\d+ 个模型(.+?)（/)?.[1] ?? '讨论';
	const subject = question ? `「${question}」` : '';
	return {
		kind,
		headline:
			kind === 'answer'
				? `🎯 精答${subject}${by ? ` · ${by} 的回答` : ' 的回答'}`
				: `💬 ${format}${subject} · 主持人的结论`,
		href: chatId ? `/${kind}/${chatId}` : '',
		label: kind === 'answer' ? '精答' : '讨论台'
	};
};

/**
 * A team's result as the chat shows it: its last line — the way to the result page, its files and
 * its record ("在协作台看：[结果页](/teams/<id>/conclusion) · …", or the older single link) — is
 * shown as buttons that open each part in place (TeamResultBar), so it is taken off the text, and
 * so is the rule above it when nothing else (the lead's acceptance) sits under the rule. null when
 * the content does not end with that line.
 */
export const splitTeamReport = (content: unknown, teamId: string): { body: string } | null => {
	const text = typeof content === 'string' ? content.replace(/\s+$/, '') : '';
	if (!teamId || !text) return null;
	const lines = text.split('\n');
	const last = lines[lines.length - 1] ?? '';
	if (
		!/\]\(\/teams\/[^)\s]+\/conclusion[^)\s]*\)/.test(last) ||
		!last.includes(`/teams/${teamId}/conclusion`)
	) {
		return null;
	}
	const rest = lines.slice(0, -1);
	while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
	if (rest.length && /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(rest[rest.length - 1])) rest.pop();
	return { body: rest.join('\n').replace(/\s+$/, '') };
};

const NOTICE_STATUS: Record<string, { icon: string; label: string }> = {
	success: { icon: '✅', label: '已完成' },
	question: { icon: '❓', label: '等你决定' },
	max_turns: { icon: '⏸', label: '达到轮数上限' },
	quota_blocked: { icon: '⛔', label: '没有启动' },
	timeout: { icon: '⏱', label: '超时' },
	stopped: { icon: '⏹️', label: '已停止' }
};

// The runner's own first report line: "⏳ reclaude 运行 <id> · 额度用完，暂停中，约 04:31 自动接着跑（不用管）".
const REPORT_HEADLINE_RE = /^\s*(\S+)\s+(官方\s+Claude|\S+)\s+运行\s+(\S+)\s+·\s+(.+?)\s*$/;

/** The run id in a runner report's first line ("✅ reclaude 运行 <id> · 已完成"), or null. */
export const getRunReportRunId = (content: unknown): string | null =>
	(typeof content === 'string' ? content : '').split('\n', 1)[0].match(REPORT_HEADLINE_RE)?.[3] ??
	null;

// Hermes' own notices in a Telegram / QQ session brought in by 导入 (backend
// hermes_wrappers.internal_notice): a background delegation or process
// reporting back to Hermes, not a runner's report to the person.
const HERMES_INTERNAL_NOTICES: Record<string, string> = {
	'hermes-delegation': '🧩 后台委派已完成',
	'hermes-process': '⚙️ 后台进程有结果',
	'hermes-system': '🔔 Hermes 系统提示'
};

/** The notice line for one of Hermes' own notices, or null for any other notice. */
export const describeHermesInternalNotice = (notice: HermesRunNotice): string | null =>
	HERMES_INTERNAL_NOTICES[notice.agent] ?? null;

/**
 * "✅ reclaude 已完成" for the notice line. With the report under it, the
 * runner's own headline wins: it knows more than the status word (a run parked
 * until the quota resets ends as "error" but resumes by itself).
 */
export const describeHermesRunNotice = (notice: HermesRunNotice, report?: unknown): string => {
	const internal = describeHermesInternalNotice(notice);
	if (internal) return internal;
	const headline = (typeof report === 'string' ? report : '')
		.split('\n', 1)[0]
		.match(REPORT_HEADLINE_RE);
	if (headline && headline[3] === notice.runId) {
		// "（不用管）" and the like are asides for the full report, not the pill.
		const label = headline[4].replace(/（[^（）]*）$/, '').trim();
		if (label) return `${headline[1]} ${headline[2]} ${label}`;
	}
	const status = NOTICE_STATUS[notice.status] ?? {
		icon: notice.status ? '❌' : '📋',
		label: notice.status ? `没有正常完成（${notice.status}）` : '已结束'
	};
	return `${status.icon} ${notice.agent === 'officlaude' ? '官方 Claude' : notice.agent} ${status.label}`;
};

/**
 * The line a completion notice shows as, whoever posted it: a team's conclusion, a 精答 / 讨论
 * result, one of Hermes' own, or a runner's ("✅ 官方 Claude 已完成 · 1 分 55 秒"). `report` is the
 * reply under it.
 */
export const describeNotice = (
	notice: HermesRunNotice,
	content: unknown,
	report?: unknown
): string => {
	const team = describeTeamNotice(notice, content);
	if (team) return team.headline;
	const mode = describeModeNotice(notice, content);
	if (mode) return `${mode.headline} · 已送达`;
	const internal = describeHermesInternalNotice(notice);
	if (internal) return internal;
	const duration = formatRunDuration(reportDurationSeconds(report));
	return [describeHermesRunNotice(notice, report), duration].filter(Boolean).join(' · ');
};

/**
 * The run's duration in seconds from the report under the notice, whose
 * second line reads "Claude 会话 … · 12 轮 · 27m47s"; null when absent.
 */
export const reportDurationSeconds = (report: unknown): number | null => {
	const details = (typeof report === 'string' ? report : '').split('\n', 3)[1] ?? '';
	const match = details.match(/(?:^|·\s*)((?:\d+h)?(?:\d+m)?(?:\d+s)?)\s*$/);
	if (!match || !match[1]) return null;
	const part = (unit: string) => Number(match[1].match(new RegExp(`(\\d+)${unit}`))?.[1] ?? 0);
	const seconds = part('h') * 3600 + part('m') * 60 + part('s');
	return seconds > 0 ? seconds : null;
};

/**
 * The report's figures line for the notice's 详情: "claude-opus-5-5[1m] · Claude 会话 c6fe25fb ·
 * $4.18 · 52 轮 · 20m47s" reads "claude-opus-5-5 · $4.18 · 52 轮 · 用时 20 分 47 秒" — the
 * session is listed in full right below, the context tag and the compact time are not for reading.
 */
export const describeReportFigures = (details: string): string =>
	String(details ?? '')
		.split(' · ')
		.map((part) => part.trim())
		.filter((part) => part && !/(会话|conversation|thread|session)\s+\S+$/i.test(part))
		.map((part) => {
			const time = part.match(/^(共 )?((?:\d+h)?(?:\d+m)?(?:\d+s)?)$/);
			if (time && time[2]) {
				const seconds = reportDurationSeconds(`x\nx · ${time[2]}`);
				const human = seconds ? formatRunDuration(seconds) : '';
				return human ? `${time[1] ?? ''}用时 ${human}` : part;
			}
			return part.replace(/\[[^\]]*\]$/, '');
		})
		.join(' · ');

/**
 * A runner report under its notice line, split for the chat: the runner's own two header
 * lines ("✅ agy 运行 <id> · 已完成" / "AGY conversation e87… · 1 轮") repeat what the
 * notice line right above already says, so the page shows the body only and the notice's
 * 详情 shows the second line (model, cost, turns, time). null when the content does not
 * start with this run's headline (an old report, a team's conclusion, a reply in its place).
 */
export const splitRunReport = (
	content: unknown,
	runId: string
): { headline: string; details: string; body: string } | null => {
	const text = typeof content === 'string' ? content : '';
	if (!runId || !text) return null;
	const lines = text.split('\n');
	const headline = lines[0]?.match(REPORT_HEADLINE_RE);
	if (!headline || headline[3] !== runId) return null;
	// The second line is the details line when it is not blank and not the body's start.
	const second = (lines[1] ?? '').trim();
	const details = second && !/^(#|[-*>]|```|<)/.test(second) ? second : '';
	const body = lines
		.slice(details ? 2 : 1)
		.join('\n')
		.replace(/^\s*\n/, '')
		.trimStart();
	return { headline: lines[0].trim(), details, body };
};
