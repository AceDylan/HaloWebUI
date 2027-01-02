/** Plays one does not want to see again. The switch 游戏点缀 takes all of them away at once; this is
 * for one: × on the play itself, and back in 我的眼光. Kept in the save, so it holds on every device. */
import { derived } from 'svelte/store';
import type { OrbitSave } from '$lib/apis/hermes';
import { change, docOf, save, write } from './save';

const DOC = 'plays.off';
/** one that became part of another; '' where that one cannot be turned off by itself */
const NOW: Record<string, string> = { 'video-clapper': 'hunt', 'quote-catch': '', 'mission-debrief': '', 'archive-dig': '' };
export const offOf = (s: OrbitSave) => new Set(docOf(s, DOC).split(' ').map((id) => NOW[id] ?? id).filter(Boolean));
export const offPlays = derived(save, offOf);

/** The ids (plays.ts) of those that come up by themselves, and so can be told to stay away. */
export const MUTABLE = new Set([
	'auto-tower', 'bingo', 'cargo-audit', 'chat-sort', 'cron-fleet', 'daylog', 'digest-scout', 'errand', 'fault-doctor', 'hunt',
	'inbox-sweep', 'intel', 'memory-sort', 'memory-vault', 'pilot-license', 'plan-audit', 'prep-polish',
	'prompt-deck', 'prompt-forge', 'radio-deck', 'selection-verify', 'ship-inspect', 'tool-chain',
	'takeout', 'toolbox-craft', 'voyage-log', 'web-scout', 'xrev'
]);

export const setOff = (id: string, off: boolean) =>
	change((s) => {
		const ids = offOf(s);
		if (off) ids.add(id);
		else ids.delete(id);
		write(s, DOC, [...ids].sort().join(' '));
	});
