import { describe, expect, it } from 'vitest';
import {
	beaconRadarStats,
	filterBeacons,
	nextUntaggedBeacon,
	type BeaconNode
} from './beacon-map';
import {
	claimErrandDailyBonus,
	ERRAND_DAILY_BONUS_COINS,
	ERRAND_DAILY_GOAL,
	errandDailyProgress
} from './errands';
import {
	auditProgressOf,
	auditRankOf,
	auditSeverityCounts,
	auditTeamPlan
} from './plan-audit';
import {
	bestMoveOf,
	CELLS,
	claimReclaimMilestone,
	CRYSTAL,
	HAMMER,
	RECLAIM_MILESTONES,
	reclaimCodexOf,
	type Run
} from './reclaim';
import { add, addToday, coinsOf, emptySave, stockOf } from './save';
import {
	buildInspectItems,
	filterInspectItems,
	inspectRankOf,
	safeLowRiskPending
} from './ship-inspect';

const BACKEND_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

const mkRun = (cells: Record<number, number>, cur = 1): Run => {
	const b = Array(CELLS).fill(0);
	for (const [k, v] of Object.entries(cells)) b[Number(k)] = v;
	return {
		b,
		cur,
		hold: 0,
		seed: 42,
		score: 100,
		coins: 10,
		turn: 5,
		top: 3,
		over: false,
		tools: { undo: 0, crystal: 0, hammer: 0 },
		date: ''
	};
};

describe('Batch 10 — Reclaim codex milestones & best-move lookahead', () => {
	it('tracks unlocked home tiers and claims milestones idempotently with valid save keys', () => {
		const s = emptySave();
		for (const m of RECLAIM_MILESTONES) {
			expect(BACKEND_KEY_RE.test(m.id)).toBe(true);
		}
		expect(reclaimCodexOf(s).unlocked).toBe(0);
		expect(claimReclaimMilestone(s, 'rc.m2')).toBeNull();

		add(s, 'rc.made.cabin', 2);
		add(s, 'rc.made.cottage', 1);
		const mid = reclaimCodexOf(s);
		expect(mid.unlocked).toBe(2);
		expect(mid.claimable.map((m) => m.id)).toEqual(['rc.m2']);

		const got = claimReclaimMilestone(s, 'rc.m2');
		expect(got).toEqual({ coins: 80, candy: 1 });
		expect(coinsOf(s)).toBe(80);
		expect(stockOf(s, 'candy')).toBe(1);
		expect(claimReclaimMilestone(s, 'rc.m2')).toBeNull();
		expect(reclaimCodexOf(s).claimable).toEqual([]);
	});

	it('prefers a chain merge over a single basic merge without mutating the run', () => {
		// Cell 2 creates a 2-step chain: grass(1) at 0,1 + cell 2 => bush(2), touching bush(2) at 3,8 => oak(3).
		// Cell 30 creates only a 1-step merge: grass(1) at 31,32 + cell 30 => bush(2).
		const run = mkRun({ 0: 1, 1: 1, 3: 2, 8: 2, 31: 1, 32: 1 }, 1);
		const snapshot = JSON.stringify(run);

		const hint = bestMoveOf(run);
		expect(JSON.stringify(run)).toBe(snapshot);
		expect(hint).not.toBeNull();
		expect(hint!.cell).toBe(2);
		expect(hint!.chain).toBe(2);
		expect(hint!.made).toBe(3);
		expect(hint!.optionsCount).toBeGreaterThanOrEqual(2);

		expect(bestMoveOf(mkRun({ 0: 1, 1: 1 }, HAMMER))).toBeNull();
		// Crystal wildcard still finds mergeable high tier
		const crystalHint = bestMoveOf(mkRun({ 0: 4, 1: 4 }, CRYSTAL));
		expect(crystalHint?.cell).toBe(2);
		expect(crystalHint?.made).toBe(5);
	});
});

describe('Batch 10 — BeaconRadar stats, filters & untagged cycling', () => {
	const beacons: BeaconNode[] = [
		{ id: 'q:1', kind: 'query', label: 'svelte 5', domain: '', url: '', planetIdx: 1, state: 'searching', detail: 'searching' },
		{ id: 'src:a', kind: 'source', label: 'svelte.dev', domain: 'svelte.dev', url: 'https://svelte.dev/docs', planetIdx: 2, state: 'lit', detail: 'Official docs' },
		{ id: 'src:b', kind: 'source', label: 'svelte.dev', domain: 'svelte.dev', url: 'https://svelte.dev/blog', planetIdx: 3, state: 'lit', detail: 'Blog post' },
		{ id: 'src:c', kind: 'source', label: 'github.com', domain: 'github.com', url: 'https://github.com/sveltejs/svelte', planetIdx: 4, state: 'lit', detail: 'Repo' }
	];

	it('counts distinct source domains, filters beacons, and cycles untagged sources', () => {
		const tagged = new Set(['https://svelte.dev/docs']);
		const stats = beaconRadarStats(beacons, tagged);
		expect(stats.total).toBe(4);
		expect(stats.lit).toBe(3);
		expect(stats.searching).toBe(1);
		expect(stats.distinctDomains).toBe(2);
		expect(stats.tagged).toBe(1);
		expect(stats.untaggedSources).toBe(2);

		expect(filterBeacons(beacons, 'lit', tagged)).toHaveLength(3);
		expect(filterBeacons(beacons, 'tagged', tagged).map((b) => b.id)).toEqual(['src:a']);
		expect(filterBeacons(beacons, 'untagged', tagged).map((b) => b.id)).toEqual(['src:b', 'src:c']);

		expect(nextUntaggedBeacon(beacons, tagged)?.id).toBe('src:b');
		expect(nextUntaggedBeacon(beacons, tagged, 'src:b')?.id).toBe('src:c');
		expect(nextUntaggedBeacon(beacons, tagged, 'src:c')?.id).toBe('src:b');
	});
});

