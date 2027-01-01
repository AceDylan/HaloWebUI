/** A team's work as a raid: every task is a foe, a review is a guard, and the check against the goal
 * is the last boss. All of it is read off what 协作台 already knows; nothing here changes a team. */
import type { OrbitSave } from '$lib/apis/hermes';
import type { Acceptance, LiveTask } from '$lib/apis/teams';
import { acceptanceItems } from '$lib/components/teams/acceptance';
import { noFixNeeded, taskStep } from '$lib/components/teams/deck/deck';
import { CRATES_FROM, pilotOf } from './pilots';
import { hash } from './rand';
import { add, earn, own } from './save';

export type StageState = 'ahead' | 'fight' | 'stuck' | 'won';
export interface RaidStage {
	id: string;
	/** opens this task in the workbench; none for the last boss */
	task?: string;
	name: string;
	guard: boolean;
	state: StageState;
	/** 1 full, 0 beaten */
	hp: number;
	/** times it stood up again: a fix its review asked for that was really made, a run that failed, or
	 * work the check sent back. Not a question asked, nor a wait for quota. */
	healed: number;
	/** the /work step it is */
	step?: string;
	/** its review is over and had nothing for it to fix */
	clear?: boolean;
	art: string;
	/** who fights it: 0–2, -1 for others */
	who: number;
}
export interface Raid {
	stages: RaidStage[];
	won: number;
	healed: number;
	/** what is being fought now */
	now: RaidStage | null;
	/** 1–3 once the check has passed, else 0 */
	stars: number;
}
type RaidTask = Pick<LiveTask, 'id' | 'key' | 'title' | 'executor' | 'attempts' | 'terminated'> & {
	step?: string;
	step_label?: string;
	result?: string;
	/** runs that crashed, timed out or gave up; an older plugin does not say */
	failed_runs?: number;
};
type State = { status: string; sub_status: string };

const GUARD_STEP = /(?:review|audit)$/;
const FOES = 12;
const BOSSES = 4;

const stateOf = (s?: State): StageState => {
	if (s?.status === 'done' || s?.status === 'archived') return 'won';
	const sub = s?.sub_status ?? 'pending';
	if (sub === 'running' || sub === 'review') return 'fight';
	if (['failed', 'blocked', 'waiting_user', 'triage', 'quota_ask', 'quota_paused', 'quota_wait', 'stopped'].includes(sub)) return 'stuck';
	return 'ahead';
};
const HP: Record<StageState, number> = { ahead: 1, fight: 0.55, stuck: 0.8, won: 0 };

const BACK_FIX = new Set(['fix', 'audit_fix']);
const FRONT_FIX = new Set(['fix_frontend', 'audit_fix_frontend']);
export const BUILD_STEPS = new Set(['dev', 'backend', 'frontend']);

/** A /work review sends work back as steps of their own: whose work each of them mends, and whether
 * it ran (「无需修复」 is settled without one). With a reviewer that mends it itself there are none,
 * and another review is another go. */
function mended(tasks: RaidTask[], states: Map<string, State>): Map<string, { ran: number; clear: boolean }> {
	const out = new Map<string, { ran: number; clear: boolean }>();
	const keyOfStep = (t: RaidTask) => taskStep(t)?.key ?? '';
	const back = tasks.find((t) => keyOfStep(t) === 'dev' || keyOfStep(t) === 'backend');
	const front = tasks.find((t) => keyOfStep(t) === 'frontend');
	const fixes = tasks.filter((t) => BACK_FIX.has(keyOfStep(t)) || FRONT_FIX.has(keyOfStep(t)));
	const over = (t: RaidTask) => stateOf(states.get(t.id)) === 'won';
	for (const [stage, mine] of [
		[back, fixes.filter((t) => BACK_FIX.has(keyOfStep(t)) || !front)],
		[front, fixes.filter((t) => FRONT_FIX.has(keyOfStep(t)))]
	] as const) {
		if (!stage) continue;
		const ran = mine.filter((t) => over(t) && !noFixNeeded(t, states.get(t.id))).length;
		out.set(stage.id, { ran, clear: mine.length > 0 && ran === 0 && mine.every(over) });
	}
	const reviews = tasks.filter((t) => keyOfStep(t) === 'review');
	if (!fixes.length && back && reviews.length > 1) {
		const ran = reviews.slice(1).filter((t) => over(t) && !/自动跳过/.test(t.result ?? '')).length;
		out.set(back.id, { ran, clear: false });
	}
	return out;
}

