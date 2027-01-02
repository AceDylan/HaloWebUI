import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));

import type { AssistantUsageStat } from '$lib/apis/assistant-library';
import type { DiscussAsk, DiscussSideNote } from '$lib/apis/discussions';
import { pickDexSpotlight } from './assistant-dex';
import {
	settleTowerGuess,
	TOWER_STREAK_BONUS,
	TOWER_STREAK_KEY,
	towerStreakOf
} from './auto-tower';
import { agreeWithJudgeOf, debateStanceStatsOf } from './debate';
import { TOWER_COINS } from './perk';
import { deckMasteryOf, drawPromptPack } from './prompt-deck';
import { add, coinsOf, emptySave, stockOf } from './save';
import {
	claimCraftMilestone,
	CRAFT_MILESTONES,
	craftMilestonesOf
} from './toolbox-craft';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

describe('星港第七批深化：存档键与自动分流塔台连猜奖励', () => {
	it('validates Batch 7 save keys, tracks consecutive hits, and pays 3-hit telepathy bonus once per day', () => {
		const keys = [...CRAFT_MILESTONES.map((m) => m.key), TOWER_STREAK_KEY, 'tw.best', 'tw.run'];
		for (const k of keys) expect(KEY_RE.test(k), k).toBe(true);

		const s = emptySave();
		expect(settleTowerGuess(s, 'r1', 'answer', 'answer')).toBe(TOWER_COINS);
		expect(settleTowerGuess(s, 'r2', 'discuss', 'discuss')).toBe(TOWER_COINS);
		expect(towerStreakOf(s)).toEqual({ current: 2, best: 2, bonusDone: false });

		// 3rd consecutive hit triggers +50 daily bonus
		expect(settleTowerGuess(s, 'r3', 'team', 'team')).toBe(TOWER_COINS + TOWER_STREAK_BONUS);
		expect(towerStreakOf(s)).toEqual({ current: 3, best: 3, bonusDone: true });
		expect(coinsOf(s)).toBe(TOWER_COINS * 3 + TOWER_STREAK_BONUS);

		// Miss resets current streak but keeps best
		settleTowerGuess(s, 'r4', 'hermes', 'answer');
		expect(towerStreakOf(s)).toEqual({ current: 0, best: 3, bonusDone: true });
	});
});

describe('专家图鉴：盲抽未点亮或长期吃灰专家', () => {
	it('spotlights unlit assistants before dormant ones and returns null when all active', () => {
		const now = Math.floor(Date.now() / 1000);
		const rows = [
			{ id: 'a1', name: '代码审查员', created_at: now - 10 * 86400 },
			{ id: 'a2', name: '翻译官', created_at: now - 60 * 86400 },
			{ id: 'a3', name: '架构师', created_at: now - 10 * 86400 }
		];
		const stats = {
			a1: { total_uses: 12, last_used_at: now - 2 * 86400 },
			a2: { total_uses: 2, last_used_at: now - 50 * 86400 }
		} as unknown as Record<string, AssistantUsageStat>;

		// a3 is unlit -> picked first
		expect(pickDexSpotlight(rows, stats, 0, now)).toMatchObject({ row: { id: 'a3' }, reason: 'unlit' });

		// once a3 is used recently, dormant a2 is spotlighted
		stats.a3 = { total_uses: 1, last_used_at: now - 86400 } as AssistantUsageStat;
		expect(pickDexSpotlight(rows, stats, 0, now)).toMatchObject({ row: { id: 'a2' }, reason: 'dormant' });
	});
});

describe('星港维修工坊：工具图鉴里程碑', () => {
	it('unlocks and pays 4/8/12 tool milestones once each', () => {
		const s = emptySave();
		const m4 = CRAFT_MILESTONES[0];
		expect(claimCraftMilestone(s, m4, 3)).toBe(false);
		expect(craftMilestonesOf(s, 4)[0]).toMatchObject({ done: true, claimed: false });
		expect(claimCraftMilestone(s, m4, 4)).toBe(true);
		expect(claimCraftMilestone(s, m4, 4)).toBe(false);
		expect(coinsOf(s)).toBe(m4.coins);
		expect(stockOf(s, 'shard')).toBe(m4.shards);
	});
});

describe('指令卡组工坊：抽三选一卡包与铸造战绩', () => {
	it('deals 3 distinct cards from user prompts (or tops up with starters) and reads mastery stats', () => {
		const pack = drawPromptPack(
			[
				{ id: 'p1', name: '周报', content: '写周报 {{本周}}' },
				{ id: 'p2', name: '润色', content: '润色 {{文本}}' }
			],
			3,
			7
		);
		expect(pack).toHaveLength(3);
		expect(new Set(pack.map((c) => c.id)).size).toBe(3);

		const s = emptySave();
		add(s, 'deck.draws', 5);
		add(s, 'deck.cast', 2);
		expect(deckMasteryOf(s)).toMatchObject({ draws: 5, cast: 2 });
	});
});

describe('正反辩论选边：辩论风格画像与主持人一致性', () => {
	it('computes stance persona from side.n/side.moved and compares final choice with moderator verdict', () => {
		const s = emptySave();
		add(s, 'side.n', 5);
		add(s, 'side.moved', 2);
		expect(debateStanceStatsOf(s)).toEqual({ total: 5, moved: 2, swayRate: 40, persona: '兼听则明派' });

		const ask = { conclusion: { status: 'done', winner: 'pro' } } as unknown as DiscussAsk;
		expect(agreeWithJudgeOf(ask, { before: 'con', after: 'pro' } as DiscussSideNote)).toBe('与主持人英雄所见略同');
		expect(agreeWithJudgeOf(ask, { before: 'con', after: 'con' } as DiscussSideNote)).toBe('你坚持了自己的独立判断');
	});
});
