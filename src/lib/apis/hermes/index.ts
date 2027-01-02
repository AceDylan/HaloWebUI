import { WEBUI_API_BASE_URL } from '$lib/constants';

export type HermesActiveRunApproval = {
	request_id?: string;
	command?: string;
	description?: string;
	since?: number;
};

export type HermesActiveRun = {
	chat_id: string;
	message_id: string;
	run_id: string;
	started_at: number;
	steers: number;
	title: string | null;
	/** The run is paused on a command approval nobody has answered yet. */
	awaiting_approval?: boolean;
	approval?: HermesActiveRunApproval | null;
};

const jsonHeaders = (token: string) => ({
	Accept: 'application/json',
	'Content-Type': 'application/json',
	authorization: `Bearer ${token}`
});

export class HermesSteerError extends Error {
	status: number;
	detail: string;
	code: string;

	constructor(status: number, detail: string, code = '') {
		super(detail);
		this.name = 'HermesSteerError';
		this.status = status;
		this.detail = detail;
		this.code = code;
	}

	/** 404: no run is registered for the chat (it finished, or the server restarted). */
	get runEnded(): boolean {
		return this.status === 404 || (this.status === 409 && this.code !== 'steer_target_changed');
	}
}

/**
 * Inject guidance only into the selected reply/run, never its successor.
 * A target conflict is distinct from a run that stopped accepting input.
 */
export const steerHermesRun = async (
	token: string,
	chatId: string,
	messageId: string,
	runId: string,
	text: string
): Promise<{ accepted: boolean; run_id: string }> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/steer`, {
		method: 'POST',
		headers: jsonHeaders(token),
		body: JSON.stringify({ chat_id: chatId, message_id: messageId, run_id: runId, text })
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		const detail = body?.detail;
		throw new HermesSteerError(
			res.status,
			(typeof detail === 'string' ? detail : detail?.message) ?? `${res.status} ${res.statusText}`,
			detail?.code
		);
	}
	return await res.json();
};

/** The signed-in user's hermes runs that are executing right now. */
export const getActiveHermesRuns = async (token: string): Promise<HermesActiveRun[]> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/runs`, {
		method: 'GET',
		headers: jsonHeaders(token)
	});
	if (!res.ok) {
		return [];
	}
	const data = await res.json();
	return Array.isArray(data?.runs) ? data.runs : [];
};

export type HermesSession = {
	id: string;
	source: string;
	title: string;
	preview: string;
	message_count: number;
	started_at: number | string | null;
	last_active: number | string | null;
	model: string | null;
	imported: boolean;
};

const detailOf = async (res: Response) => {
	const body = await res.json().catch(() => ({}));
	return body?.detail ?? `${res.status} ${res.statusText}`;
};

export type HermesSessionPage = {
	sessions: HermesSession[];
	/** The hermes offset this page stopped at; pass it back to read the next one. */
	next_offset: number;
	has_more: boolean;
};

/**
 * One page of hermes sessions from another surface (telegram | qqbot | cli),
 * newest first.
 *
 * Cursor paging, not page numbers: hermes reports no total for a source, so
 * there is nothing to build a numbered pager from. Start at offset 0 and walk
 * forward with the `next_offset` each answer carries, while `has_more` holds.
 */
export const getHermesSessions = async (
	token: string,
	source = 'telegram',
	{ limit = 20, offset = 0 }: { limit?: number; offset?: number } = {}
): Promise<HermesSessionPage> => {
	const params = new URLSearchParams({
		source,
		limit: `${limit}`,
		offset: `${offset}`
	});
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/sessions?${params}`, {
		method: 'GET',
		headers: jsonHeaders(token)
	});
	if (!res.ok) {
		throw await detailOf(res);
	}
	const data = await res.json();
	const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
	return {
		sessions,
		// An older backend answers `{sessions}` alone: treat that as the one
		// page it is instead of paging past the end of it.
		next_offset:
			typeof data?.next_offset === 'number' ? data.next_offset : offset + sessions.length,
		has_more: data?.has_more === true
	};
};

/**
 * Search recent hermes sessions across Telegram / QQ / CLI (unimported by default, for ⌘K).
 */
export const searchHermesSessionPage = async (
	token: string,
	query: string,
	{
		limit = 8,
		includeImported = false,
		source
	}: { limit?: number; includeImported?: boolean; source?: string } = {}
): Promise<{ sessions: HermesSession[]; unavailable: string[] }> => {
	const q = query.trim();
	if (!q) return { sessions: [], unavailable: [] };
	const params = new URLSearchParams({
		q,
		limit: `${limit}`,
		include_imported: includeImported ? 'true' : 'false'
	});
	if (source) params.set('source', source);
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/sessions/search?${params}`, {
		method: 'GET',
		headers: jsonHeaders(token)
	});
	if (!res.ok) {
		throw await detailOf(res);
	}
	const data = await res.json();
	if (!Array.isArray(data?.sessions)) throw new Error('会话搜索响应异常');
	return {
		sessions: data.sessions,
		unavailable: Array.isArray(data.unavailable_sources)
			? data.unavailable_sources.filter((s: unknown): s is string => typeof s === 'string' && ['telegram', 'qqbot', 'cli'].includes(s))
			: []
	};
};

// Single-source session picker: an unavailable selected channel is a failed request, not zero hits.
export const searchHermesSessions = async (...args: Parameters<typeof searchHermesSessionPage>): Promise<HermesSession[]> => {
	const page = await searchHermesSessionPage(...args);
	if (page.unavailable.length) throw new Error('会话来源暂不可用，请重试');
	return page.sessions;
};

export const restoreHidden = async (token:string, item:TaskInboxItem) => {
	const response=await fetch(WEBUI_API_BASE_URL+'/hermes/inbox/restore',{method:'POST',headers:jsonHeaders(token),
		body:JSON.stringify({id:item.id,run_id:item.run_id})});
	if (!response.ok) throw await detailOf(response);
};

export type RunnerModel = {
	model?: string | null;
	reasoning_effort?: string | null;
	model_source?: 'runtime' | 'config' | null;
};

export type TaskInboxItem = RunnerModel & {
	duration_s?:number;
	cost_usd?:number;
	cost_estimated?:boolean;
	cost_partial?:boolean;
	id: string;
	/** Execution handle for this card only. Never infer it from a chat ID. */
	stop_ref?: string | null;
	bucket: 'attention' | 'running' | 'ended';
	kind: 'hermes' | 'runner' | 'team' | 'answer' | 'discuss' | 'video' | 'auto' | 'chat' | 'image' | 'session';
	source: 'web' | 'telegram' | 'qqbot' | 'cli';
	title: string;
	status: string;
	status_label: string;
	summary?: string;
	/** Cross-channel runner still going: what it last said it is doing (Hermes run_stats progress). */
	activity?: string;
	href?: string | null;
	chat_id?: string | null;
	session_id?: string | null;
	imported?: boolean;
	run_id?: string | null;
	agent?: string | null;
	timestamp: number;
	unread?: boolean;
	/** Explicit recovery semantics on failed/stopped tasks: continue original vs start fresh. */
	recovery?: 'continue' | 'restart' | null;
	/** Where it is started again with its goal filled in (协作). */
	restart_href?: string | null;
};

export type InboxSource = 'telegram' | 'qqbot' | 'runner';
export type InboxSourceStatus = 'ok' | 'unavailable' | 'not_configured' | 'not_applicable';
export type TaskInboxResponse = {
	hidden?: TaskInboxItem[];
	/** Older ended rows exist: ask for the next `endedPage` (each page returns the whole wider window). */
	has_more_ended?: boolean;
	/** Older rows exist but the server will not read further back. */
	ended_window_full?: boolean;
	/** Absent on older backends. Counts still refer only to returned items. */
	source_status?: Partial<Record<InboxSource, InboxSourceStatus>>;
	days: number;
	attention: TaskInboxItem[];
	running: TaskInboxItem[];
	ended: TaskInboxItem[];
	counts: { attention: number; running: number; ended: number };
};

