/**
 * 视频找茬审片：鹰眼同步率评级与个人历史常揪问题 Top 2 摘要。
 * 纯函数模块（无 DOM）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { REASONS, type Hunt } from '$lib/utils/video-hunt';
import { num } from './save';

export interface HuntGrade {
	grade: 'S' | 'A' | 'B';
	syncPct: number;
	ownCount: number;
	label: string;
}

export function huntSummaryOf(hunt: Hunt): HuntGrade {
	const aiTotal = hunt.both.length + hunt.theirs.length;
	const syncPct = aiTotal ? Math.round((hunt.both.length / aiTotal) * 100) : hunt.mine.length ? 100 : 0;
	const ownCount = hunt.mine.length;
	if ((aiTotal > 0 && syncPct >= 75) || (hunt.both.length >= 2 && ownCount >= 1)) {
		return { grade: 'S', syncPct, ownCount, label: '火眼金睛' };
	}
	if (hunt.both.length >= 1 || ownCount >= 2) {
		return { grade: 'A', syncPct, ownCount, label: '敏锐审片员' };
	}
	return { grade: 'B', syncPct, ownCount, label: '稳健复核' };
}

export interface HuntHabit {
	key: string;
	label: string;
	often: string;
	count: number;
}

/** Read user's top recurring video issue tags from existing `why.<key>` counters. */
export function topHuntHabitsOf(s: OrbitSave, limit = 2): HuntHabit[] {
	return REASONS.map((r) => ({
		key: r.key,
		label: r.label,
		often: r.often,
		count: num(s, `why.${r.key}`)
	}))
		.filter((row) => row.count > 0)
		.sort((a, b) => b.count - a.count)
		.slice(0, limit);
}
