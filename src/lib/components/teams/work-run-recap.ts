import type { LiveSnapshot, TeamWorkflow } from '$lib/apis/teams';
import { switchesOf, switchLine, taskStep } from './deck/deck';

const span = (start: unknown, end: unknown): number | null =>
	typeof start === 'number' &&
	Number.isFinite(start) &&
	start > 0 &&
	typeof end === 'number' &&
	Number.isFinite(end) &&
	end >= start
		? end - start
		: null;

export type WorkRunRecap = {
	wall: number | null;
	stopped: boolean;
	additionalRounds: number;
	longest: { label: string; seconds: number } | null;
	measured: number;
	completed: number;
	retries: number | null;
	switches: number | null;
	details: { label: string; retries: number; moves: string[] }[];
};

/** A board snapshot, not a sum of parallel tasks, a sampled event feed or the configured backup chain. */
export function workRunRecap(
	live: LiveSnapshot | null,
	workflow?: TeamWorkflow
): WorkRunRecap | null {
	if (!live || (live.team.workflow ?? workflow) !== 'work') return null;
	const team = live.team;
	const stopped = team.phase === 'stopped' && team.stop_confirmed === true;
	if (team.phase !== 'completed' && !stopped) return null;

	// finished_at in the WebUI mirror is when the application first *observed* completion.
	// stopped_at in Hermes is when dispatch stopped, not when every worker acknowledged it.
	const wall = span(team.approved_at, stopped ? team.stopped_at : team.completed_at);
	let longest: WorkRunRecap['longest'] = null;
	let completed = 0,
		measured = 0,
		retries = 0,
		switches = 0;
	let attemptsKnown = live.tasks.length > 0,
		movesKnown = attemptsKnown;
	const details: WorkRunRecap['details'] = [];
	for (const task of live.tasks) {
		const label = [task.key, taskStep(task)?.full || task.title].filter(Boolean).join(' · ');
		if (task.status === 'done') {
			completed++;
			const seconds = span(task.started_at, task.completed_at);
			if (seconds !== null) {
				measured++;
				if (!longest || seconds > longest.seconds) longest = { label, seconds };
			}
		}

		const known = Number.isSafeInteger(task.attempts) && task.attempts >= 0;
		const extra = known ? Math.max(0, task.attempts - 1) : 0;
		attemptsKnown &&= known;
		retries += extra;
		movesKnown &&= Array.isArray(task.trail);
		const moves = switchesOf(task)
			.filter((s) => s.to && s.from !== s.to)
			.map(switchLine);
		switches += moves.length;
		if (extra || moves.length) details.push({ label, retries: extra, moves });
	}
	if (wall === null && !measured && !details.length && !attemptsKnown && !movesKnown) return null;
	return {
		wall,
		stopped,
		additionalRounds: Number.isSafeInteger(team.round) && (team.round ?? 0) > 0 ? team.round! : 0,
		longest,
		measured,
		completed,
		// Missing old fields never become “0 retries”. Positive counts describe only recorded activity.
		retries: attemptsKnown || retries > 0 ? retries : null,
		switches: movesKnown || switches > 0 ? switches : null,
		details
	};
}
