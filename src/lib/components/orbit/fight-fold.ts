import { writable } from 'svelte/store';

function switchOf(key: string) {
	const kept = () => {
		try {
			return localStorage.getItem(key) === '1';
		} catch {
			return false;
		}
	};
	const { subscribe, set } = writable(kept());
	return {
		subscribe,
		set(on: boolean) {
			set(on);
			try {
				if (on) localStorage.setItem(key, '1');
				else localStorage.removeItem(key);
			} catch {
				// not remembered
			}
		}
	};
}
/** Whether running work is shown as the plain strip instead of the fight: one choice for this device. */
export const fightFolded = switchOf('halo.fight.fold');
export const foldFight = (on: boolean) => fightFolded.set(on);
/** The same for the small scene under an answer being written; 战斗图鉴 brings it back. */
export const chatFolded = switchOf('halo.fight.fold.chat');
