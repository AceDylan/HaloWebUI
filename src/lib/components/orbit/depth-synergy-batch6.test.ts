import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));

import type { DeepQuestion } from '$lib/apis/answers';
import { bingoInspectorStatsOf, markEvidencePass, type BingoCard } from './bingo';
import { blindWinSummaryOf, countPick } from './blind';
import { huntSummaryOf, topHuntHabitsOf } from './hunt-grade';
import { blindBoxCategoriesOf, rerollBlindBoxItems } from './prompt-forge';
import { add, emptySave } from './save';
import { starMapSummaryOf } from './starmap-progress';

describe('星港第六批深化：精答星图进度与摘要', () => {
	it('computes exploration percentage, sources, findings, and allClear state', () => {
		const qs = [
			{ id: 'q1', title: '价格', text: '', status: 'done', sources: [1, 2], findings: 3, missing: [] },
			{ id: 'q2', title: '寿命', text: '', status: 'thin', sources: [3], findings: 1, missing: ['低温循环'] }
		] as unknown as DeepQuestion[];

		expect(starMapSummaryOf(qs)).toEqual({
			total: 2,
			cleared: 1,
			pct: 50,
			sources: 3,
			findings: 4,
			allClear: false,
			missingCount: 1
		});

		const cleared = qs.map((q) => ({ ...q, status: 'done', missing: [] })) as unknown as DeepQuestion[];
		expect(starMapSummaryOf(cleared)).toMatchObject({ cleared: 2, pct: 100, allClear: true, missingCount: 0 });
	});
});

describe('任务验收宾果：有证据项一键标过与验收官段位', () => {
	it('marks only autoReady pending cards as pass and computes inspector rank', () => {
		const cards: BingoCard[] = [
			{ id: 'c1', title: '适配折叠屏', keywords: ['折叠屏'], autoReady: true, evidence: '已适配', verdict: 'pending', source: 'prompt' },
			{ id: 'c2', title: '补单测', keywords: ['单测'], autoReady: false, evidence: '', verdict: 'pending', source: 'prompt' },
			{ id: 'c3', title: '改文案', keywords: ['文案'], autoReady: true, evidence: '已改', verdict: 'fail', source: 'prompt' }
		];
		const next = markEvidencePass(cards);
		expect(next.map((c) => c.verdict)).toEqual(['pass', 'pending', 'fail']);

		const s = emptySave();
		expect(bingoInspectorStatsOf(s)).toEqual({ cards: 0, caught: 0, rank: '新晋验收员' });
		add(s, 'bingo.cards', 18);
		add(s, 'bingo.caught', 5);
		expect(bingoInspectorStatsOf(s)).toEqual({ cards: 18, caught: 5, rank: '资深验收官' });
	});
});

describe('视频找茬审片：鹰眼评级与个人历史审片偏好', () => {
	it('grades hunt sync rate + unique finds and reads top recurring why.* habits', () => {
		const sGrade = huntSummaryOf({
			both: [
				{ finding: { at: 1, end: 2, text: 'a', sure: true, version: '' }, marks: [] },
				{ finding: { at: 5, end: 6, text: 'b', sure: true, version: '' }, marks: [] }
			],
			theirs: [],
			mine: [{ id: 'm1', at: 12, text: '字幕错' }],
			elsewhere: []
		});
		expect(sGrade).toEqual({ grade: 'S', syncPct: 100, ownCount: 1, label: '火眼金睛' });

		const bGrade = huntSummaryOf({ both: [], theirs: [{ at: 1, end: 2, text: 'a', sure: true, version: '' }], mine: [], elsewhere: [] });
		expect(bGrade.grade).toBe('B');
		// it found nothing at all: there is nothing to be in step with
		expect(huntSummaryOf({ both: [], theirs: [], mine: [{ id: 'm1', at: 1, text: '' }], elsewhere: [] })).toMatchObject({ grade: 'B', syncPct: 0 });

		const s = emptySave();
		add(s, 'why.sub', 5);
		add(s, 'why.still', 2);
		add(s, 'why.fast', 4);
		expect(topHuntHabitsOf(s, 2).map((h) => [h.key, h.count])).toEqual([
			['sub', 5],
			['fast', 4]
		]);
	});
});

describe('灵感盲盒：锁定重摇与分类过滤', () => {
	it('preserves locked items during reroll and extracts categories with >= 3 items', () => {
		const items = [
			{ id: '1', category: '海报' },
			{ id: '2', category: '海报' },
			{ id: '3', category: '海报' },
			{ id: '4', category: '插画' },
			{ id: '5', category: '插画' },
			{ id: '6', category: '插画' },
			{ id: '7', category: '摄影' }
		];
		expect(blindBoxCategoriesOf(items)).toEqual([
			{ name: '插画', count: 3 },
			{ name: '海报', count: 3 }
		]);

		const locked = new Set(['2', '5']);
		const held = [items[3], items[1], items[4]];
		const next = rerollBlindBoxItems(items, 99, locked, held);
		expect(next).toHaveLength(3);
		// the locked ones stay where they lie, the free place gets one that was not on the table
		expect(next.slice(1).map((x) => x.id)).toEqual(['2', '5']);
		expect(next[0].id).not.toBe('4');
		expect(new Set(next.map((x) => x.id)).size).toBe(3);
		// one that left the list goes, locked or not
		expect(rerollBlindBoxItems(items.slice(0, 4), 99, locked, held).map((x) => x.id)).not.toContain('5');
	});
});

describe('聊天蒙眼比：胜率徽章与本命常胜判定', () => {
	it('computes personal win rate and favourite status from blind taste counters', () => {
		const s = emptySave();
		for (let i = 0; i < 8; i++) countPick(s, 'd', ['claude-4', 'gpt-4o'], i < 7 ? 'claude-4' : 'gpt-4o');
		expect(blindWinSummaryOf(s, 'd', 'claude-4')).toEqual({ shown: 8, won: 7, rate: 88, isFav: true });
		expect(blindWinSummaryOf(s, 'd', 'gpt-4o')).toEqual({ shown: 8, won: 1, rate: 13, isFav: false });
	});
});
