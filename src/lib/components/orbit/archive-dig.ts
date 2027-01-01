/**
 * 尘封星库考古台 (ArchiveDig — Batch 8):
 * Turns `ArchivedChatsModal.svelte` into a spacecraft archive excavation bar:
 * shows archive scale & year span and lets the user randomly unearth a buried conversation
 * to revisit or explicitly restore (never auto-unarchives or deletes).
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { DIGCHAT_COINS, marked, takePerk } from './perk';
import { add, num } from './save';

export interface ArchivedChatLike {
	id: string;
	title?: string | null;
	created_at?: number | null;
}

export interface ArchivePageSummary {
	pageCount: number;
	totalCount: number;
	rankLabel: string;
	spanLabel: string;
}

export function analyzeArchivePage(
	chats: readonly ArchivedChatLike[],
	totalCount: number
): ArchivePageSummary {
	const list = Array.isArray(chats) ? chats : [];
	const total = Math.max(list.length, Math.round(Number(totalCount) || 0));
	const rankLabel =
		total >= 800
			? '传奇深空星库'
			: total >= 200
				? '丰厚档案星库'
				: total >= 50
					? '常规资料星库'
					: '初建星库';

	const years = list
		.map((c) => {
			const ts = Number(c.created_at || 0);
			return ts > 0 ? new Date(ts * 1000).getFullYear() : 0;
		})
		.filter((y) => y >= 2020 && y <= 2100);

	let spanLabel = '历史档案';
	if (years.length) {
		const minY = Math.min(...years);
		const maxY = Math.max(...years);
		spanLabel = minY === maxY ? `${minY} 年归档` : `${minY}–${maxY} 年归档`;
	}

	return {
		pageCount: list.length,
		totalCount: total,
		rankLabel,
		spanLabel
	};
}

export function pickRelicChat<T extends ArchivedChatLike>(
	chats: readonly T[],
	excludeId = '',
	seed = Math.random()
): T | null {
	if (!chats.length) return null;
	const pool = chats.length > 1 && excludeId ? chats.filter((c) => c.id !== excludeId) : chats;
	const idx = Math.floor(Math.abs(seed) * pool.length) % pool.length;
	return pool[idx] ?? pool[0] ?? null;
}

export const archiveDigRewarded = (s: OrbitSave, chatKey: string) => marked(s, 'digchat', chatKey);

export function claimArchiveDigReward(
	s: OrbitSave,
	chatKey: string,
	recalled: boolean
): number {
	if (!chatKey) return 0;
	const fresh = !marked(s, 'digchat', chatKey);
	const paid = takePerk(s, 'digchat', chatKey, DIGCHAT_COINS);
	if (fresh && recalled) {
		add(s, 'digchat.recalled', 1);
	}
	return paid;
}

export function archiveDigStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.digchat'),
		recalled: num(s, 'digchat.recalled')
	};
}
