/** The official accounts' quotas as fuel: what is left is how full the tank is, and the reset is the
 * supply ship. One answer for the panel and the three small gauges on its button. */
import { writable } from 'svelte/store';
import { getOfficialQuotas, type RunnerQuota } from '$lib/apis/hermes';
import { computeWindowMetrics, getQuotaMeta, getVisibleQuotaWindows, orderOfficialQuotas, type QuotaWindowLevel } from '$lib/utils/runner-quotas';
import { pilotOf } from './pilots';

export interface Fuel {
	who: number;
	/** percent in the emptiest of its tanks: that one grounds the ship */
	left: number;
	level: QuotaWindowLevel;
}

export function fuelOf(quotas: RunnerQuota[], now = Date.now()): Fuel[] {
	return orderOfficialQuotas(quotas).flatMap((quota) => {
		const who = pilotOf(getQuotaMeta(quota).runner);
		const windows = quota.available ? getVisibleQuotaWindows(quota) : [];
		if (who < 0 || !windows.length) return [];
		// a window whose reset has passed since it was read is full again
		const used = Math.max(...windows.map((w) => (w.resets_at && Date.parse(w.resets_at) <= now ? 0 : w.utilization)));
		const { remainingPct, level } = computeWindowMetrics(used);
		return [{ who, left: remainingPct, level }];
	});
}

const KEY = 'halo.fuel';
/** the button asks no more often than this, whatever happens on the page; the panel always does */
export const FUEL_FRESH_MS = 10 * 60_000;
type Kept = { user: string; at: number; quotas: RunnerQuota[] };

/** null: nothing known yet */
export const fuel = writable<Fuel[] | null>(null);
let asking: Promise<void> | null = null;

function kept(user: string): Kept | null {
	try {
		const one = JSON.parse(localStorage.getItem(KEY) || 'null');
		return one?.user === user && Array.isArray(one.quotas) ? one : null;
	} catch {
		return null;
	}
}

export function rememberFuel(user: string, quotas: RunnerQuota[]) {
	fuel.set(fuelOf(quotas));
	try {
		localStorage.setItem(KEY, JSON.stringify({ user, at: Date.now(), quotas } satisfies Kept));
	} catch {
		// Full storage: the next page asks again.
	}
}

/** What this device knows, without asking. */
export function recallFuel(user: string): Kept | null {
	const last = kept(user);
	fuel.set(last ? fuelOf(last.quotas) : null);
	return last;
}

/** Asks when what this device knows is old: that only reads the quotas, and uses none. */
export function loadFuel(user: string, maxAgeMs = FUEL_FRESH_MS): Promise<void> {
	const last = recallFuel(user);
	if (last && Date.now() - last.at < maxAgeMs) return Promise.resolve();
	return (asking ??= getOfficialQuotas(localStorage.token)
		.then((answer) => rememberFuel(user, answer.quotas))
		.catch(() => {
			// The gauges keep what they showed.
		})
		.finally(() => (asking = null)));
}

const talk: Record<QuotaWindowLevel, [string, string, string]> = {
	healthy: ['油够，航线随便挑。', '油箱是满的，我检查过两遍。', '满油！现在就出发吗？'],
	caution: ['剩得不多了，挑要紧的派给我。', '省着点用，还能跑几趟短的。', '再飞两趟就要找补给船啦。'],
	low: ['快见底了，先让别人去吧。', '油表在闪。我先做维护。', '呜，只够滑行了……'],
	empty: ['靠岸等补给，正好把书读完。', '没油了。修别的东西去。', '趴窝了！补给船快来！']
};
export const fuelLine = (who: number, level: QuotaWindowLevel) => talk[level][who] ?? '';
