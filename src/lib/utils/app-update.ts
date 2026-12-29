/**
 * After a deploy this page reloads itself (auto-reload.ts decides when). Fed by routes/+layout.svelte
 * (the socket came back, the page came back) and by a part of the app that is no longer there
 * (client-error-watch.ts, lazy-load.ts).
 *
 * Kept across the reload: the text in the composer of an existing chat (stored as it is typed) and
 * the place in a chat (reload-place.ts). Everything else somebody typed holds the reload back, a new
 * chat's first message included, and so do an open dialog, attached files, an upload, a recording, a
 * call, speech, and a reply being written. A Hermes run does not: it goes
 * on in the background and the page picks it up again.
 */
import { get } from 'svelte/store';
import {
	activeChatIds,
	chatId,
	hermesActiveRuns,
	showCallOverlay,
	temporaryChatEnabled
} from '$lib/stores';
import { createAutoReload, createPageActivity, type AutoReload } from './auto-reload';
import { fetchServingBuild, runningBuild } from './build-update';
import { pageNotices } from './page-notices';
import { reloadHeld } from './reload-hold';
import { saveReadingPlace } from './reload-place';
import { speechState } from './speech-player';

/** An open dialog, or the voice recorder's bar. */
const DIALOGS = '[aria-modal="true"], dialog[open], [data-halo-voice-bar]';

const dialogOpen = () =>
	[...document.querySelectorAll(DIALOGS)].some((el) => el.getClientRects().length > 0);

const mediaPlaying = () =>
	[...document.querySelectorAll<HTMLMediaElement>('video, audio')].some(
		(el) => !el.paused && !el.ended && !el.muted
	);

/** Replies being written now, leaving out Hermes runs. */
export const replyRunning = (): boolean => {
	const hermes = new Set((get(hermesActiveRuns) ?? []).map((run) => run?.chat_id));
	return [...(get(activeChatIds) ?? [])].some((id) => !hermes.has(id));
};

const session = (): Storage | null => {
	try {
		return window.sessionStorage;
	} catch {
		return null;
	}
};

let shared: AutoReload | null = null;

/** The page's one updater (created on first use, in the browser); null without a build to compare. */
export const appUpdate = (): AutoReload | null => {
	if (shared) return shared;
	const running = runningBuild();
	if (typeof window === 'undefined' || !running) return null;
	const activity = createPageActivity();
	const store = session();
	shared = createAutoReload({
		running,
		serving: () => fetchServingBuild(),
		moment: activity.moment,
		busy: () =>
			reloadHeld() ||
			dialogOpen() ||
			mediaPlaying() ||
			get(showCallOverlay) ||
			get(speechState).status !== 'idle' ||
			replyRunning() ||
			// a temporary chat lives in this page only
			(get(temporaryChatEnabled) && !!get(chatId)) ||
			activity.hasUnsavedText(
				(el) => !!el.closest('#chat-input') && !!get(chatId) && !get(temporaryChatEnabled)
			),
		reload: () => {
			if (store) saveReadingPlace(store);
			window.location.reload();
		},
		onWaiting: (spent) => pageNotices().show(spent ? 'update' : 'updating'),
		onGone: () => pageNotices().hide(),
		storage: store,
		storageKey: 'halo.reload.builds'
	});
	return shared;
};

/** A part of the app did not load: reload into the new build, or offer 「刷新」 when there is none. */
export const partLost = async (): Promise<void> => {
	if (!(await appUpdate()?.lost())) pageNotices().show('update');
};
