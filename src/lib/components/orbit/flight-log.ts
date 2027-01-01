/** Flight station logs and stall-rescue tracking for running background tasks (orbit/Flight.svelte).
 * Purely client-side session memory keyed by runId so refreshing keeps passed planets and their
 * real last_activity summaries without touching the database. */
import { LEG_STEPS } from './orbit';
import { hash } from './rand';

export const FLIGHT_PLANETS = [
	'橘子星',
	'薄荷星',
	'棉花糖星',
	'蓝莓星',
	'琥珀星',
	'贝壳星',
	'焦糖星',
	'雪糕星',
	'琉璃星',
	'抹茶星',
	'晚霞星',
	'铃兰星'
] as const;

export interface FlightStop {
	leg: number;
	planetIdx: number;
	planet: string;
	step: number;
	note: string;
	at: number;
}

interface StoredFlight {
	stops: FlightStop[];
	stalledAtStep: number | null;
	rescued: boolean;
	updatedAt: number;
}

const STORAGE_KEY = 'halo.flight.log.v1';
const MAX_RUNS = 12;
const MAX_STOPS = 24;

export const planetAt = (runId: string, leg: number): number =>
	(hash(runId) + Math.max(0, leg) * 5) % FLIGHT_PLANETS.length;

export const planetNameAt = (runId: string, leg: number): string =>
	FLIGHT_PLANETS[planetAt(runId, leg)];

function readStore(): Record<string, StoredFlight> {
	try {
		const raw = sessionStorage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, StoredFlight>)
			: {};
	} catch {
		return {};
	}
}

function writeStore(map: Record<string, StoredFlight>) {
	try {
		const entries = Object.entries(map)
			.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
			.slice(0, MAX_RUNS);
		sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
	} catch {
		// Private mode or storage full: stops stay in memory for the current view.
	}
}

const cleanNote = (text: string | null | undefined) =>
	String(text ?? '')
		.replace(/[`*]{1,3}/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 120);

/** The level a run was last seen at on this page, so what it asks is asked in front of the same foe. */
export const lastLegOf = (runId: string): number => readStore()[runId]?.stops.at(-1)?.leg ?? 0;

export interface FlightProgressSnapshot {
	stops: FlightStop[];
	/** True once when a previously stalled run resumes making progress. */
	justRescued: boolean;
	rescued: boolean;
}

/** Record the current step & real activity onto the run's station log, and detect recovery after a stall. */
export function recordFlightProgress(
	runId: string,
	step: number | null | undefined,
	lastActivity: string | null | undefined,
	quiet: number,
	now = Date.now()
): FlightProgressSnapshot {
	if (!runId) return { stops: [], justRescued: false, rescued: false };
	const steps = Math.max(0, Math.floor(Number(step) || 0));
	const leg = Math.floor(steps / LEG_STEPS);
	const note = cleanNote(lastActivity);
	const store = readStore();
	const entry: StoredFlight = store[runId] ?? {
		stops: [],
		stalledAtStep: null,
		rescued: false,
		updatedAt: now
	};

	// Backfill skipped intermediate legs if the tab was closed for a while.
	const byLeg = new Map(entry.stops.map((s) => [s.leg, { ...s }]));
	const startLeg = Math.max(0, leg - MAX_STOPS + 1);
	for (let l = startLeg; l <= leg; l++) {
		const existing = byLeg.get(l);
		if (!existing) {
			byLeg.set(l, {
				leg: l,
				planetIdx: planetAt(runId, l),
				planet: planetNameAt(runId, l),
				step: l === leg ? steps : l * LEG_STEPS,
				note: l === leg ? note : '',
				at: now
			});
		} else if (l === leg) {
			existing.step = Math.max(existing.step, steps);
			if (note) existing.note = note;
			existing.at = now;
		}
	}

	const stops = [...byLeg.values()].sort((a, b) => a.leg - b.leg).slice(-MAX_STOPS);

	let justRescued = false;
	if (quiet > 0) {
		if (entry.stalledAtStep === null) entry.stalledAtStep = steps;
	} else if (entry.stalledAtStep !== null && steps > entry.stalledAtStep) {
		if (!entry.rescued) {
			justRescued = true;
			entry.rescued = true;
		}
		entry.stalledAtStep = null;
	}

	store[runId] = {
		stops,
		stalledAtStep: entry.stalledAtStep,
		rescued: entry.rescued,
		updatedAt: now
	};
	writeStore(store);

	return { stops, justRescued, rescued: entry.rescued };
}
