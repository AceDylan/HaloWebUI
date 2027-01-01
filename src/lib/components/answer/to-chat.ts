/** Words put into the input of the chat an answer stands for, for the user to send. */
import { goto } from '$app/navigation';
import { toast } from 'svelte-sonner';
import { editChatDraft } from '$lib/utils/chat-draft';

export function putInChat(chatId: string, owner: string, words: string): boolean {
	const done = editChatDraft(chatId, owner, (prompt) => (prompt.trim() ? `${prompt.trimEnd()}\n\n${words}` : words));
	if (done === 'ok') {
		void goto(`/c/${encodeURIComponent(chatId)}`);
		return true;
	}
	if (done === 'old') toast.warning('那个对话里有旧草稿，请先打开一次对话把它留住，再带过去');
	else toast.error('没能写进对话的输入框，请稍后再试');
	return false;
}
