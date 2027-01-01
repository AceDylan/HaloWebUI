import { writable } from 'svelte/store';

const KEY = 'halo.fight.fold';
const kept = () => {
	try {
		return localStorage.getItem(KEY) === '1';
	} catch {
		return false;
	}
};
/** Whether running work is shown as the plain strip instead of the fight: one choice for this device. */
export const fightFolded = writable(kept());
export function foldFight(on: boolean) {
	fightFolded.set(on);
	try {
		if (on) localStorage.setItem(KEY, '1');
		else localStorage.removeItem(KEY);
	} catch {
		// not remembered
	}
}
