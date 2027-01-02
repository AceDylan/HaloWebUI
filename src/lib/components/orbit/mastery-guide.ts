/**
 * 舰长手册：结合 HaloWebUI 今日真活联动脉冲与各玩法专精距升级进度，推荐今天最划算去玩的 2 个房间。
 * 纯函数模块（无 DOM）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { MASTER_MOST, standingOf, tracks, type Standing, type Track } from './mastery';
import type { WorkPulseItem } from './work-pulse';

export interface MasteryPick {
	track: Track;
	standing: Standing;
	pulse: WorkPulseItem | null;
	pct: number;
	reason: string;
}

export function recommendedTracksOf(
	s: OrbitSave,
	pulses: readonly WorkPulseItem[],
	limit = 2
): MasteryPick[] {
	const pulseByPlace = new Map(pulses.map((p) => [p.place, p]));
	const candidates = tracks
		.map((track) => {
			const standing = standingOf(s, track);
			const pulse = pulseByPlace.get(track.place) ?? null;
			const pct = standing.need > 0 ? Math.min(99, Math.round((standing.into / standing.need) * 100)) : 100;
			const score =
				(pulse ? 60 : 0) +
				(standing.level < MASTER_MOST ? pct * 0.45 : -20) +
				(standing.level <= 5 ? 8 : 0);
			const reason = pulse
				? `今日真活点亮「${pulse.label}」${standing.need ? ` · 升级进度 ${pct}%` : ''}`
				: standing.need
					? `距 Lv.${standing.level + 1} 已完成 ${pct}%`
					: '已满级，刷周悬赏更稳';
			return { track, standing, pulse, pct, reason, score };
		})
		.sort((a, b) => b.score - a.score || b.pct - a.pct);

	return candidates.slice(0, limit).map(({ track, standing, pulse, pct, reason }) => ({
		track,
		standing,
		pulse,
		pct,
		reason
	}));
}
