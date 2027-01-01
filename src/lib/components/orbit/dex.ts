/** 图鉴: which foes of which world (styles.ts) have been beaten, counted as `foe.<style>.<f|b><n>`.
 * A background task is counted from the fleet's log when 星港 or 图鉴 is opened, so those nobody
 * watched are in it too; everything else is counted by the scene that showed it. */
import { get } from 'svelte/store';
import type { OrbitSave, RunnerVoyage } from '$lib/apis/hermes';
import { type FightView, foeAt } from './battle';
import { LEG_STEPS } from './orbit';
import { add, atLeast, change, earn, num, own, save } from './save';
import { type BattleStyle, dexOf, foeKey, type Module, styleFor } from './styles';

/** a world whose foes have all been met */
export const SET_COINS = 300;
const setKey = (style: BattleStyle) => `dex.${style.id}`;

// The same run may stand on its page and in a chat at once, and a page is often opened again.
const counted = new Set<string>();
/** A foe fell in a scene. */
export function fell(view: FightView, module: Module) {
	if (module === 'task' || counted.has(view.key)) return;
	counted.add(view.key);
	change((s) => add(s, foeKey(styleFor(s, module), view.foe)));
}

/** What the tasks since the last look have beaten; false when there is nothing new. */
export function countVoyages(log: readonly RunnerVoyage[]): boolean {
	const from = num(get(save), 'dex.at');
	// by when it ended: a long one may have begun before the last look
	const endOf = (v: RunnerVoyage) => v.at + (v.duration_s ?? 0);
	const levelsOf = (v: RunnerVoyage) => Math.floor((v.tool_calls ?? 0) / LEG_STEPS);
	const fresh = log.filter((v) => endOf(v) > from && levelsOf(v) > 0);
	if (!fresh.length) return false;
	change((s) => {
		const style = styleFor(s, 'task');
		for (const v of fresh) for (let level = 0; level < levelsOf(v); level++) add(s, foeKey(style, foeAt(v.run ?? v.id, level)));
		atLeast(s, 'dex.at', Math.max(...fresh.map(endOf)));
	});
	return true;
}

export interface DexPage {
	style: BattleStyle;
	foes: Array<{ name: string; art: string; boss: boolean; times: number }>;
	met: number;
	/** all of them met; its coins not taken yet */
	full: boolean;
	due: boolean;
}
export function dexPage(s: OrbitSave, style: BattleStyle): DexPage {
	const foes = dexOf(style).map(({ name, art, boss, key }) => ({ name, art, boss, times: num(s, key) }));
	const met = foes.filter((foe) => foe.times > 0).length;
	const full = met === foes.length;
	return { style, foes, met, full, due: full && !s.own.includes(setKey(style)) };
}
/** Inside `change`. */
export function takeSet(s: OrbitSave, style: BattleStyle) {
	if (!dexPage(s, style).due) return;
	own(s, setKey(style));
	earn(s, SET_COINS);
}
