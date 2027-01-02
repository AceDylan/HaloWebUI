/**
 * 星港维修工坊 (ToolboxCraft — Batch 7):
 * Connects `/workspace/toolbox`'s 12 local browser tools into a spacecraft workshop codex: a badge
 * lights when something was really taken out of its tool (saved, copied, sent on), `ImageCompress`
 * byte savings become recovered fuel, and three tools in a row with the same files make a line that
 * can be kept and followed again.
 */
import { writable } from 'svelte/store';
import type { OrbitSave } from '$lib/apis/hermes';
import { TOOLS } from '$lib/utils/toolbox/tools';
import { CRAFT_COINS, marked, takePerk } from './perk';
import { add, docOf, earn, num, own, write } from './save';

export interface CompressBatchSignal {
	batchKey: string;
	count: number;
	beforeBytes: number;
	afterBytes: number;
	savedBytes: number;
	savedPct: number;
}

export interface CompressSummary {
	savedBytes: number;
	savedPct: number;
	optimal: boolean;
	rankLabel: string;
	fuelNote: string;
}

export const TOOL_KEYS = TOOLS.map((t) => t.key);
const VALID_TOOL_SET = new Set<string>(TOOL_KEYS);

/** In-memory signal updated by `ImageCompress.svelte` when a batch finishes (zero network). */
export const latestCompressSignal = writable<CompressBatchSignal | null>(null);

export function publishCompressBatch(
	count: number,
	beforeBytes: number,
	afterBytes: number
): CompressBatchSignal | null {
	if (count <= 0 || beforeBytes <= 0 || afterBytes <= 0) {
		latestCompressSignal.set(null);
		return null;
	}
	const savedBytes = Math.max(0, beforeBytes - afterBytes);
	const savedPct = beforeBytes > 0 ? Math.max(0, Math.round((savedBytes / beforeBytes) * 100)) : 0;
	const signal: CompressBatchSignal = {
		batchKey: `img-${count}-${beforeBytes}-${afterBytes}`,
		count,
		beforeBytes,
		afterBytes,
		savedBytes,
		savedPct
	};
	latestCompressSignal.set(signal);
	return signal;
}

export function summarizeCompression(beforeBytes: number, afterBytes: number): CompressSummary {
	if (beforeBytes <= 0 || afterBytes <= 0) {
		return {
			savedBytes: 0,
			savedPct: 0,
			optimal: true,
			rankLabel: '待加工',
			fuelNote: '拖入图片后自动测算减重燃料'
		};
	}
	if (afterBytes >= beforeBytes) {
		return {
			savedBytes: 0,
			savedPct: 0,
			optimal: true,
			rankLabel: '原图已最优',
			fuelNote: '原图体积已很紧凑，本次不计减重（保留原图更划算）'
		};
	}
	const savedBytes = beforeBytes - afterBytes;
	const savedPct = Math.round((savedBytes / beforeBytes) * 100);
	const rankLabel =
		savedPct >= 60 ? '超轻量化大师' : savedPct >= 35 ? '高效减重' : '轻盈瘦身';
	const kb = Math.max(1, Math.round(savedBytes / 1024));
	const sizeText = kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
	return {
		savedBytes,
		savedPct,
		optimal: false,
		rankLabel,
		fuelNote: `本批省下 ${sizeText}（瘦身 ${savedPct}%），等效回收货舱载荷`
	};
}

export function usedToolKeys(s: OrbitSave): string[] {
	const own = Array.isArray(s?.own) ? s.own : [];
	return own
		.filter((k) => typeof k === 'string' && k.startsWith('tb.'))
		.map((k) => k.slice(3))
		.filter((k) => VALID_TOOL_SET.has(k));
}

export function markToolUsed(s: OrbitSave, toolKey: string): boolean {
	if (!VALID_TOOL_SET.has(toolKey)) return false;
	const tag = `tb.${toolKey}`;
	if (!Array.isArray(s.own)) s.own = [];
	if (s.own.includes(tag)) return false;
	s.own.push(tag);
	return true;
}