describe('Batch 10 — ShipInspect safety filters & inspector rank', () => {
	it('strictly limits safeLowRiskPending to low-risk pending items and never touches high/medium', () => {
		const items = buildInspectItems([
			{ path: 'backend/open_webui/routers/auths.py', added: 20, removed: 5 },
			{ path: 'src/lib/utils/feature.ts', added: 40, removed: 10 },
			{ path: 'src/lib/utils/feature.test.ts', added: 30, removed: 0 },
			{ path: 'README.md', added: 5, removed: 1 }
		]);
		const safe = safeLowRiskPending(items);
		expect(safe.map((i) => i.path).sort()).toEqual(['README.md', 'src/lib/utils/feature.test.ts']);
		expect(safe.every((i) => i.risk === 'low')).toBe(true);
		expect(filterInspectItems(items, 'high').map((i) => i.path)).toEqual([
			'backend/open_webui/routers/auths.py'
		]);
	});

	it('computes cumulative inspector rank tiers from existing orbit_state counters', () => {
		const s = emptySave();
		expect(inspectRankOf(s).title).toBe('见习验船员');
		add(s, 'perk.inspect', 4);
		add(s, 'inspect.files', 20);
		add(s, 'inspect.flagged', 5);
		const rank = inspectRankOf(s);
		expect(rank.tier).toBe(2);
		expect(rank.title).toBe('资深验船师');
		expect(rank.catchRate).toBe(25);
	});
});

describe('Batch 10 — PlanAudit severity counts, progress & commander rank', () => {
	it('tracks severity breakdown, unresolved high risks, and commander rank', () => {
		const report = auditTeamPlan({
			teamId: 'tm-10',
			tasks: [
				{ key: '1', title: '改前端', description: '改界面', member: 'A' },
				{ key: '2', title: '改接口', description: '加字段', member: 'B' }
			],
			members: [
				{ name: 'A', executor: 'claude', blocked: true, changed: false },
				{ name: 'B', executor: 'codex', blocked: false, changed: true }
			],
			layersCount: 4,
			widestLayer: 1,
			repoChange: true,
			autoDeploy: true,
			hasReview: false
		});
		const sev = auditSeverityCounts(report.findings);
		expect(sev.high).toBe(2);
		expect(sev.medium).toBe(2);
		expect(sev.low).toBe(1);

		const p0 = auditProgressOf(report.findings, {});
		expect(p0.highUnresolved).toBe(2);
		expect(p0.allJudged).toBe(false);

		const p1 = auditProgressOf(report.findings, { 'blocked-runner': 'fix', 'missing-verify': 'fix' });
		expect(p1.highUnresolved).toBe(0);
		expect(p1.fix).toBe(2);

		const s = emptySave();
		expect(auditRankOf(s).title).toBe('沙盘新兵');
		add(s, 'perk.audit', 8);
		expect(auditRankOf(s).title).toBe('星港大参谋长');
	});
});

describe('Batch 10 — Errand daily progress & clean-sweep bonus', () => {
	it('unlocks daily clean-sweep bonus at 3 settled errands and claims once per day', () => {
		expect(BACKEND_KEY_RE.test('errand.bonus')).toBe(true);
		const s = emptySave();
		expect(errandDailyProgress(s).bonusReady).toBe(false);
		expect(claimErrandDailyBonus(s)).toBe(0);

		addToday(s, 'errand.done', ERRAND_DAILY_GOAL);
		add(s, 'errand.ask', 2);
		add(s, 'errand.memory', 5);
		const prog = errandDailyProgress(s);
		expect(prog.bonusReady).toBe(true);
		expect(prog.topKind).toEqual({ kind: 'memory', count: 5 });

		expect(claimErrandDailyBonus(s)).toBe(ERRAND_DAILY_BONUS_COINS);
		expect(coinsOf(s)).toBe(ERRAND_DAILY_BONUS_COINS);
		expect(stockOf(s, 'candy')).toBe(1);
		expect(claimErrandDailyBonus(s)).toBe(0);
		expect(errandDailyProgress(s).bonusClaimed).toBe(true);
	});
});
