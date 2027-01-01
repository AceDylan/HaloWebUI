/**
 * A running task as a fight (Battle.svelte): what stands in the way, how much of it is left, and
 * which blows are struck. Every blow is a step that was really taken: nothing here guesses how much
 * is left of the task, so a level is fifteen steps and the number of levels is never said.
 */
import type { RunBeat } from '$lib/apis/hermes';
import { LEG_STEPS } from './orbit';
import { hash } from './rand';
import type { BattleStyle } from './styles';
import { BOSS_NAMES, FOE_NAMES } from './voyage-names';

export type BeatKind = RunBeat['k'];
/** what each kind of step throws, how its tag reads, and the colour of both */
export const BLOWS: Record<BeatKind, { verb: string; icon: string; color: string }> = {
	scout: { verb: '查', icon: 'icon-paper', color: '#6fd9ff' },
	forge: { verb: '改', icon: 'icon-hammer', color: '#ffb94a' },
	test: { verb: '测', icon: 'icon-laser', color: '#9bee78' },
	ship: { verb: '', icon: 'icon-rocket', color: '#ff95c5' },
	web: { verb: '上网查', icon: 'icon-orb', color: '#c3aaff' },
	other: { verb: '执行', icon: 'icon-star', color: '#fff0bd' }
};
export const FAILED_COLOR = '#ff9a8c';

export interface Foe {
	art: string;
	name: string;
	boss: boolean;
}
/** What the scene shows at one moment, in 星海; `dress` (styles.ts) puts it into another world. */
export interface FightView {
	style?: BattleStyle;
	/** another one comes in when this changes */
	key: string;
	foe: Foe;
	/** 0–3, static/port/space-<n> */
	sky: number;
	/** static/port/planet-<n> */
	planet: number;
	/** the foe's life, one piece per step: the colour of the blow that took it, null while it is left */
	life: Array<string | null>;
	title: string;
	left: string;
}
export interface Blow {
	tag: string;
	kind: BeatKind;
	icon: string;
	color: string;
	failed: boolean;
	/** the scene before it, and once it has landed */
	before: FightView;
	view: FightView;
	/** the foe fell: what is called out */
	fell?: string;
}

const SKIES = [2, 0, 1];
const BOSS_SKY = 3;
/** Every fourth foe is a big one; which ones come depends on the run, and is the same on every device. */
export function foeAt(seed: string, level: number, boss = level % 4 === 3): Foe {
	const first = hash(seed);
	if (boss) {
		const n = (first + (level >> 2)) % BOSS_NAMES.length;
		return { art: `boss-${n}`, name: BOSS_NAMES[n], boss: true };
	}
	const n = (first + level * 5) % FOE_NAMES.length;
	return { art: `foe-${n}`, name: FOE_NAMES[n], boss: false };
}
export const skyOf = (foe: Foe, level: number) => (foe.boss ? BOSS_SKY : SKIES[level % SKIES.length]);

export const tagOf = (beat: RunBeat) => {
	const { verb } = BLOWS[beat.k];
	const what = beat.w ?? '';
	const said = [verb, what].filter(Boolean).join(' ') || '发布';
	return beat.f ? `${said} 没成` : said;
};

// What the steps of the runs on screen were. A report carries the last ones only, and a level may
// have begun before them.
const seen = new Map<string, Map<number, RunBeat>>();
const RUNS = 8;
export function remember(runId: string, beats: readonly RunBeat[] | null | undefined) {
	const mine = seen.get(runId) ?? new Map<number, RunBeat>();
	seen.delete(runId);
	seen.set(runId, mine);
	for (const beat of beats ?? []) if (BLOWS[beat?.k] && beat.n > 0) mine.set(beat.n, beat);
	while (seen.size > RUNS) seen.delete(seen.keys().next().value as string);
}
const beatAt = (runId: string, n: number): RunBeat => seen.get(runId)?.get(n) ?? { n, k: 'other' };

/** The scene after `steps` steps of a run. */
export function runView(runId: string, steps: number, planetOf: (level: number) => number): FightView {
	const level = Math.floor(steps / LEG_STEPS);
	const done = steps % LEG_STEPS;
	const foe = foeAt(runId, level);
	return {
		key: `${runId}:${level}`,
		foe,
		sky: skyOf(foe, level),
		planet: planetOf(level),
		life: Array.from({ length: LEG_STEPS }, (_, i) =>
			i < done ? BLOWS[beatAt(runId, level * LEG_STEPS + i + 1).k].color : null
		),
		title: `第 ${level + 1} 关 · ${foe.name}`,
		left: `${steps ? `第 ${steps} 步 · ` : ''}再做 ${LEG_STEPS - done} 步打掉`
	};
}

/** At most this many are shown one by one; what came before them has landed already. */
export const SHOWN = 5;
/** The blows from `from` steps to `to`. */
export function runBlows(runId: string, from: number, to: number, planetOf: (level: number) => number): Blow[] {
	const blows: Blow[] = [];
	for (let n = Math.max(from, to - SHOWN) + 1; n <= to; n++) {
		const beat = beatAt(runId, n);
		const { icon, color } = BLOWS[beat.k];
		blows.push({
			tag: beat.w || beat.k !== 'other' ? tagOf(beat) : '',
			kind: beat.k,
			icon,
			color: beat.f ? FAILED_COLOR : color,
			failed: beat.f === true,
			before: runView(runId, n - 1, planetOf),
			view: runView(runId, n, planetOf),
			fell: n % LEG_STEPS === 0 ? `第 ${n / LEG_STEPS} 关 打赢了` : undefined
		});
	}
	return blows;
}

/** What a run came to, in one line: levels won, steps, how long. */
export const tally = (steps: number, seconds: number) => {
	const levels = Math.floor(steps / LEG_STEPS);
	const minutes = Math.round(seconds / 60);
	return [
		levels ? `打赢 ${levels} 关` : '',
		steps ? `${steps} 步` : '',
		seconds > 0 ? (minutes >= 60 ? `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分` : minutes ? `${minutes} 分钟` : '不到 1 分钟') : ''
	]
		.filter(Boolean)
		.join(' · ');
};

/** 12:07, or 1:02:07 */
export const clockOf = (seconds: number) => {
	const s = Math.max(0, Math.floor(seconds));
	const two = (n: number) => String(n).padStart(2, '0');
	return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
};
