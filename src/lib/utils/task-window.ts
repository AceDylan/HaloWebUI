/**
 * 置顶小窗: the tasks at work in a small window that stays above every other one on the desktop
 * (Document Picture-in-Picture: desktop Chrome / Edge). The browser opens it only from a click and
 * only for a page of its own tab, and closes it when that page reloads or goes away — so while it
 * is open the page's own reload after a deploy waits.
 */
import { get, writable } from 'svelte/store';

import { goto } from '$app/navigation';
import { user } from '$lib/stores';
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

/** Opens it (call straight from the click), or closes it when it is open. */
export const toggleTaskWindow = async (): Promise<void> => {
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
