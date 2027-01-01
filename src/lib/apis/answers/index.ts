import type { ModeStopReceipt } from '$lib/utils/mode-stop';
import { WEBUI_API_BASE_URL } from '$lib/constants';
import type { DecisionTrace } from '$lib/apis/decision-model';
import { pageQuery, type PageQuery } from '$lib/apis/paging';
import type {
	DiscussContext,
	DiscussFile,
	DiscussResearch,
	DiscussRetry,
	DiscussUsage,
	DispatchOrigin,
	KnownMemory,
	LocalInspect,
	ModeCard,
	ModeIllustration,
	VaultNote,
	ReportBack
} from '$lib/apis/discussions';

/** 精答工作台 (answer desk) API — see backend/open_webui/routers/answers.py. */

export type AnswerStatus =
	| 'routing'
	| 'inspecting'
	/** 深度研究: splitting the subject into questions, then waiting for the user to confirm them. */
	| 'planning'
	| 'confirming'
	| 'researching'
	| 'answering'
	| 'done'
	| 'stopped'
	| 'error'
	| 'interrupted';

/** How the dispatcher got an assistant: kept one, upgraded one, made one; `template` = a built-in
 * template as it is; `temporary` = made one for this question only (the user may not keep
 * assistants, or may not edit the one it would upgrade), `direct` = the dispatcher failed and
 * answered itself. */
export type AssistantAction = 'use' | 'template' | 'update' | 'create' | 'temporary' | 'direct';

export type AnswerAssistant = {
	id: string;
	name: string;
	emoji?: string;
	description?: string;
	action: AssistantAction;
	saved: boolean;
	base?: string;
	baseName?: string;
	/** The system prompt written into it (created / upgraded / one-off). */
	system?: string;
	/** The upgrade was undone. */
	reverted?: boolean;
	/** model:<id> / builtin:<id> */
	ref?: string;
	/** The version it answered with. */
	version?: number | null;
	note?: string;
};

export type AnswerPlan = {
	status: 'running' | 'done' | 'error' | 'stopped';
	action?: AssistantAction;
	reason?: string;
	change?: string;
	note?: string;
	webSearch?: boolean;
	error?: string | null;
	startedAt?: number | null;
	endedAt?: number | null;
	/** 辅助决策模型: which model chose, what, and whether it fell back. */
	decider?: DecisionTrace | null;
};

export type AnswerPart = {
	status: 'waiting' | 'streaming' | 'done' | 'error' | 'stopped';
	content: string;
	thinking?: boolean;
	usage?: DiscussUsage;
	error?: string | null;
	retry?: DiscussRetry | null;
	startedAt?: number | null;
	endedAt?: number | null;
};

/** One of the questions a 深度研究 splits its subject into. */
export type DeepQuestion = {
	id: string;
	/** Its heading in the report; empty until one is written for a question the user added. */
	title: string;
	text: string;
	/** thin: looked for, not fully answered. */
	status: 'waiting' | 'searching' | 'reading' | 'done' | 'thin';
	/** The numbers of the pages read for it (run.research.sources). */
	sources: number[];
	/** How many cited facts were noted. */
	findings: number;
	missing: string[];
	/** How often it was looked into again (补查). */
	digs?: number;
};

/** 补查: one question of a finished report looked into again; the report changes only once it is done. */
export type DeepDig = {
	q: string;
	status: 'running' | 'done' | 'error' | 'stopped';
	step?: 'planning' | 'searching' | 'reading' | 'writing' | null;
	queries: string[];
	/** New pages so far. */
	found: number;
	/** What the report has more; 0: nothing new was found, and it is as it was. */
	added?: number;
	/** Nothing is missing any more. */
	cleared?: boolean;
	error?: string;
	startedAt: number;
	endedAt?: number;
};

export type DeepRound = {
	n: number;
	status: 'running' | 'done';
	queries: {
		q: string;
		text: string;
		status: 'waiting' | 'running' | 'done' | 'empty' | 'error';
		error?: string | null;
	}[];
};

