/** Whether a play that takes room on a page is unfolded: shut until asked for, then as it was left
 * on this device. */
import { writable } from 'svelte/store';

const KEY = 'halo.play.open.';

export function foldOf(kind: string) {
	let start = false;
	try {
		start = localStorage.getItem(KEY + kind) === '1';
	} catch {
		// Private mode: shut each time.
	}
	const { subscribe, update } = writable(start);
	return {
		subscribe,
		toggle: () =>
			update((open) => {
				try {
					if (open) localStorage.removeItem(KEY + kind);
					else localStorage.setItem(KEY + kind, '1');
				} catch {
					// as above
				}
				return !open;
			})
	};
}
