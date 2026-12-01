/**
 * Asking before leaving an editor with unsaved changes (model, tool, function, prompt and
 * knowledge editors). In-app navigation asks with a confirm; closing or reloading the tab
 * (SvelteKit's 'leave') cancels, which makes the browser show its own "leave site?" prompt.
 * The editors pass `dirty && !loading`: while a save is running the page navigates away itself.
 */
import { beforeNavigate } from '$app/navigation';

export const UNSAVED_MESSAGE = '有改动还没保存，确定离开吗？';

type Navigation = { type: string; cancel: () => void };

/** What to do with a navigation: let it go, or cancel it (after asking, for in-app ones). */
export const handleLeave = (
	navigation: Navigation,
	dirty: boolean,
	ask: (message: string) => boolean = (message) => window.confirm(message)
): 'go' | 'cancel' => {
	if (!dirty) return 'go';
	if (navigation.type === 'leave' || !ask(UNSAVED_MESSAGE)) {
		navigation.cancel();
		return 'cancel';
	}
	return 'go';
};

/** Call while the editor component initialises. */
export const guardUnsavedChanges = (isDirty: () => boolean) =>
	beforeNavigate((navigation) => {
		handleLeave(navigation, isDirty());
	});