/**
 * Unified Task Inbox: waiting-for-user, running, and recently ended tasks across web workbenches,
 * background runners, and Telegram/QQ Hermes sessions.
 */
export const getTaskInbox = async (
	token: string,
	days = 7,
	endedPage = 1
): Promise<TaskInboxResponse> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/inbox?days=${days}&ended_page=${endedPage}`, {
		method: 'GET',
		cache: 'no-store',
		headers: jsonHeaders(token)
	});
	if (res.status === 401) {
		throw new HermesSessionExpiredError();
	}
	if (!res.ok) {
		throw await detailOf(res);
	}
	const data = await res.json();
	if (!Array.isArray(data?.attention) || !Array.isArray(data?.running) || !Array.isArray(data?.ended)) {
		throw new Error('任务收件箱返回的数据不完整');
	}
	const { attention, running, ended } = data;
	return {
		days: typeof data?.days === 'number' ? data.days : days,
		source_status: data?.source_status,
		hidden: Array.isArray(data.hidden) ? data.hidden : [],
		has_more_ended: data?.has_more_ended === true,
		ended_window_full: data?.ended_window_full === true,
		attention,
		running,
		ended,
		counts: {
			attention: data?.counts?.attention ?? attention.length,
			running: data?.counts?.running ?? running.length,
			ended: data?.counts?.ended ?? ended.length
		}
	};
};

export type TaskInboxAction = 'stop' | 'hide';
export type TaskInboxActionResult = {
	status: boolean;
	id: string;
	outcome: 'stopped' | 'ended' | 'unconfirmed' | 'unsupported' | 'not_requested';
	stopped: boolean;
	dismissed: boolean;
};

/** Do not fall back to /remove: older servers interpreted that as stop *and* hide. */
export const actOnTaskInboxItem = async (
	token: string, id: string, action: TaskInboxAction, stopRef?: string
): Promise<TaskInboxActionResult> => {
	const scoped = action === 'stop' && !!stopRef;
	if (action === 'stop' && !scoped && !/^(runner|team|auto):/.test(id)) {
		throw new Error('当前执行未核实，请刷新后再试');
	}
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/inbox/${scoped ? 'stop-instance' : 'action'}`, {
		method: 'POST', headers: jsonHeaders(token), body: JSON.stringify(scoped ? { id, stop_ref: stopRef } : { id, action })
	});
	if (res.status === 401) throw new HermesSessionExpiredError();
	if (!res.ok) throw await detailOf(res);
	return await res.json();
};

/** What an 「等我处理」 task waits for, when it can be settled without opening it. */
export type TaskInboxAsk =
	| { type: 'question'; run_id: string; runner: string; question: string; where: string }
	| {
			type: 'approval';
			ref: string;
			command: string;
			/** The command is longer than what is sent here. */
			cut: boolean;
			description: string;
			/** Unix seconds; refused by itself after that. */
			deadline?: number | null;
			choices: { key: string; label: string }[];
	  }
	| { type: 'answered' }
	| { type: 'open' };

export const getTaskInboxAsk = async (token: string, id: string): Promise<TaskInboxAsk> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/inbox/ask?id=${encodeURIComponent(id)}`, {
		cache: 'no-store',
		headers: jsonHeaders(token)
	});
	if (res.status === 401) throw new HermesSessionExpiredError();
	if (!res.ok) throw await detailOf(res);
	return await res.json();
};

export const answerTaskInboxAsk = async (
	token: string,
	id: string,
	answer: { text: string } | { choice: string; ref: string }
): Promise<void> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/inbox/answer`, {
		method: 'POST',
		headers: jsonHeaders(token),
		body: JSON.stringify({ id, ...answer })
	});
	if (res.status === 401) throw new HermesSessionExpiredError();
	if (!res.ok) throw await detailOf(res);
};

/**
 * Import a hermes session as a chat (id = session id, so the chat continues
 * that session). Idempotent: an already-imported session returns its chat.
 */
export const importHermesSession = async (
	token: string,
	sessionId: string
): Promise<{
	chat_id: string;
	title: string;
	created: boolean;
	updated?: boolean;
	imported_turns: number;
	/** Continued in HaloWebUI since the import: its messages are kept as they are. */
	continued_here?: boolean;
	/** Of a chat continued here: the turns said on Telegram / QQ since, added after its messages. */
	appended_turns?: number;
}> => {
	const res = await fetch(
		`${WEBUI_API_BASE_URL}/hermes/sessions/${encodeURIComponent(sessionId)}/import`,
		{
			method: 'POST',
			headers: jsonHeaders(token),
			body: JSON.stringify({})
		}
	);
	if (!res.ok) {
		throw await detailOf(res);
	}
	return await res.json();
};

/** Rename a Telegram / QQ / CLI session in Hermes (admin). An imported chat keeps its own title. */
export const renameHermesSession = async (token: string, sessionId: string, title: string) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/sessions/${encodeURIComponent(sessionId)}`, {
		method: 'PATCH',
		headers: jsonHeaders(token),
		body: JSON.stringify({ title })
	});
	if (!res.ok) throw await detailOf(res);
	return (await res.json()) as { id: string; title: string };
};

/** Delete a session and its messages from Hermes (admin). An imported chat stays in HaloWebUI. */
export const deleteHermesSession = async (token: string, sessionId: string) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/sessions/${encodeURIComponent(sessionId)}`, {
		method: 'DELETE',
		headers: jsonHeaders(token)
	});
	if (!res.ok) throw await detailOf(res);
	return (await res.json()) as { id: string; deleted: boolean };
};

/**
 * Push one test message through the notification webhook: the URL given here
 * (the unsaved form value) first, the saved one otherwise.
 */
export const testNotificationWebhook = async (
	token: string,
	url: string
): Promise<{ status: boolean }> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/webhook-test`, {
		method: 'POST',
		headers: jsonHeaders(token),
		body: JSON.stringify({ url })
	});
	if (!res.ok) {
		throw await detailOf(res);
	}
	return await res.json();
};

/** One step of a background runner: its number, its kind, what it was about, and whether it failed. */
export type RunBeat = { n: number; k: 'scout' | 'forge' | 'test' | 'ship' | 'web' | 'other'; w?: string; f?: boolean };

/** A background runner (reclaude / codex / agy) as its last progress report described it. */
export type HermesBackgroundRun = RunnerModel & {
	run_id: string;
	chat_id: string;
	agent: string;
	status: string;
	started_at: number | null;
	step: number | null;
	last_activity: string;
	/** its last steps, oldest first (a reporter from before 2027-01-01 sends none) */
	beats?: RunBeat[];
	updated_at: number;
	title?: string | null;
	/** how long this agent's tasks usually take, in seconds: the middle half, and what nine in ten stay under */
	usual?: { low: number; high: number; long: number };
};

/** Other work, including Hermes before registration and video tasks between reports. */
export type WorkActivityItem = {
	kind: 'chat' | 'image' | 'video' | 'answer' | 'discuss' | 'team' | 'auto';
	id: string;
	chat_id: string | null;
	title: string | null;
	href: string;
	started_at: number;
	state: 'running' | 'waiting';
	note?: string | null;
};

export type HermesActivity = {
	runs: HermesActiveRun[];
	unread: string[];
	background: HermesBackgroundRun[];
	work: WorkActivityItem[];
};

/** The sign-in behind the token is gone (a framed Hub session lasts 12h). */
export class HermesSessionExpiredError extends Error {
	constructor() {
		super('session expired');
		this.name = 'HermesSessionExpiredError';
	}
}

/**
 * Runs executing now plus the chats whose run finished and has not been opened
 * since — one poll feeds both sidebar indicators.
 */
export const getHermesActivity = async (token: string): Promise<HermesActivity> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/runs`, { headers: jsonHeaders(token) });
	if (res.status === 401) {
		throw new HermesSessionExpiredError();
	}
	if (!res.ok) {
		throw await detailOf(res);
	}
	const data = await res.json();
	return {
		runs: Array.isArray(data?.runs) ? data.runs : [],
		unread: Array.isArray(data?.unread) ? data.unread : [],
		background: Array.isArray(data?.background) ? data.background : [],
		work: Array.isArray(data?.work) ? data.work : []
	};
};

