/** The fleet's log, shared by the port's window and by what stands in the chat. Admins only: the
 * server refuses others. */
import { get, writable } from 'svelte/store';
import { getRunnerVoyages, type RunnerVoyage } from '$lib/apis/hermes';

export const voyages = writable<RunnerVoyage[]>([]);
/** whether the task log could not be asked for what finished since */
export const voyagesOffline = writable(false);

const CRATE_DETAILS = 40;
let owner = '';
let asking: Promise<void> | null = null;
let askedAt = 0;

const localKey = () => `port.voyages.${owner}`;

/** What this device knew last time, at once. */
export function recallVoyages(user: string) {
	if (owner === user && get(voyages).length) return;
	owner = user;
	askedAt = 0;
	let kept: unknown = [];
	try {
		kept = JSON.parse(localStorage.getItem(localKey()) || '[]');
	} catch {
		// Damaged: the server is asked anyway.
	}
	voyages.set(Array.isArray(kept) ? kept : []);
}

/** `maxAgeMs`: an answer this fresh is good enough. */
export function loadVoyages(maxAgeMs = 0): Promise<void> {
	const mine = owner;
	if (!asking && Date.now() - askedAt < maxAgeMs) return Promise.resolve();
	askedAt = Date.now();
	return (asking ??= getRunnerVoyages(localStorage.token)
		.then((answer) => {
			if (owner !== mine) return;
			voyagesOffline.set(!answer.live);
			if (!answer.live && !answer.voyages.length) return;
			voyages.set(answer.voyages);
			const slim = answer.voyages.map((v, i) => (i < CRATE_DETAILS ? v : { ...v, run: undefined, later: undefined, project: undefined, title: undefined }));
			try {
				localStorage.setItem(localKey(), JSON.stringify(slim));
			} catch {
				// Full storage: it is asked for again next time.
			}
		})
		.catch(() => voyagesOffline.set(true))
		.finally(() => (asking = null)));
}
