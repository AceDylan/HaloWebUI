// Telegram / QQ runner reports end with a link to their conversation, /c/<hermes session id>
// (Hermes reclaude-notify.py web_chat_url); the task inbox opens cross-channel runs the same way.
// Hermes names those sessions "20261206_203339_a2435e94"; HaloWebUI's own chats are UUIDs.
import { getChatById } from '$lib/apis/chats';
import { importHermesSession } from '$lib/apis/hermes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- getChatById's untyped chat
type LoadedChat = any;

const HERMES_SESSION_ID_RE = /^\d{8}_\d{6}_[0-9a-f]{6,}$/;

export const isHermesSessionId = (id: string | null | undefined): boolean =>
	HERMES_SESSION_ID_RE.test(id ?? '');

/**
 * The chat to show for /c/<id>, given what getChatById returned (`loaded`, null when missing).
 * A Hermes session not imported yet is imported first (then read back); an imported one is
 * refreshed in the background — the server leaves a chat continued here as it is, and tells
 * open tabs to reload when something new arrived (chat:reload). Anything else: `loaded`.
 */
export const resolveHermesSessionChat = async (
	token: string,
	chatId: string,
	loaded: LoadedChat | null
): Promise<{ chat: LoadedChat | null; imported: boolean }> => {
	if (!isHermesSessionId(chatId)) return { chat: loaded, imported: false };
	if (loaded) {
		if (loaded?.meta?.hermes_session) {
			void importHermesSession(token, chatId).catch(() => {});
		}
		return { chat: loaded, imported: false };
	}
	const result = await importHermesSession(token, chatId).catch(() => null);
	if (result?.chat_id !== chatId) return { chat: null, imported: false };
	const chat = await getChatById(token, chatId).catch(() => null);
	return { chat, imported: Boolean(chat) };
};

// Coming back to a tab left open on an imported conversation (after going on in Telegram /
// QQ): look for what was said there since, at most this often per conversation.
export const RETURN_REFRESH_INTERVAL_MS = 15_000;
const lastReturnRefresh = new Map<string, number>();

/**
 * The page became visible again on *chatId*: refresh it from Hermes in the background when it
 * is an imported conversation (the server adds the new turns, and tells open tabs to reload).
 * True when a refresh was asked for.
 */
export const refreshHermesSessionOnReturn = (
	token: string,
	chatId: string | null | undefined,
	loaded: LoadedChat | null,
	now: number = Date.now()
): boolean => {
	if (!chatId || !isHermesSessionId(chatId) || !loaded?.meta?.hermes_session) return false;
	if (now - (lastReturnRefresh.get(chatId) ?? -Infinity) < RETURN_REFRESH_INTERVAL_MS) return false;
	lastReturnRefresh.set(chatId, now);
	void importHermesSession(token, chatId).catch(() => {});
	return true;
};

/** What to tell the person after opening an imported conversation (null: nothing to say). */
export const importResultNotice = (
	result: { continued_here?: boolean; appended_turns?: number },
	label: string
): string | null => {
	if (!result.continued_here) return null;
	if (result.appended_turns) return `这条对话在网页里续聊过，已把 ${label} 上之后的 ${result.appended_turns} 轮补到后面`;
	return `这条对话在网页里续聊过，保留网页版本；${label} 上没有能接到后面的新消息`;
};
