/**
 * 自动分流 · 塔台预判与分流准度卡 (AutoTower):
 * While `/auto` or `AutoDispatchCard` is routing a request, lets the user tap a quick prediction
 * of which workbench (Hermes / 精答 / 讨论 / 协作) the tower will pick, reveals match accuracy once
 * dispatched, accepts a 1-tap fit/miss rating, and records long-term routing stats in `orbit_state`.
 *
 * Never blocks or changes a routing under way. 「该换方式」 afterwards names the right one: that is kept for
 * the next choices (backend `/auto/{id}/correct`), and the request is given to it at once.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { mark, marked, takePerk, TOWER_COINS } from './perk';
import { add, addToday, earn, num, prefer, today } from './save';
import { syncedRows } from './synced';

export type AutoTowerMode = 'hermes' | 'answer' | 'discuss' | 'team';
export type AutoTowerVerdict = 'fit' | 'miss';

export interface AutoTowerModeMeta {
	key: AutoTowerMode;
	label: string;
	short: string;
	icon: string;
	hint: string;
}

export const TOWER_MODES: AutoTowerModeMeta[] = [
	{ key: 'hermes', label: 'Hermes 动手', short: 'Hermes', icon: 'icon-rocket', hint: '看本机/查日志/改代码' },
	{ key: 'answer', label: '精答', short: '精答', icon: 'icon-orb', hint: '挑专家一次答透' },
	{ key: 'discuss', label: '讨论', short: '讨论', icon: 'icon-table', hint: '多模型交锋权衡' },
	{ key: 'team', label: '协作', short: '协作', icon: 'icon-sword', hint: '拆计划并行交付' }
];

export interface TowerStoredEntry {
	guess?: AutoTowerMode;
	verdict?: AutoTowerVerdict;
	settled?: boolean;
	updatedAt: number;
}

export interface TowerProfile {
	guesses: number;
	hits: number;
	hitRate: number;
	fit: number;
	miss: number;
	fitRate: number;
	/** how often it was right before and since the first correction; null: nothing rated then */
	before: number | null;
	since: number | null;
	taught: number;
	byMode: Array<{ mode: AutoTowerMode; label: string; count: number }>;
}

const STORAGE_KEY = 'halo.orbit.tower.v1';
const MAX_ENTRIES = 60;

export const isTowerMode = (v: unknown): v is AutoTowerMode =>
	v === 'hermes' || v === 'answer' || v === 'discuss' || v === 'team';

export const towerModeLabel = (mode: string | null | undefined): string =>
	TOWER_MODES.find((m) => m.key === mode)?.label ?? (mode || '工作台');

const { read: readStore, write: writeStore } = syncedRows<TowerStoredEntry>('play.tower', STORAGE_KEY, MAX_ENTRIES, (row) => row.updatedAt);

export function loadTowerEntry(routeId: string): TowerStoredEntry | null {
	if (!routeId) return null;
	return readStore()[routeId] ?? null;
}

export function saveTowerGuess(routeId: string, guess: AutoTowerMode): TowerStoredEntry {
	const map = readStore();
	const prev = map[routeId] ?? { updatedAt: 0 };
	const next: TowerStoredEntry = { ...prev, guess, updatedAt: Date.now() };
	map[routeId] = next;
	writeStore(map);
	return next;
}

export function saveTowerVerdict(routeId: string, verdict: AutoTowerVerdict): TowerStoredEntry {
	const map = readStore();
	const prev = map[routeId] ?? { updatedAt: 0 };
	const next: TowerStoredEntry = { ...prev, verdict, settled: true, updatedAt: Date.now() };
	map[routeId] = next;
	writeStore(map);
	return next;
}

export function markTowerSettled(routeId: string): TowerStoredEntry {
	const map = readStore();
	const prev = map[routeId] ?? { updatedAt: 0 };
	const next: TowerStoredEntry = { ...prev, settled: true, updatedAt: Date.now() };
	map[routeId] = next;
	writeStore(map);
	return next;
}