/** Opening a chat clears the unread mark its finished hermes run left. */
export const markHermesChatRead = async (token: string, chatId: string): Promise<void> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/chats/${encodeURIComponent(chatId)}/read`, {
		method: 'POST',
		headers: jsonHeaders(token)
	});
	if (!res.ok) {
		throw await detailOf(res);
	}
};

export type HermesRunnerStopResult = {
	stopped: boolean;
	run_id: string;
	agent: string;
	chat_id: string;
	/** False when a hermes turn was running in the chat, so no "已停止" line was added. */
	report_shown: boolean;
	resumable?: boolean;
};

/** Stop a background runner (reclaude / codex / agy) one of the user's chats launched. */
export const stopHermesBackgroundRunner = async (
	token: string,
	runId: string
): Promise<HermesRunnerStopResult> => {
	const res = await fetch(
		`${WEBUI_API_BASE_URL}/hermes/runners/${encodeURIComponent(runId)}/stop`,
		{ method: 'POST', headers: jsonHeaders(token) }
	);
	if (!res.ok) {
		throw await detailOf(res);
	}
	return res.json();
};

export type RunnerSideExchange = {
	id: string;
	/** Unix seconds. */
	at: number;
	question: string;
	/** Neither while it is being answered. */
	answer?: string;
	error?: string;
};

export type RunnerSideChat = {
	runner: string;
	/** The task's current round. */
	run_id: string;
	running: boolean;
	exchanges: RunnerSideExchange[];
};

/**
 * 旁聊: what a chat asked about its background run, or with `question` one more, answered (up to
 * two minutes). The run is not told. The answer is kept even when this page goes away meanwhile.
 */
export const runnerSideChatThread = async (
	token: string,
	run: { run_id: string; agent: string; chat_id: string },
	question?: string
): Promise<RunnerSideChat> => {
	const { run_id, agent, chat_id } = run;
	const url = `${WEBUI_API_BASE_URL}/hermes/runners/${encodeURIComponent(run_id)}/side-chat`;
	const res = await (question === undefined
		? fetch(`${url}?${new URLSearchParams({ agent, chat_id })}`, { headers: jsonHeaders(token) })
		: fetch(url, {
				method: 'POST',
				headers: jsonHeaders(token),
				body: JSON.stringify({ agent, chat_id, question })
			}));
	if (!res.ok) {
		throw await detailOf(res);
	}
	return res.json();
};

export type HermesModelProvider = {
	slug: string;
	name: string;
	current: boolean;
	models: string[];
};

export type HermesModelOptions = {
	/** hermes' configured default model and provider. */
	model: string;
	provider: string;
	providers: HermesModelProvider[];
	/** The Message Gateway thinking level hermes applies to every model request. */
	reasoning_effort?: string;
};

/** The models hermes can run a chat with, grouped by provider. */
export const getHermesModelOptions = async (token: string): Promise<HermesModelOptions> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/model-options`, {
		method: 'GET',
		headers: jsonHeaders(token)
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body?.detail ?? `HTTP ${res.status}`);
	}
	return res.json();
};

export type HermesStatusCheck = {
	status: string;
	active_api_runs?: number;
	process_completions?: number;
	active_delegations?: number;
};

export type HermesPlatformStatus = { id: string; state: string; error: string | null };
export type HermesStatusSnapshot = {
	status: string;
	version: string | null;
	gateway_state: string;
	gateway_busy: boolean;
	gateway_drainable: boolean;
	active_agents: number | null;
	exit_reason: string | null;
	updated_at: string | null;
	platforms: HermesPlatformStatus[];
	checks: Record<string, HermesStatusCheck>;
};

export type HermesInstalledSkill = { name: string; description: string; category: string };

export type HermesHealthState = 'ok' | 'degraded' | 'down';

/** The gateway in one word, for the composer's Hermes chip (any signed-in user). */
export const getHermesHealth = async (token: string): Promise<HermesHealthState> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/health`, { headers: jsonHeaders(token) });
	if (!res.ok) throw await detailOf(res);
	const body = await res.json();
	const state = body?.state;
	if (state !== 'ok' && state !== 'degraded' && state !== 'down') {
		throw new Error('bad health state');
	}
	return state;
};

const adminCall = async <T>(token: string, path: string): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/${path}`, { headers: jsonHeaders(token) });
	if (!res.ok) throw await detailOf(res);
	return res.json();
};
export const getHermesStatus = (token: string) => adminCall<HermesStatusSnapshot>(token, 'status');
export const getHermesSkills = async (token: string) =>
	(await adminCall<{ skills: HermesInstalledSkill[] }>(token, 'skills')).skills;

// ---- 消息网关: Hermes' own gateway (Telegram, QQ…; admin only) ----

export type HermesGatewayPlatform = {
	id: string;
	/** connected | connecting | retrying | degraded | paused | off | failed | unknown */
	state: string;
	/** false: switched off (kept in hermes' config.yaml) */
	enabled: boolean;
	/** false for the web's own api_server: the page reaches Hermes through it */
	switchable: boolean;
	/** an error code, never the message (it may carry tokens or paths) */
	error: string | null;
};
/** Hermes' emergency stop (``hermes pause``): cron, Kanban dispatch and new Telegram/QQ turns
 * wait; running work and the web's own Hermes chats go on. */
export type HermesEstop = { engaged: boolean; reason: string | null; engaged_at: string | null };
export type HermesGateway = {
	gateway: { state: 'running' | 'restarting' | 'unknown'; active: number };
	platforms: HermesGatewayPlatform[];
	/** null: the Hermes plugin predates the emergency stop */
	estop?: HermesEstop | null;
};
/** One ERROR/CRITICAL entry of Hermes' errors.log, redacted on the Hermes side. */
export type HermesErrorEntry = {
	at: string;
	level: string;
	logger: string;
	message: string;
	/** a traceback's last line (the exception) */
	detail: string | null;
	/** the same logger + message back to back */
	count: number;
};

