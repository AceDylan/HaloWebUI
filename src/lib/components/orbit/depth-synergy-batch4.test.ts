import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));
vi.mock('$lib/apis/auto', () => ({ listAutoCorrections: vi.fn(), forgetAutoCorrection: vi.fn() }));
vi.mock('$lib/apis/image-studio', () => ({ getImageTaste: vi.fn() }));

import { arenaBoardOf, settleBout, smartPairFor } from './arena';
import { constellations, STARS_NEED } from './base-data';
import {
	cheerCrewMvp,
	compareCrewPair,
	CREW_CHEER_COINS,
	CREW_CHEER_KEY,
	CREW_CHEER_XP,
	crewCheeredToday,
	crewMvpsOf
} from './crew-arena';
import type { CrewNow } from './crew-live';
import { plays } from './plays';
import { add, coinsOf, emptySave, num, stockOf } from './save';
import { claimStarGroup, groupOfConstellation, STAR_GROUPS, starGroupsOf } from './scope-bonus';
import { claimStampSet, STAMP_SETS, stampSetsOf } from './stamp-sets';
import { commanderPersonaOf, dailyPlayPicksOf } from './taste-profile';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

describe('星港第四批深化：存档键与观星台五星群', () => {
	it('covers all 20 constellations across 5 valid star groups and pays group bonus once', () => {
		const keys = [...STAR_GROUPS.map((g) => g.key), ...STAMP_SETS.map((s) => s.key), CREW_CHEER_KEY];
		for (const k of keys) expect(KEY_RE.test(k), k).toBe(true);

		const grouped = STAR_GROUPS.flatMap((g) => g.stars);
		expect(grouped).toHaveLength(constellations.length);
		expect(new Set(grouped).size).toBe(constellations.length);
		for (const c of constellations) expect(groupOfConstellation(c.id), c.id).toBeTruthy();

		const s = emptySave();
		const eng = STAR_GROUPS[0];
		expect(claimStarGroup(s, eng)).toBe(false);
		for (const starId of eng.stars) add(s, `sky.${starId}`, STARS_NEED);

		const progress = starGroupsOf(s).find((r) => r.group.id === 'eng')!;
		expect(progress).toMatchObject({ done: 4, total: 4, complete: true, claimed: false });
		expect(claimStarGroup(s, eng)).toBe(true);
		expect(claimStarGroup(s, eng)).toBe(false);
		expect(coinsOf(s)).toBe(eng.coins);
		expect(stockOf(s, 'candy')).toBe(eng.candy);
		expect(stockOf(s, 'shard')).toBe(eng.shards);
	});
});

describe('调度塔：模型 MVP 榜单、颁花与双人对比卡', () => {
	const mkCrew = (id: CrewNow['hero']['id'], name: string, callsN: number, ms: number, bad: number, rooms: number): CrewNow =>
		({
			hero: { id, name },
			duty: 'duty',
			out: 0,
			tasks: { today: 0, week: 2, month: 4 },
			said: { today: 0, week: 0, month: 0 },
			calls: {
				today: { n: 2, cost: 0, bad: 0, gone: 0, tokens: 0, ms },
				week: { n: callsN, cost: 0, bad, gone: 0, tokens: 0, ms },
				month: { n: callsN, cost: 0, bad, gone: 0, tokens: 0, ms }
			},
			rooms: Array.from({ length: rooms }, (_, i) => ({ room: `r${i}`, n: 2 })),
			faults: []
		}) as unknown as CrewNow;

	it('awards real-data MVPs, compares pairs, and pays daily cheer XP + coins once', () => {
		const a = mkCrew('claude', 'Claude', 40, 2400, 1, 4);
		const b = mkCrew('gpt', 'GPT', 12, 950, 0, 2);
		const mvps = crewMvpsOf([a, b]);
		expect(mvps.find((m) => m.kind === 'workhorse')?.heroId).toBe('claude');
		expect(mvps.find((m) => m.kind === 'speedster')?.heroId).toBe('gpt');
		expect(mvps.find((m) => m.kind === 'ironwall')?.heroId).toBe('gpt');
		expect(mvps.find((m) => m.kind === 'versatile')?.heroId).toBe('claude');
		// 阿索 looks things up in half a second: it can be the busiest, but not the quickest to answer
		const withIndex = crewMvpsOf([a, b, mkCrew('index', '阿索', 900, 600, 0, 1)]);
		expect(withIndex.find((m) => m.kind === 'workhorse')?.heroId).toBe('index');
		expect(withIndex.find((m) => m.kind === 'speedster')?.heroId).toBe('gpt');
		expect(withIndex.find((m) => m.kind === 'ironwall')).toMatchObject({ heroId: 'gpt', title: '零错铁壁' });
		// the best of the week, but not without a fault: it is not called so
		expect(crewMvpsOf([a]).find((m) => m.kind === 'ironwall')?.title).toBe('最稳铁壁');

		const cmp = compareCrewPair(a, b);
		expect(cmp.find((r) => r.label === '7 天干活')?.winner).toBe('a');
		expect(cmp.find((r) => r.label === '平均回话')?.winner).toBe('b');
		expect(cmp.find((r) => r.label === '7 天成功率')?.winner).toBe('b');

		const s = emptySave();
		expect(crewCheeredToday(s)).toBe(false);
		expect(cheerCrewMvp(s, 'claude')).toBe(true);
		expect(cheerCrewMvp(s, 'gpt')).toBe(false);
		expect(crewCheeredToday(s)).toBe(true);
		expect(num(s, 'gt.x.claude')).toBe(CREW_CHEER_XP);
		expect(coinsOf(s)).toBe(CREW_CHEER_COINS);
	});
});

