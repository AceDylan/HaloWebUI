/** Put words into a chat's unsent draft from another page. They wait there: nothing is sent, and
 * what was already typed stays. `old`: the chat has a draft of an older version, which carries no
 * user; the chat itself moves it over when it is opened. */
export function editChatDraft(chatId: string, owner: string, edit: (prompt: string) => string): 'ok' | 'old' | 'failed' {
	try {
		const old = `chat-input-${chatId}`;
		const key = `${old}::${owner}`;
		const raw = localStorage.getItem(key);
		if (!raw && localStorage.getItem(old)) return 'old';
		const draft = JSON.parse(raw ?? '{}');
		if (!draft || typeof draft !== 'object' || Array.isArray(draft) || (draft.prompt != null && typeof draft.prompt !== 'string')) return 'failed';
		draft.prompt = edit(draft.prompt ?? '');
		localStorage.setItem(key, JSON.stringify(draft));
		return 'ok';
	} catch {
		return 'failed';
	}
}