const gatewayPost = async <T>(token: string, path: string, body?: unknown): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/gateway${path}`, {
		method: 'POST',
		headers: jsonHeaders(token),
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	if (!res.ok) throw await detailOf(res);
	return res.json();
};
export const getHermesGateway = (token: string) => adminCall<HermesGateway>(token, 'gateway');
export const switchHermesGatewayPlatform = (token: string, id: string, enabled: boolean) =>
	gatewayPost<HermesGateway>(
		token,
		`/platforms/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`
	);
export const restartHermesGateway = (token: string) =>
	gatewayPost<{ restarting: boolean; active: number }>(token, '/restart');
export const setHermesEstop = async (token: string, engaged: boolean, reason?: string) =>
	(
		await gatewayPost<{ estop: HermesEstop | null }>(token, '/estop', {
			engaged,
			reason: reason?.trim() || null
		})
	).estop;
export const getHermesRecentErrors = async (token: string) =>
	(await adminCall<{ entries: HermesErrorEntry[] }>(token, 'gateway/errors')).entries;

/** A Hermes skill (``skills.disabled`` in its config.yaml): a switch applies on the next turn. */
export type HermesSkillSwitch = { name: string; category: string; description: string; enabled: boolean };
/** A Hermes plugin (``hermes plugins enable|disable``): a switch applies when the gateway restarts. */
export type HermesPluginSwitch = {
	name: string;
	description: string;
	source: string;
	enabled: boolean;
	/** false for the plugins carrying HaloWebUI and the run / vault guards */
	switchable: boolean;
};
export type HermesExtensions = {
	skills: HermesSkillSwitch[];
	plugins: HermesPluginSwitch[];
	plugins_apply_on_restart: boolean;
};
export const getHermesExtensions = (token: string) => adminCall<HermesExtensions>(token, 'gateway/extensions');
export const switchHermesExtension = (
	token: string,
	kind: 'skills' | 'plugins',
	name: string,
	enabled: boolean
) => gatewayPost<HermesExtensions>(token, '/extensions', { kind, name, enabled });

// ---- 定时任务 (hermes cron jobs; admin only) ----

export type HermesJobSchedule = {
	kind: 'cron' | 'interval' | 'once' | string;
	expr?: string;
	minutes?: number;
	run_at?: string;
	display?: string;
};

export type HermesJob = {
	id: string;
	name: string;
	prompt: string;
	/** A script job runs this file under ~/.hermes/scripts without a model turn (no_agent). */
	script: string | null;
	no_agent: boolean;
	skills: string[] | null;
	model?: string | null;
	provider?: string | null;
	schedule: HermesJobSchedule;
	schedule_display: string | null;
	repeat: { times: number | null; completed: number } | null;
	enabled: boolean;
	/** scheduled | paused | running | completed */
	state: string;
	paused_reason: string | null;
	created_at: string | null;
	next_run_at: string | null;
	last_run_at: string | null;
	/** ok | error | null (never ran) */
	last_status: string | null;
	last_error: string | null;
	last_delivery_error: string | null;
	/** local | telegram:<chat> | origin … */
	deliver: string;
	failure_streak: number | null;
	latest_execution: {
		status: string | null;
		started_at: string | null;
		finished_at: string | null;
		error: string | null;
		delivery_outcome: string | null;
	} | null;
};

/** One run of a cron job (Hermes cron/executions.db), newest first. */
export type HermesJobExecution = {
	/** claimed | running | completed | failed | unknown */
	status: string;
	/** builtin (the schedule) | direct (立即运行) … */
	source: string | null;
	claimed_at: string | null;
	started_at: string | null;
	finished_at: string | null;
	/** the slot the schedule meant (UTC) */
	scheduled_at: string | null;
	/** delivered | suppressed | failed … */
	delivery: string | null;
	error: string | null;
};

export type HermesJobOutput = { name: string; size: number; content: string; truncated: boolean };

export type HermesJobFields = {
	name: string;
	schedule: string;
	prompt?: string;
	deliver?: string;
	skills?: string[];
	repeat?: number | null;
};

const jobsCall = async <T>(
	token: string,
	method: string,
	path = '',
	body?: unknown
): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/jobs${path}`, {
		method,
		headers: jsonHeaders(token),
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	if (!res.ok) {
		throw await detailOf(res);
	}
	return res.json();
};

export const listHermesJobs = async (token: string) =>
	(await jobsCall<{ jobs: HermesJob[] }>(token, 'GET')).jobs;

export const createHermesJob = async (token: string, fields: HermesJobFields) =>
	(await jobsCall<{ job: HermesJob }>(token, 'POST', '', fields)).job;

export const updateHermesJob = async (
	token: string,
	id: string,
	fields: Partial<HermesJobFields>
) => (await jobsCall<{ job: HermesJob }>(token, 'PATCH', `/${encodeURIComponent(id)}`, fields)).job;

export const deleteHermesJob = async (token: string, id: string) =>
	jobsCall<{ status: boolean }>(token, 'DELETE', `/${encodeURIComponent(id)}`);

export const hermesJobAction = async (
	token: string,
	id: string,
	action: 'pause' | 'resume' | 'run'
) =>
	(await jobsCall<{ job: HermesJob }>(token, 'POST', `/${encodeURIComponent(id)}/${action}`)).job;

export const resendJobOutput = (token:string, job:HermesJob, output:HermesJobOutput) =>
	jobsCall<{sent:boolean;existing?:boolean}>(token,'POST','/'+encodeURIComponent(job.id)+'/outputs/resend',
		{name:output.name,deliver:job.deliver,last_run_at:job.last_run_at});

export const getHermesJobExecutions = async (token: string, id: string) =>
	(
		await jobsCall<{ executions: HermesJobExecution[] }>(
			token,
			'GET',
			`/${encodeURIComponent(id)}/executions`
		)
	).executions;

export const getHermesJobOutputs = async (token: string, id: string, limit = 3) =>
	(
		await jobsCall<{ outputs: HermesJobOutput[] }>(
			token,
			'GET',
			`/${encodeURIComponent(id)}/outputs?limit=${limit}`
		)
	).outputs;

// ---- 后台任务 usage (admin only) ----

export type RunnerRun = {
	run_id: string;
	agent: string;
	status: string;
	failure_kind: string;
	started_at: number;
	ended_at: number | null;
	duration_s: number | null;
	/** what the runner reported, at API prices (a subscription or relay is not billed this way);
	 * codex / agy report none, so Hermes estimates theirs from tokens (cost_estimated) */
	cost_usd: number | null;
	cost_estimated?: boolean;
	cost_partial?: boolean;
	cost_source?: string;
	cost_notice?: string;
	pricing_updated_at?: string;
	/** this run's own tokens (a resumed run without its predecessor's) */
	tokens?: {
		input: number;
		cached: number;
		output: number;
		cache_write?: number;
		cache_write_1h?: number;
	} | null;
	turns: number | null;
	tool_calls: number | null;
	model: string;
	cwd: string;
	/** project name ('' outside a project) */
	project: string;
	/** the project's directory; '' outside a project or from an older Hermes */
	project_root?: string;
	/** where a run outside any project ran: home | temp | team | other */
	project_bucket?: string;
	/** how it was decided: git | registry | team | folder | task | home | temp | other */
	project_source?: string;
	origin: string;
	parent_run: string;
	title: string;
};

export type RunnerQuota = {
	/** Which official account: officlaude (官方 Claude), offiagy, or openai-codex (Hermes Codex); absent from older Hermes. */
	runner?: string;
	label?: string;
	plan?: string;
	banked_resets?: number;
	available: boolean;
	checked_at: number;
	notice?: string;
	windows: { key: string; label: string; utilization: number; resets_at: string | null }[];
};

export type OfficialQuotasResponse = {
	quotas: RunnerQuota[];
	fetched_at: number;
	cache_ttl_seconds?: number;
};

/** Read the admin's three official subscription quotas via the lightweight dedicated endpoint.
 * `fresh` (manual refresh) asks Hermes to re-query instead of answering from its 60 s cache. */
