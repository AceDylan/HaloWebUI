/**
 * 驾驶员宿舍：家具温馨主题（联动全港收益）、今日劳模双倍心意回礼，以及好感里程碑茶话会。
 * 纯函数与数据表（无 DOM），完全复用既有 9 件家具与好感存档键。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { crewOf, type CrewNow } from './crew-live';
import { heroes } from './heroes';
import { add, earn, own } from './save';

export interface DormTheme {
	id: string;
	name: string;
	/** specific furniture ids required (empty when using minCount) */
	need: string[];
	minCount?: number;
	pct: number;
	note: string;
}

const FURNITURE_NAMES: Record<string, string> = {
	rug: '月亮地毯',
	bed: '星星软床',
	desk: '工作台',
	shelf: '大书架',
	plant: '龟背竹',
	cat: '猫爬架',
	moon: '月牙灯',
	bag: '懒人沙发',
	tank: '小鱼缸'
};

export const DORM_THEMES: readonly DormTheme[] = [
	{ id: 'cozy_sleep', name: '星空好梦角', need: ['bed', 'moon', 'rug'], pct: 3, note: '星星软床 + 月牙灯 + 月亮地毯' },
	{ id: 'study_nook', name: '深夜书房', need: ['desk', 'shelf', 'plant'], pct: 3, note: '工作台 + 大书架 + 龟背竹' },
	{ id: 'pet_paradise', name: '毛孩乐园', need: ['cat', 'bag', 'tank'], pct: 4, note: '猫爬架 + 懒人沙发 + 小鱼缸' },
	{ id: 'dream_loft', name: '满屋星辉', need: [], minCount: 7, pct: 4, note: '宿舍摆满至少 7 件家具' }
];

export const DORM_THEME_CAP = 14;

export interface DormThemeStatus {
	active: DormTheme[];
	pct: number;
	next: { theme: DormTheme; missing: string[] } | null;
}

export function ownedFurnitureIds(s: OrbitSave): Set<string> {
	const out = new Set<string>();
	for (const id of s.own) {
		if (id.startsWith('room.')) out.add(id.slice(5));
	}
	return out;
}

export function dormThemeBonusOf(s: OrbitSave): DormThemeStatus {
	const owned = ownedFurnitureIds(s);
	const active: DormTheme[] = [];
	let next: DormThemeStatus['next'] = null;
	for (const theme of DORM_THEMES) {
		if (theme.minCount) {
			if (owned.size >= theme.minCount) {
				active.push(theme);
			} else if (!next) {
				next = { theme, missing: [`再摆 ${theme.minCount - owned.size} 件家具`] };
			}
			continue;
		}
		const missing = theme.need.filter((id) => !owned.has(id));
		if (!missing.length) {
			active.push(theme);
		} else if (!next || missing.length < next.missing.length) {
			next = { theme, missing: missing.map((id) => FURNITURE_NAMES[id] ?? id) };
		}
	}
	const pct = Math.min(
		DORM_THEME_CAP,
		active.reduce((sum, t) => sum + t.pct, 0)
	);
	return { active, pct, next };
}

// ---- 今日劳模双倍心意回礼 ----
export const LABOR_GIFT_COINS = 25;
export const LABOR_GIFT_SHARDS = 1;

export function isWorkingPilot(roster: readonly CrewNow[], who: number): boolean {
	const hero = heroes[who];
	if (!hero) return false;
	const one = crewOf(hero.id, roster);
	return Boolean(one && (one.out > 0 || one.tasks.today > 0 || one.calls.today.n > 0));
}

// ---- 好感里程碑茶话会 ----
export interface DormTea {
	at: number;
	key: string;
	name: string;
	coins: number;
	candy: number;
	shards: number;
}

export const DORM_TEAS: readonly DormTea[] = [
	{ at: 3, key: 'dorm.tea.3', name: '茶话会 · 初识', coins: 150, candy: 1, shards: 0 },
	{ at: 6, key: 'dorm.tea.6', name: '茶话会 · 默契', coins: 300, candy: 1, shards: 5 },
	{ at: 10, key: 'dorm.tea.10', name: '茶话会 · 挚友', coins: 500, candy: 2, shards: 10 },
	{ at: 15, key: 'dorm.tea.15', name: '茶话会 · 同舟', coins: 800, candy: 3, shards: 15 }
];

export const dormTeasWaiting = (s: OrbitSave, totalHearts: number): DormTea[] =>
	DORM_TEAS.filter((t) => totalHearts >= t.at && !s.own.includes(t.key));

export const nextDormTea = (s: OrbitSave): DormTea | null =>
	DORM_TEAS.find((t) => !s.own.includes(t.key)) ?? null;

/** To be called inside `change`. Returns true if newly claimed. */
export function claimDormTea(s: OrbitSave, tea: DormTea, totalHearts: number): boolean {
	if (totalHearts < tea.at || s.own.includes(tea.key)) return false;
	own(s, tea.key);
	earn(s, tea.coins);
	if (tea.candy) add(s, 'candy.in', tea.candy);
	if (tea.shards) add(s, 'shard.in', tea.shards);
	return true;
}
