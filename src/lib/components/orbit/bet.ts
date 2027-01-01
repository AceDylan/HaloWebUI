/** 押一关: which stage of a team one thinks will be sent back. Kept in the day's counters, so every
 * device knows it for two weeks; with each change the newer pick counts higher. */
import type { OrbitSave } from '$lib/apis/hermes';
import type { Acceptance } from '$lib/apis/teams';
import { BUILD_STEPS, type Raid, type RaidStage } from './raid';
import { hash } from './rand';
import { addToday, today } from './save';

const short = (id: string) => hash(id).toString(36);
const prefixOf = (teamId: string) => `stage.${short(teamId)}.`;
const picksOf = (s: OrbitSave, teamId: string) =>
	Object.values(s.day).flatMap((row) => Object.entries(row).filter(([key]) => key.startsWith(prefixOf(teamId))));

/** To be used inside `change`. */
export function pick(s: OrbitSave, teamId: string, task: string) {
	const key = prefixOf(teamId) + short(task);
	const top = Math.max(0, ...picksOf(s, teamId).map(([, n]) => n));
	addToday(s, key, top + 1 - today(s, key));
}
/** null too when that stage has been taken out of the plan since: pick another. */
export function pickedStage(s: OrbitSave, teamId: string, raid: Raid): RaidStage | null {
	const last = picksOf(s, teamId).sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1))[0]?.[0];
	return raid.stages.find((stage) => stage.task && prefixOf(teamId) + short(stage.task) === last) ?? null;
}

const ACTIVE = new Set(['running', 'attention', 'paused']);
const reviewed = (raid: Raid) => raid.stages.some((stage) => stage.step === 'review');

/** The stages one can bet on now. */
export function bettable(raid: Raid, phase: string): RaidStage[] {
	const left = raid.stages.filter((stage) => stage.task && stage.state !== 'won');
	if (!ACTIVE.has(phase) || left.length < 2) return [];
	const review = raid.stages.find((stage) => stage.step === 'review');
	if (review?.state === 'won') return [];
	return left.filter((stage) => !stage.guard && (!review || BUILD_STEPS.has(stage.step ?? '')));
}

export type BetEnd = { kind: 'hit' | 'miss' | 'void'; times: number };
/** What became of it; null while nobody can say. */
export function betEnd(raid: Raid, stage: RaidStage, phase: string, acceptance?: Acceptance | null, finishedAt?: number | null, now = Date.now() / 1000): BetEnd | null {
	const review = reviewed(raid);
	const refills = review ? 0 : (acceptance?.refills?.length ?? 0);
	const times = stage.healed + refills;
	if (times > 0) return { kind: 'hit', times };
	if (phase === 'stopped' || phase === 'failed') return { kind: 'void', times: 0 };
	if (stage.state !== 'won') return null;
	// the check may still send the others back to work, by itself and at once
	const over = phase === 'completed' && (review || acceptance?.verdict === 'met' || (finishedAt ?? now) < now - 600);
	return stage.clear || over ? { kind: 'miss', times: 0 } : null;
}

export const REMINDER = '这一步用户最不放心，做完请按要求自己再走一遍，把怎么验证的写进结果。';
