import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));

import {
	claimExpeditionFullClear,
	EXP_FULL_CLEAR_COINS,
	EXP_FULL_CLEAR_SHARDS,
	expeditionFullCleared,
	expeditionNodesOf,
	expeditionRunSummaryOf,
	sweepSafeExpedition
} from './expedition';
import { markOf } from './perk';
import { fleetBreakdownOf, licenseMonthsOf, stampLicense } from './pilot-license';
import { coinsOf, emptySave, stockOf } from './save';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

describe('星港第八批深化：随船探险全线踏勘奖与一键稳妥掠过', () => {
	it('sweeps remaining stops safely, summarises total loot, and pays full-clear bonus once', () => {
		expect(KEY_RE.test(markOf('expall', 'run-b8'))).toBe(true);

		const s = emptySave();
		const nodes = expeditionNodesOf('run-b8', 35, '运行 vitest 测试');
		expect(nodes.length).toBeGreaterThanOrEqual(2);

		const swept = sweepSafeExpedition(s, 'run-b8', nodes, 0);
		expect(swept).toHaveLength(nodes.length);

		const outcomes = Object.fromEntries(swept.map((o) => [o.nodeId, o]));
		const sum = expeditionRunSummaryOf(nodes, outcomes);
		expect(sum.allDone).toBe(true);
		expect(sum.resolved).toBe(nodes.length);
		expect(sum.coins).toBeGreaterThan(0);

		const beforeCoins = coinsOf(s);
		expect(expeditionFullCleared(s, 'run-b8')).toBe(false);
		expect(claimExpeditionFullClear(s, 'run-b8', nodes.length)).toBe(true);
		expect(claimExpeditionFullClear(s, 'run-b8', nodes.length)).toBe(false);
		expect(expeditionFullCleared(s, 'run-b8')).toBe(true);
		expect(coinsOf(s)).toBe(beforeCoins + EXP_FULL_CLEAR_COINS);
		expect(stockOf(s, 'shard')).toBe(EXP_FULL_CLEAR_SHARDS);
	});
});

describe('星舰驾驶执照月报：舰队占比与历史月印章', () => {
	it('builds top-3 fleet share rows and sorts stamped license months newest first', () => {
		const fleet = fleetBreakdownOf(
			[
				{ model: 'gpt-4o', message_count: 20, total_tokens: 1000 },
				{ model: 'claude-4', message_count: 60, total_tokens: 4000 },
				{ model: 'gemini-2.5', message_count: 15, total_tokens: 800 },
				{ model: 'deepseek', message_count: 5, total_tokens: 200 }
			],
			100,
			(m) => (m === 'claude-4' ? 'Claude 4' : m || '')
		);
		expect(fleet).toEqual([
			{ id: 'claude-4', name: 'Claude 4', count: 60, pct: 60 },
			{ id: 'gpt-4o', name: 'gpt-4o', count: 20, pct: 20 },
			{ id: 'gemini-2.5', name: 'gemini-2.5', count: 15, pct: 15 }
		]);

		const s = emptySave();
		stampLicense(s, '2026-10', 2);
		stampLicense(s, '2026-12', 4);
		stampLicense(s, '2026-11', 3);
		expect(licenseMonthsOf(s)).toEqual(['2026-12', '2026-11', '2026-10']);
	});
});