describe('集邮册：跨伙伴专题邮集', () => {
	it('evaluates night/deep/dawn/silver sets accurately and claims each once', () => {
		const book = new Map<string, number>([
			['030', 10], // pilot 0 night
			['131', 10], // pilot 1 night
			['232', 10], // pilot 2 night + deep
			['012', 1], // pilot 0 deep
			['112', 1], // pilot 1 deep
			['000', 1], // pilot 0 dawn
			['101', 1] // pilot 1 dawn (missing pilot 2 dawn)
		]);
		const s = emptySave();
		const rows = stampSetsOf(s, book);
		expect(rows.find((r) => r.set.id === 'night')?.complete).toBe(true);
		expect(rows.find((r) => r.set.id === 'deep')?.complete).toBe(true);
		expect(rows.find((r) => r.set.id === 'silver')?.complete).toBe(true);
		expect(rows.find((r) => r.set.id === 'dawn')).toMatchObject({ done: 2, complete: false });

		const nightSet = STAMP_SETS.find((x) => x.id === 'night')!;
		expect(claimStampSet(s, nightSet, book)).toBe(true);
		expect(claimStampSet(s, nightSet, book)).toBe(false);
		expect(coinsOf(s)).toBe(nightSet.coins);
		expect(stockOf(s, 'shard')).toBe(nightSet.shards);
	});
});

describe('真题擂台：题型战绩榜与智能配对', () => {
	it('tracks per-kind leaders and pairs untested models before close contenders', () => {
		const s = emptySave();
		settleBout(
			s,
			{
				id: 'b1',
				question: '帮我修一下这段 typescript 报错',
				kind: 'code',
				sides: [
					{ model: 'claude-3-7', label: 'Claude', text: 'a' },
					{ model: 'gpt-4o', label: 'GPT', text: 'b' }
				]
			},
			'claude-3-7'
		);
		const board = arenaBoardOf(s);
		const codeRow = board.find((r) => r.kind === 'code')!;
		expect(codeRow.bouts).toBe(1);
		expect(codeRow.top?.rate).toBe(100);

		const seats = [
			{ id: 'claude-3-7', name: 'Claude' },
			{ id: 'gpt-4o', name: 'GPT' },
			{ id: 'gemini-2.5', name: 'Gemini' }
		];
		const pair = smartPairFor(s, 'code', seats);
		expect(pair).toContain('gemini-2.5');
		expect(new Set(pair).size).toBe(2);
	});
});

describe('我的眼光：指挥官风格画像与今日玩法推荐', () => {
	it('computes persona title + 5-dim bars and recommends reachable plays with remaining daily quota', () => {
		const cold = commanderPersonaOf(emptySave());
		expect(cold.title).toBe('见习指挥官');
		expect(cold.total).toBe(0);

		const active = emptySave();
		add(active, 'perk.check', 8);
		add(active, 'perk.drill', 5);
		add(active, 'perk.intel', 4);
		add(active, 'perk.xrev', 2);
		const p = commanderPersonaOf(active);
		expect(p.title).toBe('星际考据家');
		expect(p.total).toBe(19);
		expect(p.dims.find((d) => d.id === 'intel')?.pct).toBe(100);

		const picks = dailyPlayPicksOf(active, plays, 3);
		expect(picks).toHaveLength(3);
		expect(picks.every((item) => Boolean(item.href || item.open))).toBe(true);
	});
});
