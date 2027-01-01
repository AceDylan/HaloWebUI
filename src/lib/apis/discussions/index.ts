import type { ModeStopReceipt } from '$lib/utils/mode-stop';
import { WEBUI_API_BASE_URL } from '$lib/constants';
import type { VaultVerification } from '$lib/utils/vault-verification';
import type { DecisionTrace } from '$lib/apis/decision-model';
import type { AssistantChoice } from '$lib/apis/assistant-library';
import { pageQuery, type PageQuery } from '$lib/apis/paging';

/** 讨论台 (multi-model discussion room) API — see backend/open_webui/routers/discussions.py. */

export type DiscussMode = 'roundtable' | 'compare' | 'debate' | 'review' | 'brainstorm' | 'critique';

export type DiscussSeat = {
	id: string;
	/** The selection id the seat's model is called by. */
	model: string;
	name: string;
	/** The model name, or "name·role" / "name #2" when two seats share a model. */
	label: string;
	role: string;
	/** Where the seat's assistant comes from: matched to each question, picked by the user, none
	 * (the role only), or the seat's model is itself an assistant. */
	assist?: SeatAssist;
	/** The picked assistant (`model:<id>` / `builtin:<id>`). */
	assistant?: string;
	/** What the seat covers in this discussion. */
	duty?: string;
	/** In an ask: the assistant the seat used for that question (a snapshot). */
	assistant_choice?: AssistantChoice | null;
};

export type SeatAssist = 'auto' | 'pick' | 'generic' | 'self';

/** `persona`: the moderator was picked as an assistant; it writes through its base model, neutral. */
export type DiscussModerator = { model: string; name: string; persona?: string };

export type DiscussSetup = {
	mode: DiscussMode;
	rounds: number;
	seats: DiscussSeat[];
	moderator: DiscussModerator;
	/** Look things up on the web before round 1 (one shared set of notes). */
	research?: boolean;
	/** Admin-only: read-only local host evidence inspection via Hermes before round 1. */
	localInspect?: boolean;
	/** 自动匹配助手 */
	autoMatch?: boolean;
	/** 主持人安排: the moderator set the table (format, rounds, seats) for the first question. */
	smart?: boolean;
};

/** 主持人安排: the moderator choosing the format, the rounds and the seats before a question starts. */
export type DiscussPlanning = {
	status: 'waiting' | 'running' | 'done' | 'error' | 'stopped';
	/** Why this format, this many rounds and these seats (one sentence). */
	reason?: string;
	/** The plan could not be used: what happened and that the default table sits instead. */
	error?: string | null;
	startedAt?: number | null;
	endedAt?: number | null;
	/** 辅助决策模型: which model set the table, or why the moderator's plan stands. */
	decider?: DecisionTrace | null;
};

/** Matching the seats' assistants when a question starts. */
export type DiscussMatching = {
	status: 'waiting' | 'running' | 'done' | 'error' | 'stopped';
	error?: string | null;
	startedAt?: number | null;
	endedAt?: number | null;
	decider?: DecisionTrace | null;
};

/** A file attached to a question (images go to the models that read images, documents to all). */
export type DiscussFile = { id: string; name: string; type: 'image' | 'file'; content_type?: string; size?: number };

export type DiscussContext = { text: string; title: string; chatId: string | null };

/** The chat a 精答 run / a discussion was sent from (派发方式「精答」/「讨论」) and its card reply. */
export type DispatchOrigin = { chatId: string; messageId: string };

/** The result put into the chat it was sent from (`posted` false: it was there already). */
export type ReportBack = { message_id?: string; chat_id: string; posted: boolean; duplicate: boolean };

export type ResearchSource = { n: number; title: string; url: string; excerpt: string };

/** One round's 补查: the searches the seats asked for, run before the next round. */
export type ResearchLookup = {
	round: number;
	queries: string[];
	status: 'running' | 'done' | 'empty' | 'error' | 'stopped';
	/** sources it added to the notes */
	added: number;
	error?: string | null;
};

