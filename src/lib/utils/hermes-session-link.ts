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