export const getOfficialQuotas = async (
	token: string,
	options: { fresh?: boolean } = {}
): Promise<OfficialQuotasResponse> => {
	const query = options.fresh ? '?fresh=true' : '';
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/quotas${query}`, {
		method: 'GET',
		headers: jsonHeaders(token)
	});
	if (res.status === 401) {
		throw new HermesSessionExpiredError();
	}
	if (!res.ok) {
		throw await detailOf(res);
	}
	const data = await res.json().catch(() => ({}));
	const rawQuotas = Array.isArray(data?.quotas)
		? data.quotas
		: data?.quota && typeof data.quota === 'object'
			? [data.quota]
			: [];
	const fetchedAt =
		typeof data?.fetched_at === 'number' && Number.isFinite(data.fetched_at)
			? data.fetched_at
			: Date.now() / 1000;
	const result: OfficialQuotasResponse = {
		quotas: rawQuotas.filter((item: unknown): item is RunnerQuota =>
			Boolean(item && typeof item === 'object')
		),
		fetched_at: fetchedAt
	};
	if (typeof data?.cache_ttl_seconds === 'number' && Number.isFinite(data.cache_ttl_seconds)) {
		result.cache_ttl_seconds = data.cache_ttl_seconds;
	}
	return result;
};

export const getRunnerStats = async (token: string, days = 30) =>
	(await fetch(`${WEBUI_API_BASE_URL}/hermes/runner-stats?days=${days}`, {
		headers: jsonHeaders(token)
	}).then(async (res) => {
		if (!res.ok) throw await detailOf(res);
		return res.json();
	})) as { days: number; runs: RunnerRun[]; quota?: RunnerQuota; quotas?: RunnerQuota[] };

/** One voyage of the 星际舰队: the first success of a task and its continuations. */
export type RunnerVoyage = {
	id: string;
	agent: string;
	at: number;
	duration_s?: number;
	tool_calls?: number;
	/** only the latest voyages carry these; `run`: the one that succeeded, when not `id` itself */
	run?: string;
	project?: string;
	title?: string;
	/** further runs of the same task */
	later?: string[];
};

/** The fleet's log as the server keeps it: the same on every device, and it outlives the runs.
 * `live` is false when Hermes could not be asked for what has finished since. */
export const getRunnerVoyages = async (token: string) =>
	(await fetch(`${WEBUI_API_BASE_URL}/hermes/voyages`, { headers: jsonHeaders(token) }).then(
		async (res) => {
			if (!res.ok) throw await detailOf(res);
			return res.json();
		}
	)) as { voyages: RunnerVoyage[]; running: string[]; live: boolean };

/** The save of the games of 星港 (utils/orbit_state.py says how each part is merged). */
export type OrbitSave = {
	/** counters that only grow */
	n: Record<string, number>;
	/** records where less is better */
	lo: Record<string, number>;
	/** what has been unlocked */
	own: string[];
	/** counters of one day, the latest 14 days */
	day: Record<string, Record<string, number>>;
	/** choices: the later one wins, by `at` (ms) */
	pref: Record<string, string | number | boolean>;
	/** what was laid out by hand, one text each: the later one of each wins */
	doc: Record<string, { v: string; at: number }>;
	at: number;
};

export const getOrbitState = async (token: string): Promise<OrbitSave> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/orbit-state`, {
		headers: jsonHeaders(token)
	});
	if (!res.ok) throw await detailOf(res);
	return (await res.json()).state as OrbitSave;
};

/** A request that outlives its page may not be larger than 64 KB, or it is not sent at all. */
const KEEPALIVE_MOST = 60_000;
/** Merge into the save on the server; the answer is the merged save. */
export const saveOrbitState = async (
	token: string,
	save: OrbitSave,
	keepalive = false
): Promise<OrbitSave> => {
	const body = JSON.stringify(save);
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/orbit-state`, {
		method: 'PUT',
		headers: jsonHeaders(token),
		body,
		keepalive: keepalive && new TextEncoder().encode(body).length < KEEPALIVE_MOST
	});
	if (!res.ok) throw await detailOf(res);
	return (await res.json()).state as OrbitSave;
};

/** 数字城区 of 星港 (admin): by house, [finished, repairs among them, the last one (seconds), in the last
 * 7 days, still waiting for a decision]. */
export type CityRows = Record<string, number[]>;

/** null: the host never counted. */
export const getOrbitCity = async (token: string): Promise<CityRows | null> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/orbit-city`, { headers: jsonHeaders(token) });
	if (!res.ok) throw await detailOf(res);
	return (await res.json()).city as CityRows | null;
};

/** What was done in HaloWebUI since a moment (utils/orbit_today.py): the day's missions read it. */
export type RealCount = 'redraw' | 'draw' | 'ask' | 'discuss' | 'task' | 'paper' | 'voice' | 'old';
export type TodayCounts = Partial<Record<RealCount, number>>;

export const getOrbitToday = async (token: string, since: number): Promise<TodayCounts> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/orbit-today?since=${Math.floor(since)}`, {
		headers: jsonHeaders(token)
	});
	if (!res.ok) throw await detailOf(res);
	return (await res.json()).counts as TodayCounts;
};

/** Everything done in HaloWebUI so far, as its features keep it: the medals of 成就墙 read it. */
export type OrbitTotals = Record<
	'chats' | 'days' | 'streak' | 'age' | 'pictures' | 'files' | 'teams' | 'asks' | 'discussions' | 'films' | 'autos',
	number
> & {
	/** answers by model */
	models?: Record<string, number>;
};

export const getOrbitTotals = async (token: string): Promise<OrbitTotals> => {
	const offset = -new Date().getTimezoneOffset();
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/orbit-totals?offset=${offset}`, {
		headers: jsonHeaders(token)
	});
	if (!res.ok) throw await detailOf(res);
	return (await res.json()).totals as OrbitTotals;
};

/** Calls of one model in a stretch of time, as the model gateway logs them. */
export type ModelCalls = { n: number; bad: number; gone: number; ms: number; tokens: number; cost: number };
export type ModelCall = {
	id: string;
	model: string;
	/** the version the gateway sent it as, and the channel it went over */
	upstream: string;
	/** what the answer called itself, only where that is another model (a relay may have its own names) */
	reported?: string;
	channel: string;
	/** seconds */
	at: number;
	ms: number;
	source: 'halo' | 'camera' | 'codex' | 'claude' | 'check';
};
export type FaultKind = 'limit' | 'auth' | 'refuse' | 'slow' | 'cut' | 'down';
export type ModelFault = { model: string; channel: string; kind: FaultKind; n: number; at: number; status: number };
export type GatewayCalls = {
	at: number;
	midnight: number;
	today: Record<string, ModelCalls>;
	week: Record<string, ModelCalls>;
	month: Record<string, ModelCalls>;
	/** calls by model of each day, today first */
	days: Array<Record<string, number>>;
	running: ModelCall[];
	latest: Record<string, Pick<ModelCall, 'upstream' | 'reported' | 'channel' | 'at' | 'ms'>>;
	/** the last 24 hours by model, the present one last */
	hours: Record<string, number[]>;
	sources: Partial<Record<ModelCall['source'], number>>;
	feed: Array<ModelCall & { ok: boolean; gone: boolean }>;
	faults: ModelFault[];
	/** names and patterns (gpt*) the gateway has a working channel for */
	served: string[];
};
export type OrbitCrew = {
	calls: GatewayCalls | null;
	/** why there are no calls */
	offline: string | null;
	/** answers in HaloWebUI by model; `rooms`: in which feature, the last thirty days */
	halo: Record<'today' | 'week' | 'month', Record<string, number>> & { rooms: Record<string, Record<string, number>> };
};

