/** What is read off the log of finished tasks, worked out once for all who show it: the sidebar's
 * watcher, the crate under a report, the inbox and the rooms of honour. */
import { derived, writable } from 'svelte/store';
import { getOrbitTotals, type OrbitTotals, type RunnerVoyage } from '$lib/apis/hermes';
import { deedsOf, tripsOf } from './deeds';
import { bookOf, stampsOf, type Stamp } from './stamps';
import { voyages } from './voyages';
import { weeksOf } from './weeks';

export const trips = derived(voyages, tripsOf);
export const deeds = derived(trips, deedsOf);
export const weeks = derived(trips, (list) => weeksOf(list));
/** by voyage */
export const stamps = derived(trips, stampsOf);
export const book = derived(stamps, bookOf);

/** The stamp on the report of a run; none on a further round of a task that had its own. */
export function stampOfRun(list: readonly RunnerVoyage[], all: Map<string, Stamp>, runId: string): Stamp | undefined {
	const voyage = list.find((v) => (v.run ?? v.id) === runId);
	return voyage && all.get(voyage.id);
}

/** The stamp of the task a run belongs to, whichever round of it that was. */
export function stampOfTask(list: readonly RunnerVoyage[], all: Map<string, Stamp>, runId: string): Stamp | undefined {
	const voyage = list.find((v) => v.id === runId || v.later?.includes(runId));
	return voyage && all.get(voyage.id);
}

export const totals = writable<Partial<OrbitTotals>>({});
let askedAt = 0;
let asking: Promise<void> | null = null;
export function loadTotals(maxAgeMs = 0): Promise<void> {
	if (Date.now() - askedAt < maxAgeMs) return asking ?? Promise.resolve();
	askedAt = Date.now();
	return (asking ??= getOrbitTotals(localStorage.token)
		.then((found) => totals.set(found ?? {}))
		.catch(() => {
			// Asked again the next time somebody looks.
			askedAt = 0;
		})
		.finally(() => (asking = null)));
}
