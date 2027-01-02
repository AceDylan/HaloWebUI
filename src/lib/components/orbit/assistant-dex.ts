/** Expert Pokedex & proficiency ranking for /workspace/models (专家图鉴与熟练度卡).
 * Purely deterministic rules driven by real usage stats + orbit blind-taste records. */
import type { AssistantUsageStat } from '$lib/apis/assistant-library';
import type { OrbitSave } from '$lib/apis/hermes';
import { earn, own } from './save';

export type DexRankKey = 'unlit' | 'novice' | 'adept' | 'vet' | 'ace';
export type DexFilter = 'all' | 'lit' | 'unlit' | 'ace' | 'dormant';

export interface DexRank {
	level: 0 | 1 | 2 | 3 | 4;
	key: DexRankKey;
	title: string;
	nextNeed: number | null;
}

export interface DormantInfo {
	dormant: boolean;
	days: number;
}

export interface DexSummary {
	total: number;
	lit: number;
	unlit: number;
	aces: number;
	dormant: number;
}

export interface DexMilestone {
	need: number;
	coins: number;
	id: string;
}

const DAY = 86400;
export const DORMANT_USED_DAYS = 45;
export const DORMANT_UNUSED_DAYS = 30;

export const DEX_MILESTONES: DexMilestone[] = [
	{ need: 3, coins: 40, id: 'dex.lit.3' },
	{ need: 10, coins: 100, id: 'dex.lit.10' },
	{ need: 20, coins: 200, id: 'dex.lit.20' },
	{ need: 30, coins: 400, id: 'dex.lit.30' }
];

export function rankOf(uses: number): DexRank {
	const n = Math.max(0, Math.floor(Number(uses) || 0));
	if (n === 0) return { level: 0, key: 'unlit', title: '待点亮', nextNeed: 1 };
	if (n < 3) return { level: 1, key: 'novice', title: '初识', nextNeed: 3 };
	if (n < 8) return { level: 2, key: 'adept', title: '熟手', nextNeed: 8 };
	if (n < 20) return { level: 3, key: 'vet', title: '得力', nextNeed: 20 };
	return { level: 4, key: 'ace', title: '王牌', nextNeed: null };
}

export function dormantOf(
	stat: AssistantUsageStat | undefined,
	createdAtSec: number | null | undefined,
	nowSec = Math.floor(Date.now() / 1000)
): DormantInfo {
	const total = stat?.total_uses ?? 0;
	if (total > 0 && stat?.last_used_at) {
		const days = Math.max(0, Math.floor((nowSec - stat.last_used_at) / DAY));
		return { dormant: days >= DORMANT_USED_DAYS, days };
	}
	if (total === 0 && createdAtSec && createdAtSec > 0) {
		const days = Math.max(0, Math.floor((nowSec - createdAtSec) / DAY));
		return { dormant: days >= DORMANT_UNUSED_DAYS, days };
	}
	return { dormant: false, days: 0 };
}

export interface ModelRowLike {
	id: string;
	name?: string | null;
	created_at?: number | null;
}

export function summarizeDex(
	rows: readonly ModelRowLike[],
	stats: Record<string, AssistantUsageStat>,
	nowSec = Math.floor(Date.now() / 1000)
): DexSummary {
	let lit = 0;
	let unlit = 0;
	let aces = 0;
	let dormant = 0;
	for (const row of rows) {
		const st = stats[row.id];
		const uses = st?.total_uses ?? 0;
		const rank = rankOf(uses);
		if (uses > 0) lit++;
		else unlit++;
		if (rank.key === 'ace' || rank.key === 'vet') aces++;
		if (dormantOf(st, row.created_at, nowSec).dormant) dormant++;
	}
	return { total: rows.length, lit, unlit, aces, dormant };
}

export function matchesDexFilter(
	filter: DexFilter,
	row: ModelRowLike,
	stats: Record<string, AssistantUsageStat>,
	nowSec = Math.floor(Date.now() / 1000)
): boolean {
	if (filter === 'all') return true;
	const st = stats[row.id];
	const uses = st?.total_uses ?? 0;
	const rank = rankOf(uses);
	if (filter === 'lit') return uses > 0;
	if (filter === 'unlit') return uses === 0;
	if (filter === 'ace') return rank.key === 'ace' || rank.key === 'vet';
	if (filter === 'dormant') return dormantOf(st, row.created_at, nowSec).dormant;
	return true;
}

/** Unclaimed lit-assistant milestones ready to collect once. */
export function claimableDexMilestones(save: OrbitSave, litCount: number): DexMilestone[] {
	return DEX_MILESTONES.filter((m) => litCount >= m.need && !save.own.includes(m.id));
}

/** To be used inside `change`: claim all unlocked milestones once and return earned coins. */
export function takeDexMilestones(save: OrbitSave, litCount: number): number {
	const ready = claimableDexMilestones(save, litCount);
	let coins = 0;
	for (const m of ready) {
		own(save, m.id);
		coins += m.coins;
	}
	if (coins) earn(save, coins);
	return coins;
}

export interface DexSpotlight<T extends ModelRowLike = ModelRowLike> {
	row: T;
	reason: 'unlit' | 'dormant';
	label: string;
}

/** Pick one unlit (preferred) or dormant assistant to spotlight for zero-LLM discovery. */
export function pickDexSpotlight<T extends ModelRowLike>(
	rows: readonly T[],
	stats: Record<string, AssistantUsageStat>,
	seed = 0,
	nowSec = Math.floor(Date.now() / 1000)
): DexSpotlight<T> | null {
	const unlit = rows.filter((r) => (stats[r.id]?.total_uses ?? 0) === 0);
	if (unlit.length) {
		const row = unlit[Math.abs(Math.floor(seed)) % unlit.length];
		return { row, reason: 'unlit', label: '待点亮新专家' };
	}
	const dormant = rows.filter((r) => dormantOf(stats[r.id], r.created_at, nowSec).dormant);
	if (dormant.length) {
		const row = dormant[Math.abs(Math.floor(seed)) % dormant.length];
		return { row, reason: 'dormant', label: '久未启用 · 唤醒试用' };
	}
	return null;
}