/** 结论配图: the picture drawn for a finished conclusion / answer (utils/mode_illustrate.py). */
export type ModeIllustration = {
	status: 'generating' | 'ready' | 'failed';
	step?: 'condense' | 'draw' | '';
	template?: string;
	url?: string;
	model?: string;
	error?: string;
	startedAt?: number;
	endedAt?: number;
	seconds?: number;
	/** 「重画」: the picture there was, shown until the new one is ready; what was wanted different. */
	before?: { url: string; template?: string; model?: string; endedAt?: number };
	wish?: string;
};

/** 结论卡片: the HTML card designed for a finished conclusion / answer (utils/mode_card.py). */
export type ModeCard = {
	status: 'designing' | 'ready' | 'failed' | 'skipped';
	html?: string;
	reason?: string;
	startedAt?: number;
	endedAt?: number;
};

export type VaultNote = { n: number; path: string; title: string; excerpt?: string; verificationStatus?: VaultVerification };

export type LocalInspectSource = { kind: 'file' | 'search' | 'command'; path: string };

export type LocalInspect = {
	status: 'waiting' | 'running' | 'done' | 'empty' | 'error' | 'stopped' | 'skipped';
	summary?: string;
	sources?: LocalInspectSource[];
	model?: string;
	error?: string | null;
	startedAt?: number | null;
	endedAt?: number | null;
};

export type DiscussResearch = {
	/** skipped: the query writer found nothing a search could help with */
	status: 'waiting' | 'running' | 'done' | 'empty' | 'error' | 'stopped' | 'skipped';
	queries: string[];
	sources: ResearchSource[];
	/** Running count of deduplicated non-empty URLs found so far. */
	found?: number;
	/** Partial-completion note when some searches timed out / failed or follow-up was skipped. */
	note?: string | null;
	lookups?: ResearchLookup[];
	error?: string | null;
	startedAt?: number | null;
	endedAt?: number | null;
};

export type TurnStatus = 'waiting' | 'streaming' | 'done' | 'error' | 'stopped';

/** A call the upstream refused for a passing reason, about to be made again. */
export type DiscussRetry = { n: number; of: number; reason: string; until: number; error?: string };

export type DiscussUsage = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };

export type DiscussTurn = {
	/** r{round}-{seat id} */
	id: string;
	round: number;
	seat: string;
	status: TurnStatus;
	content: string;
	thinking?: boolean;
	error?: string | null;
	usage?: DiscussUsage;
	startedAt?: number | null;
	endedAt?: number | null;
	/** The model rejected the attached images; it spoke from the text only. */
	imagesDropped?: boolean;
	retry?: DiscussRetry | null;
	/** the one more search (补查) this seat asked for before the next round */
	lookup?: { query: string; status?: ResearchLookup['status'] | 'skipped'; added?: number } | null;
	/** 圆桌讨论 after round 1: where the seat stands (its 立场 line) */
	stance?: DiscussStance | null;
	/** 独立评审 round 2: the score this reviewer gave each other answer, by seat */
	scores?: Record<string, number>;
};

export type DiscussStance = { kind: 'agree' | 'partial' | 'disagree'; text: string };

/** 参与者复核: every seat that spoke checks the finished conclusion once. */
export type DiscussSignoff = {
	status: 'running' | 'done' | 'stopped';
	items: {
		seat: string;
		name: string;
		status: 'waiting' | 'ok' | 'objection' | 'unclear' | 'error' | 'stopped';
		text: string;
		error?: string;
	}[];
	startedAt?: number | null;
	endedAt?: number | null;
};

export type DiscussConclusion = {
	status: TurnStatus;
	content: string;
	model: string;
	name: string;
	thinking?: boolean;
	error?: string | null;
	usage?: DiscussUsage;
	startedAt?: number | null;
	endedAt?: number | null;
	/** 蒙眼挑: whose first answer the moderator found best (a seat, or 'tie'); absent when it did not say */
	best?: string;
	/** 正反辩论: which side the moderator found argued better; absent when it did not say */
	winner?: 'pro' | 'con' | 'tie';
	/** The moderator rejected the attached images; it concluded from the text only. */
	imagesDropped?: boolean;
	retry?: DiscussRetry | null;
	/** The moderator could not write it; a seat (model / name above) wrote it instead. */
	standIn?: { for: string; reason: string; error?: string } | null;
};

export type AskStatus = 'running' | 'concluding' | 'done' | 'stopped' | 'error' | 'interrupted';

