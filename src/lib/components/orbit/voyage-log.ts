/**
 * 航线黑匣子 (VoyageLog — Batch 7):
 * Turns `ConversationDirectory.svelte` ("对话目录") into a rapid flight-recorder dashboard:
 * summarizes turns, reports, bookmarks and word volume, surfaces up to 3 high-signal waypoints
 * (latest report, densest code answer, longest deep reply) for 1-tap jump, and rewards archiving
 * or navigating long chats with a daily-capped logbook perk.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { LOGBOOK_COINS, marked, takePerk } from './perk';
import { add, num } from './save';

export interface VoyageRowLike {
	id: string;
	role: string;
	text: string;
	kept?: boolean;
	selectable?: boolean;
	report?: string | null;
	/** What the report says first, without its heading. */
	preview?: string | null;
}

export interface VoyageWaypoint {
	id: string;
	kind: 'report' | 'code' | 'deep';
	badge: string;
	preview: string;
	chars: number;
}

export interface VoyageLogSummary {
	eligible: boolean;
	total: number;
	userCount: number;
	assistantCount: number;
	reportCount: number;
	keptCount: number;
	totalChars: number;
	waypoints: VoyageWaypoint[];
}

function compactPreview(text: string, max = 32): string {
	const clean = (text || '').replace(/```[\s\S]*?```/g, ' [代码] ').replace(/\s+/g, ' ').trim();
	return clean.length > max ? `${clean.slice(0, max)}…` : clean || '（空内容）';
}

/** 「⏹️ 已先停下…」「🚀 已派…」: the app's word on a handover, not a reply. */
const RELAY_RE = /^\s*(?:⏹|🚀|📤|⏳|▶|⏸)\uFE0F?\s*已/u;

function fenceCount(text: string): number {
	const matches = (text || '').match(/```/g);
	return matches ? Math.floor(matches.length / 2) : 0;
}

export function analyzeVoyageRows(rows: readonly VoyageRowLike[]): VoyageLogSummary {
	const list = Array.isArray(rows) ? rows : [];
	let userCount = 0;
	let assistantCount = 0;
	let reportCount = 0;
	let keptCount = 0;
	let totalChars = 0;

	let latestReport: VoyageRowLike | null = null;
	let bestCode: { row: VoyageRowLike; blocks: number } | null = null;
	let deepestReply: VoyageRowLike | null = null;

	for (const row of list) {
		const text = String(row.text || '');
		totalChars += text.length;
		if (row.kept) keptCount += 1;
		if (row.report) {
			reportCount += 1;
			latestReport = row;
		} else if (row.role === 'user') {
			userCount += 1;
		} else {
			assistantCount += 1;
			const blocks = fenceCount(text);
			if (blocks >= 1 && (!bestCode || blocks > bestCode.blocks || (blocks === bestCode.blocks && text.length > bestCode.row.text.length))) {
				bestCode = { row, blocks };
			}
			if (text.length >= 120 && !RELAY_RE.test(text) && (!deepestReply || text.length > deepestReply.text.length)) {
				deepestReply = row;
			}
		}
	}

	const waypoints: VoyageWaypoint[] = [];
	const seenIds = new Set<string>();

	if (latestReport && !seenIds.has(latestReport.id)) {
		seenIds.add(latestReport.id);
		waypoints.push({
			id: latestReport.id,
			kind: 'report',
			badge: '最新报告',
			preview: compactPreview(latestReport.preview || latestReport.report || latestReport.text),
			chars: latestReport.text.length
		});
	}
	if (bestCode && !seenIds.has(bestCode.row.id)) {
		seenIds.add(bestCode.row.id);
		waypoints.push({
			id: bestCode.row.id,
			kind: 'code',
			badge: `代码密集 (${bestCode.blocks} 段)`,
			preview: compactPreview(bestCode.row.text),
			chars: bestCode.row.text.length
		});
	}
	if (deepestReply && !seenIds.has(deepestReply.id)) {
		seenIds.add(deepestReply.id);
		waypoints.push({
			id: deepestReply.id,
			kind: 'deep',
			badge: '最长深答',
			preview: compactPreview(deepestReply.text),
			chars: deepestReply.text.length
		});
	}

	return {
		eligible: list.length >= 2,
		total: list.length,
		userCount,
		assistantCount,
		reportCount,
		keptCount,
		totalChars,
		waypoints
	};
}

export const logbookRewarded = (s: OrbitSave, chatKey: string) => marked(s, 'logbook', chatKey);

export function claimLogbookReward(
	s: OrbitSave,
	chatKey: string,
	jumpedCount: number,
	excerpted: boolean
): number {
	if (!chatKey) return 0;
	const fresh = !marked(s, 'logbook', chatKey);
	const paid = takePerk(s, 'logbook', chatKey, LOGBOOK_COINS);
	if (fresh) {
		add(s, 'logbook.jumps', Math.max(1, Math.round(jumpedCount || 1)));
		if (excerpted) add(s, 'logbook.excerpts', 1);
	}
	return paid;
}

export function logbookStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.logbook'),
		jumps: num(s, 'logbook.jumps'),
		excerpts: num(s, 'logbook.excerpts')
	};
}