export function evaluateTowerGuess(guess: AutoTowerMode, actual: AutoTowerMode) {
	const matched = guess === actual;
	return {
		matched,
		headline: matched
			? `塔台默契命中！正是「${towerModeLabel(actual)}」`
			: `塔台改道：你猜「${towerModeLabel(guess)}」→ 实际派给「${towerModeLabel(actual)}」`
	};
}

export const TOWER_STREAK_TARGET = 3;
export const TOWER_STREAK_KEY = 'tw.streak3';
export const TOWER_STREAK_BONUS = 50;

export const towerStreakOf = (s: OrbitSave) => ({
	current: typeof s.pref?.['tw.run'] === 'number' ? Math.max(0, Math.floor(s.pref['tw.run'])) : 0,
	best: num(s, 'tw.best'),
	bonusDone: today(s, TOWER_STREAK_KEY) > 0
});

/** Settle a pre-dispatch guess once the actual mode lands (call inside `change`). */
export function settleTowerGuess(
	s: OrbitSave,
	routeId: string,
	guess: AutoTowerMode,
	actual: AutoTowerMode
): number {
	const already = marked(s, 'tower', routeId);
	let bonus = 0;
	if (!already) {
		add(s, 'tower.guess');
		if (guess === actual) {
			add(s, 'tower.hit');
			const nextRun = towerStreakOf(s).current + 1;
			prefer(s, 'tw.run', nextRun);
			const curBest = num(s, 'tw.best');
			if (nextRun > curBest) add(s, 'tw.best', nextRun - curBest);
			if (nextRun >= TOWER_STREAK_TARGET && today(s, TOWER_STREAK_KEY) === 0) {
				addToday(s, TOWER_STREAK_KEY);
				earn(s, TOWER_STREAK_BONUS);
				bonus = TOWER_STREAK_BONUS;
			}
		} else {
			prefer(s, 'tw.run', 0);
		}
		add(s, `tower.m.${actual}`);
	}
	return takePerk(s, 'tower', routeId, TOWER_COINS) + bonus;
}

/** Unified atomic feedback recorder that returns newly earned coins (0 if already earned via guess). */
export function submitTowerFeedback(
	s: OrbitSave,
	routeId: string,
	verdict: AutoTowerVerdict,
	actual: AutoTowerMode
): number {
	if (marked(s, 'tower-fb', routeId)) return 0;
	mark(s, 'tower-fb', routeId);
	add(s, verdict === 'fit' ? 'tower.fit' : 'tower.miss');
	if (num(s, 'tower.taught')) add(s, verdict === 'fit' ? 'tower.fit2' : 'tower.miss2');
	if (!marked(s, 'tower', routeId)) {
		add(s, `tower.m.${actual}`);
	}
	return takePerk(s, 'tower', routeId, TOWER_COINS);
}

export function towerProfileOf(s: OrbitSave): TowerProfile {
	const guesses = num(s, 'tower.guess');
	const hits = num(s, 'tower.hit');
	const fit = num(s, 'tower.fit');
	const miss = num(s, 'tower.miss');
	const rated = fit + miss;
	const [fit2, rated2] = [num(s, 'tower.fit2'), num(s, 'tower.fit2') + num(s, 'tower.miss2')];
	const rate = (part: number, all: number) => (all > 0 ? Math.round((part / all) * 100) : null);
	const byMode = TOWER_MODES.map((m) => ({
		mode: m.key,
		label: m.label,
		count: num(s, `tower.m.${m.key}`)
	})).sort((a, b) => b.count - a.count);
	return {
		guesses,
		hits,
		hitRate: guesses ? Math.round((hits / guesses) * 100) : 0,
		fit,
		miss,
		fitRate: rated ? Math.round((fit / rated) * 100) : 0,
		before: rate(fit - fit2, rated - rated2),
		since: rate(fit2, rated2),
		taught: num(s, 'tower.taught'),
		byMode
	};
}
