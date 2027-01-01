/** The real half of 今日三件事: what was done in HaloWebUI today, and the way to do it. */
import { goto } from '$app/navigation';
import { writable } from 'svelte/store';
import { getOrbitToday, type TodayCounts } from '$lib/apis/hermes';
import type { Mission } from './orbit';
import { dayKey } from './rand';

export const todayCounts = writable<TodayCounts>({});

let day = '';
let askedAt = 0;
let asking: Promise<void> | null = null;

/** Asked for again only when the last answer is older than this, or a new day began. */
export function loadToday(maxAgeMs = 0): Promise<void> {
	const now = dayKey();
	if (now !== day) {
		day = now;
		askedAt = 0;
		todayCounts.set({});
	}
	if (Date.now() - askedAt < maxAgeMs) return asking ?? Promise.resolve();
	askedAt = Date.now();
	const midnight = new Date().setHours(0, 0, 0, 0) / 1000;
	return (asking ??= getOrbitToday(localStorage.token, midnight)
		.then((counts) => {
			if (day === now) todayCounts.set(counts ?? {});
		})
		.catch(() => {
			// Asked again the next time it is looked at.
			askedAt = 0;
		})
		.finally(() => (asking = null)));
}

/** To the page where it is done; what starts it is put into the input, never sent. */
export async function startMission(mission: Mission) {
	if (!mission.href) return;
	await goto(mission.href);
	if (!mission.input) return;
	const fill = () => window.dispatchEvent(new CustomEvent('chat:set-input', { detail: { prompt: mission.input, before: true } }));
	// the page of a new chat is set up first
	setTimeout(fill, 400);
}
