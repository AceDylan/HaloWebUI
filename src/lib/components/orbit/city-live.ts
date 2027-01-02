/** How far the houses of 数字城区 have grown: asked of the server, and remembered on this device, so
 * that the city does not stand at its first floor for a moment each time. */
import { writable } from 'svelte/store';
import { type CityRows, getOrbitCity } from '$lib/apis/hermes';

const KEY = 'halo.city.v1';
/** null: not known (yet), or an account that has no background work */
export const cityRows = writable<CityRows | null>(null);

let asked: Promise<void> | null = null;
let askedAt = 0;
export function recallCity() {
	try {
		const kept = JSON.parse(localStorage.getItem(KEY) || 'null');
		if (kept && typeof kept === 'object') cityRows.set(kept);
	} catch {
		// Nothing kept: the answer comes soon.
	}
}
export function loadCity(maxAgeMs = 60_000): Promise<void> {
	if (asked && Date.now() - askedAt < maxAgeMs) return asked;
	askedAt = Date.now();
	return (asked = getOrbitCity(localStorage.token).then(
		(rows) => {
			if (!rows) return;
			cityRows.set(rows);
			try {
				localStorage.setItem(KEY, JSON.stringify(rows));
			} catch {
				// Full storage: asked for again next time.
			}
		},
		() => void (askedAt = 0)
	));
}