/** What the user said while it ran. `turnId` and `card`: a card raised at one turn (举牌). */
export type DiscussCard = 'doubt' | 'source';
export type DiscussInterjection = { text: string; afterRound: number; at: number; turnId?: string; card?: DiscussCard };

/** One question asked in a discussion and everything said about it. */
/** The user's Hermes 画像 (`source: 'profile'`) and saved memories (设置 → 记忆), given to the models of a run. */
export type KnownMemory = { id: string; text: string; pinned?: boolean; source?: 'profile' };

export type DiscussAsk = {
	id: string;
	/** Each worker has its own identity even if it resumes this same ask. Absent on old records. */
	executionId?: string;
	/** 蒙眼挑: who wrote what stays covered until the user picked (`Discussion.picks`) */
	blind?: boolean;
	/** seats (or the moderator) whose model was gone when this question ran again: who took over */
	swaps?: string[];
	userMessageId: string;
	question: string;
	lang: 'zh' | 'en';
	mode: DiscussMode;
	rounds: number;
	seats: DiscussSeat[];
	moderator: DiscussModerator;
	planning?: DiscussPlanning | null;
	matching?: DiscussMatching | null;
	status: AskStatus;
	round: number;
	turns: DiscussTurn[];
	interjections: DiscussInterjection[];
	conclusion: DiscussConclusion;
	previousConclusions: { content: string; endedAt?: number | null }[];
	/** Admin-only read-only local evidence collected via Hermes before round 1. */
	localInspect?: LocalInspect | null;
	research?: DiscussResearch | null;
	/** related notes of the user's knowledge base (Obsidian), read with the question */
	notes?: VaultNote[];
	files?: DiscussFile[];
	/** The conversation the discussion was started from, given to every seat as background. */
	context?: DiscussContext | null;
	/** Sent from a chat (派发方式「讨论」): the conclusion goes back to that chat. */
	origin?: DispatchOrigin | null;
	/** 挑毛病: the chat's reply this question checks. */
	critique?: { text: string; model: string; messageId: string } | null;
	startedAt: number;
	endedAt?: number | null;
	usage: DiscussUsage;
	error?: string | null;
	illustration?: ModeIllustration | null;
	card?: ModeCard | null;
	/** 圆桌讨论 changed its rounds: the first round already agreed (`reason`: why, in the moderator's
	 * words), everyone agreed early, or the last round still had an objection */
	adapt?: { kind: 'agreed' | 'early' | 'extra'; round: number; planned: number; reason?: string } | null;
	/** 圆桌讨论: the moderator's look at round 1 — agreed, or the open points round 2 is about */
	glance?: { status: 'running' | 'done' | 'error'; agree?: boolean; why?: string; points?: string[] } | null;
	signoff?: DiscussSignoff | null;
	/** what everyone at the table was told about the user; absent on old records */
	memories?: KnownMemory[];
	/** 开聊前先问一句: at most two questions with options; `usual` holds until the user answers */
	clarify?: {
		status: 'waiting' | 'running' | 'done' | 'skipped';
		questions?: { id: string; text: string; options: string[]; usual: number; answer?: number | null }[];
	} | null;
};

export type Discussion = {
	report?: { run_id: string; message_id?: string; chat_id: string } | null;
	id: string;
	title: string;
	folder_id: string | null;
	updated_at: number;
	created_at: number;
	setup: DiscussSetup;
	asks: DiscussAsk[];
	running: boolean;
	/** 「后来怎么样」, by question */
	outcomes?: Record<string, DiscussOutcomeNote>;
	/** 蒙眼挑, by question */
	picks?: Record<string, DiscussPickNote>;
	/** 先选边 of a 正反辩论, by question */
	sides?: Record<string, DiscussSideNote>;
	/** Creating it again returned the discussion already started for this question. */
	deduplicated?: boolean;
};

