// Whether anything is kept under 收藏 (stores.bookmarksState): the avatar menus and ⌘K list 收藏 only
// when something is. Asked once when one of them opens while it is unknown (the list is small);
// one question at a time, whoever asks.
import { getBookmarks } from '$lib/apis/bookmarks';
import { bookmarksState } from '$lib/stores';

let question: Promise<void> | null = null;

export const askBookmarks = (): Promise<void> => {
	if (question) return question;
	question = getBookmarks(localStorage.token)
		.then((list) => {
			const next = Array.isArray(list) && list.length > 0 ? 'some' : 'none';
			// kept or dropped meanwhile: that is newer than this answer
			bookmarksState.update((state) => (state === 'unknown' ? next : state));
		})
		.catch(() => {
			// stays unknown: asked again next time
		})
		.finally(() => {
			question = null;
		});
	return question;
};