/** Which models really work: 星港's 调度塔 (admin only). `since`: this device's midnight, seconds. */
export const getOrbitCrew = async (token: string, since: number): Promise<OrbitCrew> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/orbit-crew?since=${Math.floor(since)}`, {
		headers: jsonHeaders(token)
	});
	if (!res.ok) throw await detailOf(res);
	return (await res.json()) as OrbitCrew;
};

// ---- Hermes 模型路由 (main model, fallback chain, sub-agents, auxiliary, media; admin only) ----

export type HermesRoutingModel = {
	id: string;
	model: string;
	provider: string;
	provider_label?: string;
	auth_kind?: 'custom' | 'oauth' | string;
	base_url: string;
	api_mode: string;
	vision: boolean;
	context_length?: number | null;
	media_capable?: boolean;
	managed_by_halowebui?: boolean;
	halo_connection?: string;
};

export type HermesModelSyncSummary = {
	added: number;
	updated: number;
	removed: number;
	protected: number;
};

export type HermesModelSyncState = {
	pending: boolean;
	reason: string;
	pending_since: number;
	last_attempt_at: number;
	last_sync_at: number;
	last_error: string;
	last_summary: HermesModelSyncSummary | null;
	auto_recovered?: boolean;
};

export type HermesModelSyncAddedItem = {
	id: string;
	model: string;
	provider: string;
	connection_name: string;
	api_mode: string;
	base_url: string;
	key_env: string;
	env_action: string;
	vision: boolean;
};

export type HermesModelSyncUpdatedItem = {
	id: string;
	model: string;
	provider: string;
	connection_name: string;
	changes: string[];
	env_action: string;
};

export type HermesModelSyncRemovedItem = {
	id: string;
	model: string;
};

export type HermesModelSyncProtectedItem = {
	id: string;
	model: string;
	references: string[];
	reason: string;
};

export type HermesModelSyncUaChange = {
	key: string;
	before: string | null;
	after: string | null;
};

export type HermesModelSyncImageChange = {
	engine: string;
	model: string;
	connection_name: string;
	/** 地址 / 模型 / 密钥 */
	changes: string[];
};

/** an inline copy of a model in a routing slot (e.g. a fallback chain) moved along with it */
export type HermesModelSyncRouteChange = {
	/** 主模型兜底链 / 子代理兜底链 / 辅助任务 x … */
	where: string;
	id: string;
	/** 接口地址 / 接口协议 / 上游模型名 / 密钥变量 */
	changes: string[];
};

/** parameters edited by hand in Hermes' config.yaml, kept instead of overwritten */
export type HermesModelSyncManualKept = { id: string; keys: string[] };

export type HermesModelSyncResult = {
	applied: boolean;
	has_changes: boolean;
	added: HermesModelSyncAddedItem[];
	updated: HermesModelSyncUpdatedItem[];
	removed: HermesModelSyncRemovedItem[];
	protected: HermesModelSyncProtectedItem[];
	unchanged: string[];
	ua_changes: HermesModelSyncUaChange[];
	/** Hermes' image engines (gpt-image / google) re-pointed at HaloWebUI's image models */
	image_changes?: HermesModelSyncImageChange[];
	routes_retargeted?: HermesModelSyncRouteChange[];
	manual_kept?: HermesModelSyncManualKept[];
	env_writes?: { var: string; action: string }[];
	history_id?: string;
	sync_state?: HermesModelSyncState;
};

export type HermesAuthProvider = {
	slug: string;
	label: string;
	logged_in: boolean;
	model_count: number;
};

export type HermesRoutingSlot = { model: string; fallback: string[] };

export type HermesRouting = {
	main: string;
	fallback: string[];
	delegation: HermesRoutingSlot;
	auxiliary: Record<string, HermesRoutingSlot>;
	media: { model: string; timeout: number };
	reasoning_effort?: string;
	reasoning_overrides?: Record<string, string>;
};

export type HermesRoutingChange = { path: string; before: unknown; after: unknown };

export type HermesRoutingHistoryEntry = {
	id: string;
	at: number;
	source: string;
	kind?: string;
	changes: HermesRoutingChange[];
};

export type HermesRoutingSnapshot = {
	models: HermesRoutingModel[];
	auth_providers?: HermesAuthProvider[];
	routing: HermesRouting;
	revision: string;
	reasoning_effort: string;
	halo_reasoning_effort?: string;
	history: HermesRoutingHistoryEntry[];
	changes?: HermesRoutingChange[];
	model_sync?: HermesModelSyncState;
};

export type HermesRoutingProbe = {
	model: string;
	ok: boolean;
	latency_ms: number;
	reply: string;
	error: string;
};

const routingCall = async <T>(
	token: string,
	method: string,
	path = '',
	body?: unknown
): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/routing${path}`, {
		method,
		headers: jsonHeaders(token),
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	if (!res.ok) {
		const error: unknown = await detailOf(res);
		throw Object.assign(new Error(String(error)), { status: res.status });
	}
	return res.json();
};

export const getHermesRouting = (token: string, opts?: { refresh?: boolean }) =>
	routingCall<HermesRoutingSnapshot>(token, 'GET', opts?.refresh ? '?refresh=1' : '');

export const saveHermesRouting = (token: string, routing: HermesRouting, revision: string) =>
	routingCall<HermesRoutingSnapshot>(token, 'PUT', '', { routing, revision });

/** Change one auxiliary task's model and nothing else: Hermes merges a partial routing. */
export const saveHermesAuxTask = (token: string, task: string, slot: HermesRoutingSlot) =>
	routingCall<HermesRoutingSnapshot>(token, 'PUT', '', { routing: { auxiliary: { [task]: slot } } });

export const rollbackHermesRouting = (token: string, id: string, revision: string) =>
	routingCall<HermesRoutingSnapshot>(token, 'POST', '/rollback', { id, revision });

export const probeHermesRoutingModel = (token: string, model: string) =>
	routingCall<HermesRoutingProbe>(token, 'POST', '/probe', { model });

export type VersionRow = {
	providers?: {
		name: string;
		key_name: string;
		key_ref: string;
		source?: string;
		target: string;
		priority: number;
		weight: number;
	}[];
	image?: boolean;
	alias: string;
	target: string | null;
	seen: string[];
	mismatch: boolean;
};
export type VersionSnapshot = {
	strategy?: string;
	key_only?: boolean;
	version: number;
	rows: VersionRow[];
	history: { version: number; at: string }[];
};
export type ModelVersionOption = {
	name: string;
	context: number | null;
	vision: boolean;
	tools: boolean;
};

export const gatewayVersions = <T>(token: string, action: string, fields: Record<string, unknown> = {}) =>
	routingCall<T>(token, 'POST', '/versions', { action, ...fields });

const modelSyncCall = async <T>(token: string, method: string, path = ''): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/model-sync${path}`, {
		method,
		headers: jsonHeaders(token),
		...(method === 'POST' ? { body: JSON.stringify({}) } : {})
	});
	if (!res.ok) {
		const error = await detailOf(res);
		throw Object.assign(new Error(String(error)), { status: res.status });
	}
	return (await res.json()) as T;
};

export const getHermesModelSyncStatus = (token: string, opts?: { retry?: boolean }) =>
	modelSyncCall<HermesModelSyncState>(token, 'GET', opts?.retry ? '?retry=1' : '');

export const previewHermesModelSync = (token: string) =>
	modelSyncCall<HermesModelSyncResult>(token, 'POST', '/preview');

export const applyHermesModelSync = (token: string) =>
	modelSyncCall<HermesModelSyncResult>(token, 'POST', '/apply');

// 「AGY 优先」 on the same page: the HTML card's first try on the Google account sign-in
// (offiagy) and where team UI tasks start. offiagy's own model is set on the 「Runner」 tab.
export type HermesAgyRunnerChoice = { name: string; label: string; note: string; chain: string[] };

export type HermesAgyPrefs = {
	card: { model: string; default: string; signed_in: boolean };
	teams: {
		ui_runner?: string;
		ui_runner_default?: string;
		ui_chain?: string[];
		ui_choices?: HermesAgyRunnerChoice[];
		offiagy_model?: string;
		offiagy_models?: { id: string; name: string }[];
		offiagy_models_at?: number;
		offiagy_models_error?: string;
		error?: string;
	};
};

export type HermesAgyPrefsUpdate = {
	card_model?: string;
	ui_runner?: string;
};

const agyPrefsCall = async (
	token: string,
	method: string,
	body?: HermesAgyPrefsUpdate,
	query = ''
) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/agy-prefs${query}`, {
		method,
		headers: jsonHeaders(token),
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	if (!res.ok) {
		throw new Error(String(await detailOf(res)));
	}
	return (await res.json()) as HermesAgyPrefs;
};