/** A row of the list (the chat's meta.discussion_room summary). */
export type DiscussionSummary = {
	id: string;
	title: string;
	updated_at: number;
	created_at: number;
	folder_id: string | null;
	archived: boolean;
	running: boolean;
	mode: DiscussMode;
	rounds: number;
	seats: { model: string; name: string; label: string; role: string; assistant?: string }[];
	moderator: DiscussModerator;
	research?: boolean;
	localInspect?: boolean;
	status: AskStatus;
	asks: number;
	question: string;
	preview: string;
	round?: number;
	/** 蒙眼挑: nobody picked yet, so the list names no one */
	covered?: boolean;
	/** 结论配图 of the last conclusion: whether it is still being drawn. */
	picture?: Pick<ModeIllustration, 'status' | 'startedAt'> | null;
};

/** 蒙眼挑: the seat picked before the names were shown; tie: none was clearly better; peek: the names
 * were asked for first. */
export type DiscussPickNote = { pick: string; at: number };

/** 先选边: where one stood before the conclusion and after it, and who changed one's mind (a seat,
 * or 'none' of them). */
export type DiscussSideNote = { before?: 'pro' | 'con' | 'unsure'; after?: 'pro' | 'con' | 'unsure'; by?: string; at: number };

/** How a conclusion turned out: 照做了，挺好 / 照做了，不理想 / 没照它做 / 还没定 / 别问这条. */
export type DiscussOutcome = 'good' | 'bad' | 'no' | 'later' | 'skip';
export type DiscussOutcomeNote = { value: DiscussOutcome; at: number };

export class DiscussApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

