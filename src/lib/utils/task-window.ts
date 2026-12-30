/**
 * 置顶小窗: the tasks at work in a small window that stays above every other one on the desktop
 * (Document Picture-in-Picture: desktop Chrome / Edge). The browser opens it only from a click and
 * only for a page of its own tab, and closes it when that page reloads or goes away — so while it
 * is open the page's own reload after a deploy waits. Framed by the Bookmark Hub, the Hub opens it
 * for us with routes/task-window in it (see hub-embed.ts), and it is the Hub's reload that waits.
 */
import { get, writable } from 'svelte/store';

import { goto } from '$app/navigation';
import { config, user } from '$lib/stores';
import { acceptHubTaskWindow, askHubTaskWindow } from './hub-embed';
import { createReloadHold } from './reload-hold';

type PictureInPicture = {
	window: Window | null;
	requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
};

export type TaskWindowSupport = 'yes' | 'embedded' | 'no';

export const taskWindowSupport = (): TaskWindowSupport => {
	if (typeof window === 'undefined' || !('documentPictureInPicture' in window)) return 'no';
	return window.top === window ? 'yes' : 'embedded';
};

/** Whether the small window is open. */
export const taskWindowOpen = writable(false);

let current: Window | null = null;
const hold = createReloadHold();

export const closeTaskWindow = () => current?.close();

/** Same look as the page: its styles, and the theme on <html> as it changes. */
const dress = (target: Document): (() => void) => {
	for (const node of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
		const copy = target.importNode(node, true);
		if (copy instanceof HTMLLinkElement || 'href' in copy) {
			(copy as HTMLLinkElement).href = (node as HTMLLinkElement).href;
		}
		target.head.append(copy);
	}
	const sync = () => {
		for (const { name, value } of document.documentElement.attributes)
			target.documentElement.setAttribute(name, value);
	};
	sync();
	const observer = new MutationObserver(sync);
	observer.observe(document.documentElement, { attributes: true });
	return () => observer.disconnect();
};

/** A Hub older than this, or none at all, says nothing back. */
const HUB_ANSWER_MS = 3000;
export class HubSilentError extends Error {}

let asked: { resolve: () => void; reject: (error: Error) => void } | null = null;

const toggleThroughHub = (): Promise<void> => {
	asked?.resolve();
	return new Promise<void>((resolve, reject) => {
		// first, while the click still counts
		if (!askHubTaskWindow(get(config)?.hub_origin)) return reject(new HubSilentError());
		const timer = setTimeout(() => mine.reject(new HubSilentError()), HUB_ANSWER_MS);
		const settle = () => {
			clearTimeout(timer);
			if (asked === mine) asked = null;
		};
		const mine = {
			resolve: () => (settle(), resolve()),
			reject: (error: Error) => (settle(), reject(error))
		};
		asked = mine;
	});
};

/** The Hub's word on the window it holds for us. True when `event` was that. */
export const followHubTaskWindow = (event: MessageEvent): boolean => {
	const state = acceptHubTaskWindow(event, get(config)?.hub_origin);
	if (!state) return false;
	taskWindowOpen.set(state.open);
	if (state.error) asked?.reject(new Error(state.error));
	else asked?.resolve();
	return true;
};

/** Opens it (call straight from the click), or closes it when it is open. */
export const toggleTaskWindow = async (): Promise<void> => {
	if (taskWindowSupport() === 'embedded') return toggleThroughHub();
	if (current) return closeTaskWindow();
	const api = (window as unknown as { documentPictureInPicture: PictureInPicture })
		.documentPictureInPicture;
	// first, while the click still counts
	const opened = await api.requestWindow({ width: 380, height: 520 });
	current = opened;
	hold.set(true);
	taskWindowOpen.set(true);
	const cleanups: (() => void)[] = [];
	opened.addEventListener('pagehide', () => {
		current = null;
		hold.set(false);
		taskWindowOpen.set(false);
		for (const done of cleanups) done();
	});
	opened.document.title = 'Halo 任务';
	try {
		const { default: TaskWindow } = await import('$lib/components/layout/TaskWindow.svelte');
		if (current !== opened) return;
		cleanups.push(dress(opened.document));
		const view = new TaskWindow({
			target: opened.document.body,
			props: {
				host: opened,
				onOpen: (href: string) => {
					window.focus();
					void goto(href);
				}
			}
		});
		cleanups.push(() => view.$destroy());
		// another account on this page: these are not its tasks
		const owner = get(user)?.id;
		cleanups.push(user.subscribe((now) => now?.id !== owner && opened.close()));
	} catch (error) {
		opened.close();
		throw error;
	}
};