export const craftRewarded = (s: OrbitSave, runKey: string) => marked(s, 'craft', runKey);

export function claimCraftReward(
	s: OrbitSave,
	runKey: string,
	toolKey: string,
	savedBytes = 0,
	savedPct = 0
): number {
	if (!runKey || !VALID_TOOL_SET.has(toolKey)) return 0;
	markToolUsed(s, toolKey);
	const fresh = !marked(s, 'craft', runKey);
	const paid = takePerk(s, 'craft', runKey, CRAFT_COINS);
	if (fresh) {
		const savedKb = savedBytes > 0 ? Math.max(1, Math.round(savedBytes / 1024)) : 0;
		if (savedKb > 0) add(s, 'craft.saved_kb', savedKb);
		const pct = Math.max(0, Math.min(99, Math.round(savedPct || 0)));
		if (pct > num(s, 'craft.best_pct')) {
			s.n['craft.best_pct'] = pct;
		}
	}
	return paid;
}

export function craftStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.craft'),
		toolsLit: usedToolKeys(s).length,
		totalTools: TOOL_KEYS.length,
		savedKb: num(s, 'craft.saved_kb'),
		bestPct: num(s, 'craft.best_pct')
	};
}

// ---- 流水线 ----
export const LINE_LEAST = 3;
export const LINES_MOST = 6;
const LINES_DOC = 'toolbox.lines';
export const nameOfLine = (line: readonly string[]) => line.map((key) => TOOLS.find((tool) => tool.key === key)?.label ?? key).join(' → ');
export function linesOf(s: OrbitSave): string[][] {
	try {
		const found = JSON.parse(docOf(s, LINES_DOC) || '[]');
		return (Array.isArray(found) ? found : []).filter((line) => Array.isArray(line) && line.length >= LINE_LEAST && line.every((key) => VALID_TOOL_SET.has(key)));
	} catch {
		return [];
	}
}
const same = (a: readonly string[], b: readonly string[]) => a.join() === b.join();
export const hasLine = (s: OrbitSave, line: readonly string[]) => linesOf(s).some((one) => same(one, line));
/** Both to be used inside `change`. The newest first; the oldest goes when there are too many. */
export const keepLine = (s: OrbitSave, line: readonly string[]) =>
	write(s, LINES_DOC, JSON.stringify([[...line], ...linesOf(s).filter((one) => !same(one, line))].slice(0, LINES_MOST)));
export const dropLine = (s: OrbitSave, line: readonly string[]) => write(s, LINES_DOC, JSON.stringify(linesOf(s).filter((one) => !same(one, line))));

// ---- 工具图鉴里程碑 ----
export interface CraftMilestone {
	id: string;
	key: string;
	name: string;
	need: number;
	coins: number;
	candy: number;
	shards: number;
}

export const CRAFT_MILESTONES: readonly CraftMilestone[] = [
	{ id: 'm4', key: 'tc.m4', name: '见习工匠', need: 4, coins: 120, candy: 0, shards: 4 },
	{ id: 'm8', key: 'tc.m8', name: '熟练技师', need: 8, coins: 260, candy: 1, shards: 8 },
	{ id: 'm12', key: 'tc.m12', name: '全能总工', need: 12, coins: 500, candy: 2, shards: 15 }
];

export function craftMilestonesOf(s: OrbitSave, litCount: number) {
	return CRAFT_MILESTONES.map((milestone) => ({
		milestone,
		done: litCount >= milestone.need,
		claimed: Array.isArray(s.own) && s.own.includes(milestone.key)
	}));
}

/** To be called inside `change`. Pays a tool-codex milestone once. */
export function claimCraftMilestone(s: OrbitSave, milestone: CraftMilestone, litCount: number): boolean {
	if (litCount < milestone.need) return false;
	if (Array.isArray(s.own) && s.own.includes(milestone.key)) return false;
	own(s, milestone.key);
	earn(s, milestone.coins);
	if (milestone.candy) add(s, 'candy.in', milestone.candy);
	if (milestone.shards) add(s, 'shard.in', milestone.shards);
	return true;
}