export const getHermesAgyPrefs = (token: string, opts?: { refresh?: boolean }) =>
	agyPrefsCall(token, 'GET', undefined, opts?.refresh ? '?refresh=1' : '');

export const saveHermesAgyPrefs = (token: string, update: HermesAgyPrefsUpdate) =>
	agyPrefsCall(token, 'PUT', update);

// 「Runner」 on the same page: each background runner's default model and thinking effort, read from
// and written to its own configuration on the Hermes host (plugin runner_settings.py).
export type HermesRunnerModel = {
	id: string;
	name?: string;
	/** the efforts this model takes; absent = the runner's */
	efforts?: string[];
	default_effort?: string;
	/** shown without searching */
	common?: boolean;
	/** the id also exists without an effort (offiagy) */
	bare?: boolean;
};
export type HermesRunnerRow = {
	name: string;
	label: string;
	engine: string;
	scope: string;
	editable: boolean;
	reason: string;
	model: string;
	effort: string;
	/** cchclaude / anyclaude: the model is used with its 1M window */
	long_context?: boolean;
	/** reclaude: it takes officlaude's settings */
	follow?: boolean;
	/** what an empty model means; null = a model has to be named */
	default_model: string | null;
	effort_optional: boolean;
	models: HermesRunnerModel[];
	efforts: string[];
	models_at: number;
	error: string;
};
export type HermesRunnerSettings = { runners: HermesRunnerRow[] };
type HermesRunnerValue = {
	model: string;
	effort: string;
	long_context?: boolean;
	follow?: boolean;
};
export type HermesRunnerChange = HermesRunnerValue & { was: HermesRunnerValue };

const runnerSettingsCall = async (token: string, method: string, query = '', body?: unknown) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/runner-settings${query}`, {
		method,
		headers: jsonHeaders(token),
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	if (!res.ok) {
		throw Object.assign(new Error(String(await detailOf(res))), { status: res.status });
	}
	return (await res.json()) as HermesRunnerSettings;
};

export const getHermesRunnerSettings = (token: string, opts?: { refresh?: boolean }) =>
	runnerSettingsCall(token, 'GET', opts?.refresh ? '?refresh=1' : '');

export const saveHermesRunnerSettings = (
	token: string,
	changes: Record<string, HermesRunnerChange>
) => runnerSettingsCall(token, 'PUT', '', { changes });

export type WorkStepKey = 'plan' | 'plan_review' | 'dev' | 'frontend' | 'review';
export type WorkPresetKey = 'default' | 'deep' | 'fast';
export type WorkStepConfig = { runner: string; fallback: string[] };
export type WorkProfileConfig = {
	plan_review: boolean;
	dual_plan: boolean;
	plan_approval: boolean;
	ui_review: boolean;
	split_dev: boolean;
	codex_review: boolean;
	steps: Record<WorkStepKey, WorkStepConfig>;
};
export type WorkWorkflowConfig = WorkProfileConfig & {
	presets: Record<'deep' | 'fast', WorkProfileConfig>;
};
export type WorkRunnerOption = {
	name: string;
	label: string;
	engine: string;
	family: string;
	note: string;
	native?: boolean;
	// —— a gateway with the /work strategy engine also says what one step can set ——
	model?: {
		per_run: boolean;
		via?: string;
		how: string;
		source?: string;
		free_text: boolean;
		choices: { id: string; name: string; remembered?: boolean }[];
	};
	effort?: { per_run: boolean; via?: string; how: string; choices: string[] };
	/** what it runs with when a step leaves model / effort empty */
	default?: string;
	audit?: { can: boolean; mode: string; note: string };
	/** can fix in the release pipeline */
	pipeline?: boolean;
	status?: WorkRunnerStatus;
};
export type WorkRunnerStatus = {
	state: 'ok' | 'quota' | 'down' | 'unknown';
	available: boolean | null;
	reason: string;
};
export type WorkStepMeta = { key: WorkStepKey; label: string; hint: string; optional?: boolean };
export type WorkPresetMeta = {
	key: WorkPresetKey;
	preset: '' | 'deep' | 'fast';
	command: string;
	label: string;
	hint: string;
};
export type HermesWorkConfigResponse = {
	config: WorkWorkflowConfig;
	defaults: WorkWorkflowConfig;
	runners: WorkRunnerOption[];
	steps_meta: WorkStepMeta[];
	presets_meta?: WorkPresetMeta[];
	// —— the /work strategy (version 2, docs/work-strategy.md); an older gateway has none ——
	version?: number;
	strategy?: WorkStrategy;
	strategy_defaults?: WorkStrategy;
	substeps_meta?: WorkSubstepMeta[];
	options?: WorkStrategyOptions;
	seat_usage?: Record<string, string[]>;
	source?: 'builtin' | 'legacy' | 'v2';
	previous?: { saved_at: number; builtin?: boolean } | null;
	save_revision?: string; // atomic checked saves are supported only when the plugin advertises this
	history_error?: string;
	history?: {
		current: string;
		stable: string | null;
		versions: { id: string; saved_at: number; builtin: boolean }[];
	};
	preview?: Partial<Record<WorkPresetKey, WorkPreview>>;
	help?: string;
	rolled_back?: boolean;
};

// ---- /work strategy, version 2 (docs/work-strategy.md) ----

export type WorkSubstepKey = 'plan_alt' | 'plan_merge' | 'design' | 'copy_review' | 'design_final';
export type WorkOnFail = 'fallback' | 'pause';
export type WorkFixBy = 'reviewer' | 'author' | 'fixer';
export type WorkSplit = 'together' | 'separate';
export type WorkScenario = 'fullstack' | 'backend' | 'nodesign';
/** A runner and how one step runs it (a custom step, or a seat's settings). */
export type WorkRunnerSettings = {
	runner: string;
	fallback: string[];
	/** '' = the runner's own default */
	model: string;
	effort: string;
	on_fail: WorkOnFail;
};
/** A step's executor: a seat (`{seat}`) or custom (`seat` null / absent). Inherit is `null`. */
export type WorkStepRef = { seat: string } | ({ seat?: null } & WorkRunnerSettings);
export type WorkSeat = WorkRunnerSettings & { id: string; label: string };
export type WorkReviewPolicy = {
	fix_by: WorkFixBy;
	split: WorkSplit;
	fixer: WorkStepRef | null;
	fixer_frontend: WorkStepRef | null;
};
/** Reviews run until they pass: no rounds to set (the plugin only caps a loop that never converges). */
export type WorkAuditPolicy = {
	reviewer: WorkStepRef | null;
	fixer: WorkStepRef | null;
	fixer_frontend: WorkStepRef | null;
	split: WorkSplit;
};
export type WorkStrategyFlags = Omit<WorkProfileConfig, 'steps'>;
export type WorkStrategyProfile = WorkStrategyFlags & {
	steps: Record<WorkStepKey, WorkStepRef>;
	substeps: Record<WorkSubstepKey, WorkStepRef | null>;
	review: WorkReviewPolicy;
	audit: WorkAuditPolicy;
};
export type WorkStrategy = WorkStrategyProfile & {
	version: 2;
	seats: WorkSeat[];
	presets: Record<'deep' | 'fast', WorkStrategyProfile>;
};
export type WorkSubstepMeta = {
	key: WorkSubstepKey;
	label: string;
	inherits: WorkStepKey;
	inherits_label: string;
	when: keyof WorkStrategyFlags;
	hint: string;
};
export type WorkStrategyOptions = {
	on_fail: { value: WorkOnFail; label: string }[];
	fix_by: { value: WorkFixBy; label: string }[];
	split: { value: WorkSplit; label: string }[];
	scenarios: { value: WorkScenario; label: string }[];
	max_seats: number;
};
export type WorkPreviewStep = {
	task: string | null;
	title: string;
	member: string | null;
	depends_on: string[];
	/** step key: a main step, a substep, fix / fix_frontend, audit / audit_fix / audit_fix_frontend */
	step: string;
	step_label: string;
	runner: string;
	model: string;
	effort: string;
	fallback: string[];
	/** on_fail = pause: the runners one can pick by hand */
	backup: string[];
	on_fail: WorkOnFail;
	seat: string | null;
	seat_label: string;
	source: 'seat' | 'custom' | 'inherit' | 'author' | 'auto';
	custom?: boolean;
	inherits: string | null;
	inherits_label: string;
	/** locked by a runner named in the command */
	locked: boolean;
	auto?: string;
	status: WorkRunnerStatus;
};
export type WorkPreview = {
	preset: string;
	preset_label: string;
	command: string;
	scenario: WorkScenario;
	scenario_label: string;
	named: Record<string, string>;
	flow: string;
	steps: WorkPreviewStep[];
	skipped: { step: string; step_label: string; reason: string }[];
	review: {
		fix_by: WorkFixBy;
		fix_by_label?: string;
		split: WorkSplit;
		split_effective: WorkSplit;
		rounds: number;
		text: string;
	};
	audit: {
		enabled: boolean;
		rounds: number;
		split: WorkSplit;
		split_effective: WorkSplit;
		text: string;
		[key: string]: unknown;
	};
	warnings: string[];
	task_count: number;
	member_count: number;
};
export type WorkPreviewRequest = {
	config?: WorkStrategy;
	preset?: WorkPresetKey;
	scenario?: WorkScenario;
	named?: string;
};
export type WorkPreviewResult = ({ ok: true } & WorkPreview) | { ok: false; error: string };

const workConfigCall = async (
	token: string,
	method: 'GET' | 'PUT',
	config?: WorkWorkflowConfig
): Promise<HermesWorkConfigResponse> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/work-config`, {
		method,
		headers: jsonHeaders(token),
		...(config === undefined ? {} : { body: JSON.stringify(config) })
	});
	if (!res.ok) {
		throw Object.assign(new Error(String(await detailOf(res))), { status: res.status });
	}
	return res.json();
};