const request = async <T>(token: string, method: string, path: string, body?: unknown): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/discussions${path}`, {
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
		throw new DiscussApiError(res.status, detail || `${res.status} ${res.statusText}`);
	}
	return res.json();
};

const id = (value: string) => encodeURIComponent(value);

/** One page of the discussions, newest first (the same paging as the 精答 list). */
export type DiscussionPage = {
	items: DiscussionSummary[];
	next: string | null;
	total: number | null;
	live: number;
};

export const listDiscussions = (token: string, opts: PageQuery = {}) =>
	request<DiscussionPage>(token, 'GET', pageQuery(opts));

export const createDiscussion = (
	token: string,
	form: {
		question: string;
		mode: DiscussMode;
		seats: { model: string; role?: string; assist?: SeatAssist; assistant?: string; duty?: string }[];
		rounds: number;
		moderator: string;
		research?: boolean;
		local_inspect?: boolean;
		/** false: leave the user's 画像 and saved memories out this time (they are off altogether in 设置 → 记忆) */
		memory?: boolean;
		files?: string[];
		context?: { text: string; title?: string; chat_id?: string | null } | null;
		/** One per question: a retry with the same key gets the same discussion back. */
		client_key?: string;
		/** 自动匹配助手: seats without their own choice get an assistant matched to each question. */
		auto_match?: boolean;
		/** 主持人安排: no seats; the moderator chooses the format, rounds and seats. */
		smart?: boolean;
		/** 蒙眼挑 (各自回答 / 独立评审): the names stay covered until one answer is picked. */
		blind?: boolean;
	}
) => request<Discussion>(token, 'POST', '/', form);

export const getDiscussion = (token: string, chatId: string) =>
	request<Discussion>(token, 'GET', `/${id(chatId)}`);

export const askDiscussion = (token: string, chatId: string, question: string, rounds?: number, parentAskId?: string) =>
	request<Discussion>(token, 'POST', `/${id(chatId)}/ask`, { question, rounds: rounds ?? null, parent_ask_id: parentAskId });

/** 「后来怎么样」: one choice settled some weeks ago that has no outcome yet. */
export type DiscussLookBack = { id: string; ask_id: string; title: string; question: string; preview: string; updated_at: number };
export const getDiscussionLookBack = (token: string) =>
	request<{ item: DiscussLookBack | null }>(token, 'GET', '/look-back');
export const pickDiscussionAnswer = (token: string, chatId: string, askId: string, pick: string) =>
	request<DiscussPickNote>(token, 'POST', `/${id(chatId)}/pick`, { ask_id: askId, pick });
export const keepDiscussionSide = (
	token: string,
	chatId: string,
	askId: string,
	when: 'before' | 'after',
	side: 'pro' | 'con' | 'unsure',
	by?: string
) => request<DiscussSideNote>(token, 'POST', `/${id(chatId)}/side`, { ask_id: askId, when, side, ...(by ? { by } : {}) });
export const noteDiscussionOutcome = (token: string, chatId: string, askId: string, value: DiscussOutcome) =>
	request<DiscussOutcomeNote>(token, 'POST', `/${id(chatId)}/outcome`, { ask_id: askId, value });

export const interjectDiscussion = (
	token: string,
	chatId: string,
	text: string,
	askId: string,
	executionId: string,
	raised?: { turnId: string; card: DiscussCard }
) =>
	request<{ ok: boolean; interjections?: DiscussInterjection[] }>(token, 'POST', `/${id(chatId)}/interject`, {
		text,
		ask_id: askId,
		execution_id: executionId,
		...(raised ? { turn_id: raised.turnId, card: raised.card } : {})
	});

/** One tap on an option of 「开聊前先问一句」. */
export const answerDiscussion = (
	token: string,
	chatId: string,
	askId: string,
	executionId: string,
	question: string,
	option: number
) =>
	request<{ ok: boolean }>(token, 'POST', `/${id(chatId)}/clarify`, {
		ask_id: askId,
		execution_id: executionId,
		question,
		option
	});

export const stopDiscussion = (token: string, chatId: string, askId: string, executionId: string) =>
	request<Discussion & ModeStopReceipt>(token, 'POST', `/${id(chatId)}/stop`, { ask_id: askId, execution_id: executionId });

export const concludeDiscussion = (token: string, chatId: string, askId: string, executionId: string) =>
	request<Discussion>(token, 'POST', `/${id(chatId)}/conclude`, { ask_id: askId, execution_id: executionId });

/** Pick the last question up where it failed, stopped or was cut off. */
export const resumeDiscussion = (token: string, chatId: string, askId: string, executionId: string) =>
	request<Discussion>(token, 'POST', `/${id(chatId)}/resume`, { ask_id: askId, execution_id: executionId });

export const continueDiscussion = (token: string, chatId: string, askId: string, executionId: string) =>
	request<Discussion>(token, 'POST', `/${id(chatId)}/continue`, { ask_id: askId, execution_id: executionId });

/** Run a seat's failed or stopped turn again (then a fresh conclusion). */
export const retryDiscussionTurn = (token: string, chatId: string, turn: string) =>
	request<Discussion>(token, 'POST', `/${id(chatId)}/retry`, { turn });

/** Undo the upgrade the last question made to a seat's assistant. */
export const undoSeatAssistant = (token: string, chatId: string, seat: string) =>
	request<Discussion>(token, 'POST', `/${id(chatId)}/undo-assistant`, { seat });

/** 「挑毛病」: two models of other families look for errors and omissions in a chat's reply; the merged
 * findings come back into that chat. `deduplicated`: one is already running on that reply. */
export const critiqueReply = (token: string, chatId: string, messageId: string, sessionId?: string | null) =>
	request<{ chat_id: string; deduplicated?: boolean }>(token, 'POST', '/critique', {
		chat_id: chatId,
		message_id: messageId,
		...(sessionId ? { session_id: sessionId } : {})
	});

/** 「把结论放进这个对话」: the conclusion of a discussion sent from a chat, into that chat now. */
/** A conclusion into the chat the discussion was sent from: the dispatched question's, or `askId`'s. */
export const reportBackDiscussion = (token: string, chatId: string, askId?: string) =>
	request<ReportBack>(token, 'POST', `/${id(chatId)}/report-back`, askId ? { ask_id: askId } : undefined);

/** 「生成 HTML 卡片」: a conclusion's card (the last question's unless `askId`), designed by AGY. */
export const makeDiscussionCard = (token: string, chatId: string, askId?: string) =>
	request<{ card: ModeCard }>(token, 'POST', `/${id(chatId)}/card`, askId ? { ask_id: askId } : {});

/** 「生成配图」 / 「重画」: a conclusion's picture (the last question's unless `askId`), drawn in the background. */
export const makeDiscussionPicture = (token: string, chatId: string, askId?: string, wish?: string) =>
	request<{ ask: DiscussAsk }>(token, 'POST', `/${id(chatId)}/picture`, { ...(askId ? { ask_id: askId } : {}), ...(wish ? { wish } : {}) });

export const deleteDiscussion = (token: string, chatId: string) =>
	request<{ ok: boolean }>(token, 'DELETE', `/${id(chatId)}`);
