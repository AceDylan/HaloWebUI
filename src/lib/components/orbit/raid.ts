/** A team's work as a raid: every task is a foe, a review is a guard, and the check against the goal
 * is the last boss. All of it is read off what 协作台 already knows; nothing here changes a team. */
import type { OrbitSave } from '$lib/apis/hermes';
import type { Acceptance, LiveTask, TeamDeployState } from '$lib/apis/teams';
import { acceptanceItems } from '$lib/components/teams/acceptance';
import { noFixNeeded, taskStep } from '$lib/components/teams/deck/deck';
import { type FightView, skyOf } from './battle';
import { CRATES_FROM, pilotOf } from './pilots';
import { hash } from './rand';
import { add, earn, own } from './save';
import { BOSS_NAMES, FOE_NAMES } from './voyage-names';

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

/** The release as one more stage behind the raid. It is shown only: stars and spoils are the raid's. */
export function releaseStage(deploy: TeamDeployState | null | undefined): RaidStage | null {
	if (!deploy || deploy.status === 'skipped') return null;
	const steps = (deploy.steps ?? []).filter((s) => s.status !== 'skipped');
	const done = steps.filter((s) => s.status === 'done').length;
	const state: StageState = deploy.status === 'succeeded' ? 'won' : deploy.status === 'running' ? 'fight' : 'stuck';
	return {
		id: 'release',
		name: '发布',
		guard: true,
		state,
		hp: state === 'won' ? 0 : steps.length ? 1 - (done / steps.length) * 0.9 : 1,
		healed: 0,
		art: `boss-${BOSSES - 2}`,
		who: -1
	};
}

// who stands for a stage (static/port/squad-<n>): by its /work step, else by what it is called
const CAST: Record<string, number> = {
	survey: 9, plan: 0, dual_plan: 0, plan_review: 0, design: 5, dev: 1, backend: 11, frontend: 10,
	fix: 11, fix_frontend: 10, review: 3, codex_review: 3, audit: 3, audit_fix: 11, audit_fix_frontend: 10, ship: 4
};
const CALLED: Array<[RegExp, number]> = [
	[/测试|验证|回归/, 2],
	[/安全|权限/, 6],
	[/审|复核|检查/, 3],
	[/设计|界面|样式|视觉/, 5],
	[/部署|运维|发布/, 4],
	[/前端|页面/, 10],
	[/后端|接口|数据库/, 11],
	[/数据|统计/, 7],
	[/规划|方案|架构/, 0],
	[/调研|资料|搜集|研究|查/, 9]
];
const OTHERS = [1, 9, 7, 5];
export const memberArt = (stage: RaidStage, i: number) => {
	if (stage.id === 'release') return 'squad-4';
	if (stage.id === 'accept') return 'squad-8';
	return `squad-${CAST[stage.step ?? ''] ?? CALLED.find(([re]) => re.test(stage.name))?.[1] ?? OTHERS[i % OTHERS.length]}`;
};

const PARTY = 4;
/** Whoever is at it and those beside them, four at most: in the order of the stages. */
export function partyOf(stages: RaidStage[], nameOf: (stage: RaidStage) => string) {
	const all = stages.map((stage, i) => ({
		art: memberArt(stage, i),
		name: nameOf(stage),
		state: ({ fight: 'on', stuck: 'stuck', won: 'ok', ahead: 'wait' } as const)[stage.state]
	}));
	const at = Math.max(0, stages.findIndex((s) => s.state === 'fight' || s.state === 'stuck'));
	const party: typeof all = [];
	// one pilot once, however many stages are theirs: the one at it first, then those next to it
	for (const i of [at, ...all.map((_, n) => n).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))])
		if (all[i] && party.length < PARTY && !party.some((one) => one.art === all[i].art)) party.push(all[i]);
	return party.sort((a, b) => all.indexOf(a) - all.indexOf(b));
}

const WON = '#9bee78';
export function raidView(teamId: string, stages: RaidStage[]): FightView {
	const open = (s: RaidStage) => s.state === 'fight' || s.state === 'stuck';
	const found = stages.findIndex(open);
	const ahead = found >= 0 ? found : stages.findIndex((s) => s.state === 'ahead');
	const at = ahead >= 0 ? ahead : stages.length - 1;
	const stage = stages[at];
	const boss = stage.art.startsWith('boss');
	const n = Number(stage.art.split('-')[1]) || 0;
	const won = stages.filter((s) => s.state === 'won').length;
	const foe = { art: stage.art, name: (boss ? BOSS_NAMES : FOE_NAMES)[n], boss };
	return {
		key: `${teamId}:${stage.id}`,
		foe,
		sky: skyOf(foe, at),
		planet: (hash(teamId) + at * 5) % FOES,
		life: stages.map((s) => (s.state === 'won' ? WON : null)),
		title: `第 ${at + 1} / ${stages.length} 关 · ${stage.name}`,
		left: won ? `过了 ${won} 关` : ''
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