export const getHermesWorkConfig = (token: string) => workConfigCall(token, 'GET');

export const saveHermesWorkConfig = (token: string, config: WorkWorkflowConfig) =>
	workConfigCall(token, 'PUT', config);

// --- 额度处理策略 (what 协作台 does when an account runs out of quota) --------------------------------

export type HermesQuotaPolicy = {
	exhausted: 'pause' | 'auto';
	model_exhausted: 'pause' | 'auto';
	switch_model: boolean;
	switch_runner: boolean;
	resume: 'choice' | 'auto';
	handoff: boolean;
	recheck_minutes: number;
};
export type HermesQuotaPolicyResponse = {
	policy: HermesQuotaPolicy;
	defaults: HermesQuotaPolicy;
	revision: string;
	options: Partial<Record<keyof HermesQuotaPolicy, { value: string | number; label: string }[]>>;
	/** rules that cannot be changed, shown with the others */
	fixed: { key: string; label: string; value: string; hint?: string }[];
};

const quotaPolicyCall = async (token: string, init: RequestInit) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/quota-policy`, {
		headers: jsonHeaders(token),
		...init
	});
	if (!res.ok) throw Object.assign(new Error(await workDetail(res)), { status: res.status });
	return (await res.json()) as HermesQuotaPolicyResponse;
};
export const getHermesQuotaPolicy = (token: string) => quotaPolicyCall(token, { method: 'GET' });
/** Save some of the policy; it applies at once, to teams at work too. */
export const saveHermesQuotaPolicy = (
	token: string,
	policy: Partial<HermesQuotaPolicy>,
	revision: string
) => quotaPolicyCall(token, { method: 'PUT', body: JSON.stringify({ policy, revision }) });

/** The /work editor's error line: Hermes' Chinese message (400), or a shape error (422) in short. */
const workDetail = async (res: Response) => {
	const detail = await detailOf(res);
	if (Array.isArray(detail)) {
		const first = detail[0] ?? {};
		const where = Array.isArray(first.loc) ? first.loc.slice(1).join('.') : '';
		return `配置格式不对${where ? `（${where}）` : ''}：${first.msg ?? ''}`.trim();
	}
	return String(detail);
};

/** Save a version-2 /work strategy (the whole of it, `version: 2`); returns the same as the GET. */
export const saveHermesWorkStrategy = async (token: string, strategy: WorkStrategy, revision: string) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/work-config/checked`, {
		method: 'PUT',
		headers: jsonHeaders(token),
		body: JSON.stringify({ config: strategy, revision })
	});
	if (!res.ok) {
		throw Object.assign(new Error(await workDetail(res)), { status: res.status });
	}
	return (await res.json()) as HermesWorkConfigResponse;
};

/** Who does each step of a draft (nothing saved, no model call); a draft that would not save
 * comes back as `{ok: false, error}` with the same Chinese message a save would give. */
export const previewHermesWorkConfig = async (
	token: string,
	body: WorkPreviewRequest,
	signal?: AbortSignal
): Promise<WorkPreviewResult> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/work-config/preview`, {
		method: 'POST',
		headers: jsonHeaders(token),
		body: JSON.stringify(body),
		signal
	});
	if (!res.ok) {
		throw Object.assign(new Error(await workDetail(res)), { status: res.status });
	}
	return res.json();
};

/** Back to the /work config before the last save (once more = forward again); takes effect now. */
export const rollbackHermesWorkConfig = async (token: string) => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/work-config/rollback`, {
		method: 'POST',
		headers: jsonHeaders(token)
	});
	if (!res.ok) {
		throw Object.assign(new Error(await workDetail(res)), { status: res.status });
	}
	return (await res.json()) as HermesWorkConfigResponse;
};

export async function workHistory(
	token: string,
	action: 'preview',
	id: string,
	revision: string
): Promise<{ strategy: WorkStrategy }>;
export async function workHistory(
	token: string,
	action: 'restore' | 'mark',
	id: string,
	revision: string
): Promise<HermesWorkConfigResponse>;
export async function workHistory(
	token: string,
	action: 'preview' | 'restore' | 'mark',
	id: string,
	revision: string
) {
	const res = await fetch(`${WEBUI_API_BASE_URL}/hermes/work-config/history`, {
		method: 'POST',
		headers: jsonHeaders(token),
		body: JSON.stringify({ action, id, revision })
	});
	if (!res.ok) throw new Error(await workDetail(res));
	return res.json();
}