/** `tasks` in the order they are to be done. */
export function raidOf(teamId: string, tasks: RaidTask[], states: Map<string, State>, acceptance?: Acceptance | null): Raid {
	const first = hash(teamId);
	let guards = 0;
	const work = tasks.some((t) => taskStep(t)) ? mended(tasks, states) : null;
	const again = (t: RaidTask) =>
		work ? (work.get(t.id)?.ran ?? 0) : typeof t.failed_runs === 'number' ? t.failed_runs : Math.max(0, (Number(t.attempts) || 0) - 1);
	const stages: RaidStage[] = tasks.filter((t) => !t.terminated).map((t, i) => {
		const step = taskStep(t);
		const guard = GUARD_STEP.test(step?.key ?? '');
		const state = stateOf(states.get(t.id));
		return {
			id: t.id,
			task: t.id,
			name: step?.full || t.title || t.key,
			guard,
			state,
			hp: HP[state],
			healed: again(t),
			step: step?.key,
			clear: work?.get(t.id)?.clear ?? false,
			art: guard ? `boss-${(first + guards++) % (BOSSES - 1)}` : `foe-${(first + i * 5) % FOES}`,
			who: pilotOf(t.executor)
		};
	});
	const items = acceptanceItems(acceptance);
	const passed = items.filter((i) => i.result === 'pass').length;
	const met = acceptance?.status === 'ready' && acceptance.verdict === 'met';
	const judged = acceptance?.status === 'ready' && !met;
	const last: RaidStage = {
		id: 'accept',
		name: '验收',
		guard: true,
		state: met ? 'won' : judged || acceptance?.status === 'failed' ? 'stuck' : acceptance?.status === 'checking' ? 'fight' : 'ahead',
		hp: met ? 0 : items.length ? 1 - (passed / items.length) * 0.9 : judged ? 0.5 : 1,
		healed: acceptance?.refills?.length ?? 0,
		art: `boss-${BOSSES - 1}`,
		who: -1
	};
	if (stages.length) stages.push(last);
	const healed = stages.reduce((sum, s) => sum + s.healed, 0);
	return {
		stages,
		won: stages.filter((s) => s.state === 'won').length,
		healed,
		now: stages.find((s) => s.state === 'fight') ?? stages.find((s) => s.state === 'stuck') ?? null,
		// unaided, after standing up again, after many times
		stars: met && stages.length ? (healed === 0 ? 3 : healed <= 2 ? 2 : 1) : 0
	};
}

/** The more there was to beat, the more there is; the same for the raid of an hour or of a day. */
export const spoilsOf = (raid: Raid) => (raid.stars ? 60 + 25 * Math.min(12, raid.stages.length) + 60 * raid.stars : 0);

const keyOf = (teamId: string) => `tm.${hash(teamId).toString(36)}`;
export const raidPaid = (s: OrbitSave, teamId: string) => s.own.includes(keyOf(teamId));
/** Teams from before there were raids are shown, not paid. */
export const raidPays = (finishedAt: number | null | undefined) => (finishedAt ?? 0) > CRATES_FROM;
/** To be used inside `change`. */
export function takeSpoils(s: OrbitSave, teamId: string, raid: Raid) {
	if (raidPaid(s, teamId) || !raid.stars) return;
	own(s, keyOf(teamId));
	earn(s, spoilsOf(raid));
	add(s, 'raid.n');
	if (raid.stars === 3) add(s, 'candy.in');
}
