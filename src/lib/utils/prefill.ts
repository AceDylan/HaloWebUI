/** Words one part of the app wrote for another's box (a rework list for the lead of a team, notes
 * for the next cut of a film, a question back to the chat): put where they are sent from, and
 * never sent by themselves. What was typed there already stays, in front of them. */
import { get, writable } from 'svelte/store';

/** The message box of the chat that is open; Chat.svelte listens. */
export const fillChat = (text: string) => {
	if (!text.trim()) return;
	window.dispatchEvent(new CustomEvent('chat:set-input', { detail: { prompt: text, before: false, append: true } }));
};

export const joined = (typed: string, text: string) => (typed.trim() ? `${typed.trimEnd()}\n\n${text}` : text);

export interface Note {
	/** a team's id, a film's chat */
	id: string;
	text: string;
}
/** for 对负责人说 of a team (teams/LeadDesk.svelte) */
export const leadNote = writable<Note | null>(null);
/** for 再改一版 of a film (workspace/VideoTaskReply.svelte) */
export const filmNote = writable<Note | null>(null);

/** The note when it is for `id`; then it is gone, so that nobody else takes it. */
export function takeNote(store: typeof leadNote, id: string): string {
	const note = get(store);
	if (!note || note.id !== id) return '';
	store.set(null);
	return note.text;
}