/** 深度研究 (backend/open_webui/utils/deep_research.py): what a run of that kind has more. */
export type DeepResearch = {
	title: string;
	questions: DeepQuestion[];
	confirmed: boolean;
	rounds: DeepRound[];
	researched: boolean;
	sections: { key: string; title: string; status: 'waiting' | 'writing' | 'done' }[];
	spent: { searches: number; seconds: number; tokens: number; providers: Record<string, number> };
	limits: {
		questions: number;
		rounds: number;
		searches: number;
		sources: number;
		seconds: number;
		/** 补查 of one question: how often, and what one may take. */
		digs?: number;
		dig_searches?: number;
		dig_sources?: number;
	};
	/** What did not go as planned, in words. */
	notes: string[];
	resumed: number;
	/** The last 补查, and every one that changed the report. */
	dig?: DeepDig | null;
	digs?: { q: string; at: number; added: number; cleared: boolean; missing: string[]; card?: boolean }[];
};

export type AnswerRun = {
	id: string;
	executionId?: string;
	userMessageId: string;
	question: string;
	files?: DiscussFile[];
	lang: 'zh' | 'en';
	status: AnswerStatus;
	planner: { model: string; name: string };
	webAllowed: boolean;
	localInspectAllowed?: boolean;
	/** The conversation it was asked from, given to the dispatcher and the assistant as background. */
	context?: DiscussContext | null;
	/** Sent from a chat (派发方式「精答」): the answer goes back to that chat when it is done. */
	origin?: DispatchOrigin | null;
	plan: AnswerPlan;
	assistant: AnswerAssistant | null;
	localInspect?: LocalInspect | null;
	research: DiscussResearch | null;
	/** Only a 深度研究 has it. */
	deep?: DeepResearch | null;
	/** related notes of the user's knowledge base (Obsidian), read with the question */
	notes?: VaultNote[];
	/** what the assistant was told about the user; absent on old records and a 深度研究 */
	memories?: KnownMemory[];
	answer: AnswerPart;
	startedAt: number;
	endedAt?: number | null;
	error?: string | null;
	/** 结论配图, drawn once the answer is done. */
	illustration?: ModeIllustration | null;
	/** 结论卡片, designed once the answer is done. */
	card?: ModeCard | null;
};

export type AnswerDetail = {
	/** ``edition``: how many 补查 the text sent there has in it. */
	report?: { run_id: string; message_id?: string; chat_id: string; edition?: number } | null;
	id: string;
	title: string;
	folder_id: string | null;
	updated_at: number;
	created_at: number;
	run: AnswerRun | null;
	running: boolean;
	/** Questions asked in the chat after the answer. */
	followups: number;
	messageId: string;
	/** 抽查出处: what was said of its three sentences, and of which writing of the answer */
	check?: { key: string; verdicts: ('yes' | 'no' | 'unsure')[]; at: number } | null;
	/** Creating it again returned the run already started for this question. */
	deduplicated?: boolean;
};

/** A row of the list (the chat's meta.answer_desk summary). */
export type AnswerSummary = {
	id: string;
	title: string;
	updated_at: number;
	created_at: number;
	folder_id: string | null;
	archived: boolean;
	running: boolean;
	status: AnswerStatus;
	question: string;
	preview: string;
	assistant: { id: string; name: string; emoji?: string; action: AssistantAction } | null;
	research?: boolean;
	/** Only a 深度研究 has it. */
	deep?: { questions: number; sources: number; searches: number } | null;
	localInspect?: boolean;
	/** 结论配图 of the answer: whether it is still being drawn. */
	picture?: Pick<ModeIllustration, 'status' | 'startedAt'> | null;
};

export type LibraryAssistant = {
	id: string;
	ref: string;
	name: string;
	description: string;
	domain?: string;
	emoji: string;
	base: string;
	baseName: string;
	editable: boolean;
	/** Kept out of the model menus (精答 still picks it). */
	hidden?: boolean;
	/** Who made it: manual / answer / team / discuss / builtin:<id>. */
	source?: string;
	version?: number;
};

export class AnswerApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

