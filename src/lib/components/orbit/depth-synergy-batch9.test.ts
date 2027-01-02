import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));

import {
	claimMissionStreakMilestone,
	MISSION_STREAK_MILESTONES,
	missionStreakMilestonesOf
} from './mission-streak';
import { addToday, coinsOf, emptySave, own, stockOf } from './save';
import {
	claimTakeoutMilestone,
	TAKEOUT_MILESTONES,
	takeoutMilestonesOf,
	takeoutStreakBoostOf
} from './takeout-data';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

describe('星港第九批深化：存档键、连签里程碑与外卖特产图鉴里程碑', () => {
	it('validates Batch 9 save keys and pays mission streak milestones once', () => {
		const keys = [...MISSION_STREAK_MILESTONES.map((m) => m.key), ...TAKEOUT_MILESTONES.map((m) => m.key)];
		for (const k of keys) expect(KEY_RE.test(k), k).toBe(true);

		const s = emptySave();
		const d3 = MISSION_STREAK_MILESTONES[0];
		expect(claimMissionStreakMilestone(s, d3, 2)).toBe(false);
		expect(missionStreakMilestonesOf(s, 3)[0]).toMatchObject({ done: true, claimed: false });
		expect(claimMissionStreakMilestone(s, d3, 3)).toBe(true);
		expect(claimMissionStreakMilestone(s, d3, 3)).toBe(false);
		expect(coinsOf(s)).toBe(d3.coins);
		expect(stockOf(s, 'candy')).toBe(d3.candy);
		expect(stockOf(s, 'shard')).toBe(d3.shards);
	});

	it('unlocks takeout specialty milestones and reports daily streak boost percentage', () => {
		const s = emptySave();
		expect(takeoutStreakBoostOf(s)).toEqual({ deliveries: 0, pct: 0 });
		addToday(s, 'takeout');
		addToday(s, 'takeout');
		expect(takeoutStreakBoostOf(s)).toEqual({ deliveries: 2, pct: 20 });
		addToday(s, 'takeout');
		addToday(s, 'takeout');
		expect(takeoutStreakBoostOf(s)).toEqual({ deliveries: 4, pct: 30 });

		const m4 = TAKEOUT_MILESTONES[0];
		expect(claimTakeoutMilestone(s, m4)).toBe(false);
		for (let i = 0; i < 4; i++) own(s, `tk.sp.${i}`);
		expect(takeoutMilestonesOf(s)[0]).toMatchObject({ count: 4, done: true, claimed: false });
		expect(claimTakeoutMilestone(s, m4)).toBe(true);
		expect(claimTakeoutMilestone(s, m4)).toBe(false);
		expect(coinsOf(s)).toBe(m4.coins);
		expect(stockOf(s, 'candy')).toBe(m4.candy);
		expect(stockOf(s, 'shard')).toBe(m4.shards);
	});
});
