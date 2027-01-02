import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));
vi.mock('$lib/apis/retrieval', () => ({ queryCollection: vi.fn() }));

import { dayLogStreakOf, selectDayLogIds, summarizeDayLog } from './daylog-summary';
import { mineGradeOf, suggestDrillQuestions } from './knowledge-drill';
import {
	claimMemoryClearBonus,
	MEMORY_CLEAR_COINS,
	MEMORY_CLEAR_KEY,
	memoryHealthOf
} from './memory-sort';
import {
	bestStreakOf,
	PMATCH_STREAK_COINS,
	PMATCH_STREAK_KEY,
	PMATCH_STREAK_SHARDS,
	recordMatchStreak,
	streakChallengeDone
} from './prompt-match';
import { dayKey } from './rand';
import { add, coinsOf, emptySave, stockOf } from './save';
import type { Week } from './weeks';
import {
	claimSeasonMilestone,
	SEASON_MILESTONES,
	seasonMilestonesOf,
	seasonSummaryOf,
	takeAllWaitingWeeks
} from './weeks-season';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

describe('星港第五批深化：存档键与每周颁奖赛季总榜', () => {
	const mkWeek = (key: string, by: [number, number, number], records: string[] = []): Week => {
		const total = by[0] + by[1] + by[2];
		const order = [0, 1, 2].sort((a, b) => by[b] - by[a] || a - b);
		return {
			key,
			dates: key,
			total,
			by,
			hours: 2.5,
			order,
			awards: [
				{ id: 'far', name: '远航奖', text: '' },
				{ id: 'quick', name: '快手奖', text: '' },
				{ id: 'steady', name: '全勤奖', text: '' }
			],
			records,
			change: null
		};
	};

	it('validates all Batch 5 save keys and computes season summary, milestones, and batch claim', () => {
		const keys = [...SEASON_MILESTONES.map((m) => m.key), MEMORY_CLEAR_KEY, PMATCH_STREAK_KEY, 'pm.best'];
		for (const k of keys) expect(KEY_RE.test(k), k).toBe(true);

		const weeks: Week[] = [
			mkWeek('2026-12-21', [4, 2, 1], ['一周 7 件']),
			mkWeek('2026-12-28', [2, 5, 1], ['一趟最久', '一天最多']),
			mkWeek('2027-01-04', [3, 1, 0]),
			mkWeek('2027-01-11', [1, 2, 6])
		];
		const sum = seasonSummaryOf(weeks);
		expect(sum).toMatchObject({
			activeWeeks: 4,
			totalTasks: 28,
			totalHours: 10,
			totalRecords: 3,
			activeStreak: 4,
			crowns: [2, 1, 1]
		});

		const s = emptySave();
		const ms = seasonMilestonesOf(s, sum);
		expect(ms.find((m) => m.milestone.id === 'w4')?.done).toBe(true);
		expect(ms.find((m) => m.milestone.id === 'r3')?.done).toBe(true);
		expect(ms.find((m) => m.milestone.id === 'w8')?.done).toBe(false);

		const w4 = SEASON_MILESTONES.find((m) => m.id === 'w4')!;
		expect(claimSeasonMilestone(s, w4, sum)).toBe(true);
		expect(claimSeasonMilestone(s, w4, sum)).toBe(false);
		expect(coinsOf(s)).toBe(w4.coins);
		expect(stockOf(s, 'candy')).toBe(w4.candy);
		expect(stockOf(s, 'shard')).toBe(w4.shards);

		const beforeCoins = coinsOf(s);
		const batch = takeAllWaitingWeeks(s, weeks);
		expect(batch.count).toBe(4);
		expect(batch.candy).toBe(2);
		expect(coinsOf(s)).toBe(beforeCoins + batch.coins);
		expect(takeAllWaitingWeeks(s, weeks).count).toBe(0);
	});
});

describe('记忆盘点：健康体检与每日积压清零奖', () => {
	it('evaluates freshness + pinned quota and pays daily clear bonus once', () => {
		const s = emptySave();
		add(s, 'mem.kept', 9);
		add(s, 'mem.old', 3);
		const list = [
			{ id: '1', content: 'a', pinned: true },
			{ id: '2', content: 'b' },
			{ id: '3', content: 'c' },
			{ id: '4', content: 'd' }
		];
		expect(memoryHealthOf(list, 0, s)).toMatchObject({ total: 4, pinned: 1, freshPct: 100, status: 'clean' });
		expect(memoryHealthOf(list, 2, s)).toMatchObject({ freshPct: 50, status: 'dusty' });

		expect(claimMemoryClearBonus(s)).toBe(MEMORY_CLEAR_COINS);
		expect(claimMemoryClearBonus(s)).toBe(0);
		expect(coinsOf(s)).toBe(MEMORY_CLEAR_COINS);
	});
});