const request = async <T>(token: string, method: string, path: string, body?: unknown): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/answers${path}`, {
		method,
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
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
		throw new AnswerApiError(res.status, detail || `${res.status} ${res.statusText}`);
	}
	return res.json();
};

const id = (value: string) => encodeURIComponent(value);

/** One page of the runs, newest first; `next` reads the page after (`before`), null at the end. */
export type AnswerPage = {
	items: AnswerSummary[];
	next: string | null;
	/** How many there are (with the first page). */
	total: number | null;
	/** How many are being answered now. */
	live: number;
};

export const listAnswers = (token: string, opts: PageQuery = {}) => request<AnswerPage>(token, 'GET', pageQuery(opts));

export const listAnswerAssistants = (token: string) => request<{ assistants: LibraryAssistant[]; may_create: boolean }>(token, 'GET', '/assistants');

export const createAnswer = (
	token: string,
	form: {
		question: string;
		files?: string[];
		planner?: string | null;
		research?: boolean;
		/** 深度研究: the question is a subject; its questions wait for confirmAnswer. */
		deep?: boolean;
		local_inspect?: boolean;
		/** false: leave the user's 画像 and saved memories out this time (they are off altogether in 设置 → 记忆) */
		memory?: boolean;
		context?: { text: string; title: string; chat_id: string | null } | null;
		client_key?: string;
		/** 「用于精答」: this assistant answers (model:<id> / builtin:<id>). */
		assistant?: string | null;
	}
) => request<AnswerDetail>(token, 'POST', '/', form);

export const getAnswer = (token: string, chatId: string) => request<AnswerDetail>(token, 'GET', `/${id(chatId)}`);

/** 深度研究 keeps more of each page than the run page is sent; by source number. */
export const getAnswerExcerpts = (token: string, chatId: string) =>
	request<{ excerpts: Record<string, string> }>(token, 'GET', `/${id(chatId)}/excerpts`);

export const keepAnswerCheck = (token: string, chatId: string, key: string, verdicts: ('yes' | 'no' | 'unsure')[]) =>
	request<NonNullable<AnswerDetail['check']>>(token, 'POST', `/${id(chatId)}/check`, { key, verdicts });

export const stopAnswer = (token: string, chatId: string, executionId: string) =>
	request<AnswerDetail & ModeStopReceipt>(token, 'POST', `/${id(chatId)}/stop`, { execution_id: executionId });

export const retryAnswer = (token: string, chatId: string) => request<AnswerDetail>(token, 'POST', `/${id(chatId)}/retry`);

/** 「开始查」: the questions of a 深度研究 as the user left them. */
export const confirmAnswer = (token: string, chatId: string, questions: string[]) =>
	request<AnswerDetail>(token, 'POST', `/${id(chatId)}/confirm`, { questions });

/** 「补查这一题」: one question a finished 深度研究 could not fully answer. */
export const digAnswer = (token: string, chatId: string, question: string) =>
	request<AnswerDetail>(token, 'POST', `/${id(chatId)}/dig`, { question });

export const revertAnswerUpgrade = (token: string, chatId: string) => request<AnswerDetail>(token, 'POST', `/${id(chatId)}/revert`);

/** 「把结果放进这个对话」: the answer of a run sent from a chat, into that chat now. */
export const reportBackAnswer = (token: string, chatId: string) => request<ReportBack>(token, 'POST', `/${id(chatId)}/report-back`);

/** 「生成 HTML 卡片」: the finished answer's card, designed by AGY in the background. */
export const makeAnswerCard = (token: string, chatId: string) =>
	request<{ card: ModeCard }>(token, 'POST', `/${id(chatId)}/card`);

/** 「生成配图」 / 「重画」 (with what to do differently): the finished answer's picture, drawn in the background. */
export const makeAnswerPicture = (token: string, chatId: string, wish?: string) =>
	request<{ run: AnswerRun }>(token, 'POST', `/${id(chatId)}/picture`, wish ? { wish } : undefined);

export const deleteAnswer = (token: string, chatId: string) => request<{ ok: boolean }>(token, 'DELETE', `/${id(chatId)}`);