describe('知识库探矿：覆盖率评级与零模型推荐问句', () => {
	it('grades mine coverage + hit rate and suggests untouched files first without game jargon in plain mode', () => {
		const files = [
			{ id: 'f1', name: '2026-12-01_保修条款.pdf' },
			{ id: 'f2', name: '部署排查手册.md' },
			{ id: 'f3', name: '报销规范.docx' }
		];
		const map = { asked: 4, hits: { f1: 3, f2: 0, f3: 0 }, empty: ['未命中1'] };
		const gGame = mineGradeOf(map, files, true);
		const gPlain = mineGradeOf(map, files, false);
		expect(gGame.hitRate).toBe(75);
		expect(gGame.fileCoverage).toBe(33);
		expect(gPlain.note).not.toMatch(/星币|空矿|矿图/);

		const qs = suggestDrillQuestions(files, map, 3);
		expect(qs).toHaveLength(3);
		expect(qs[0].fileId).toBe('f2');
		expect(qs[1].fileId).toBe('f3');
		expect(qs[2].fileId).toBe('f1');
		expect(qs[2].question).toContain('保修条款');
	});
});

describe('今日航线：一键筛亮、汇总统计与连续天数', () => {
	it('summarizes chosen items, picks focus tasks (>=10m), and counts consecutive daylog streak', () => {
		const things = [
			{ id: 't1', title: '重构路由', at: 100, minutes: 25, by: 'Claude', href: '' },
			{ id: 't2', title: '改一行文案', at: 200, minutes: 3, by: 'Codex', href: '' },
			{ id: 't3', title: '修样式', at: 300, minutes: 14, by: 'Claude', href: '' }
		];
		const focus = selectDayLogIds(things, 'focus');
		expect([...focus]).toEqual(['t1', 't3']);
		expect([...selectDayLogIds(things, 'all')]).toEqual(['t1', 't2', 't3']);
		expect([...selectDayLogIds(things, 'clear')]).toEqual([]);

		const sum = summarizeDayLog(things.filter((t) => focus.has(t.id)));
		expect(sum).toEqual({ count: 2, minutes: 39, byKind: [{ by: 'Claude', count: 2 }] });

		const s = emptySave();
		const now = new Date('2027-01-02T12:00:00+08:00');
		s.day[dayKey(0, now)] = { daylog: 1 };
		s.day[dayKey(-1, now)] = { daylog: 1 };
		s.day[dayKey(-2, now)] = { daylog: 1 };
		s.day[dayKey(-5, now)] = { daylog: 1 };
		expect(dayLogStreakOf(s, now)).toEqual({ streak: 3, days: 4 });
	});
});

describe('图词连连看：持久化最高连胜与每日 3 连冲刺奖', () => {
	it('persists high-water best streak and pays daily 3-streak challenge reward once', () => {
		const s = emptySave();
		expect(bestStreakOf(s)).toBe(0);
		expect(streakChallengeDone(s)).toBe(false);

		const r1 = recordMatchStreak(s, 2);
		expect(r1).toEqual({ newBest: true, bonusCoins: 0, bonusShards: 0 });
		expect(bestStreakOf(s)).toBe(2);

		const r2 = recordMatchStreak(s, 3);
		expect(r2).toEqual({ newBest: true, bonusCoins: PMATCH_STREAK_COINS, bonusShards: PMATCH_STREAK_SHARDS });
		expect(bestStreakOf(s)).toBe(3);
		expect(streakChallengeDone(s)).toBe(true);
		expect(coinsOf(s)).toBe(PMATCH_STREAK_COINS);
		expect(stockOf(s, 'shard')).toBe(PMATCH_STREAK_SHARDS);

		const r3 = recordMatchStreak(s, 4);
		expect(r3).toEqual({ newBest: true, bonusCoins: 0, bonusShards: 0 });
		expect(bestStreakOf(s)).toBe(4);
	});
});
