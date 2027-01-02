import { describe, expect, it } from 'vitest';
import {
	cargoRankOf,
	cargoRedundantBytes,
	filesOfCargoCategory
} from './cargo-audit';
import { sortQueueInsights, sortRankOf } from './chat-sort';
import {
	analyzeCronFleet,
	cronTierCounts,
	nextCronLaunch
} from './cron-fleet';
import { add, emptySave } from './save';
import {
	analyzeVoyageRows,
	keptWaypointsOf,
	logbookRankOf,
	voyageReadingProfile
} from './voyage-log';
import {
	analyzeSearchSources,
	filterSearchSources,
	sourceRankOf
} from './web-scout';

describe('Batch 11 — CargoAudit redundancy, category filter & rank', () => {
	it('computes exact reclaimable duplicate bytes, filters by category, and grades steward rank', () => {
		const files = [
			{ id: 'f1', name: 'poster.png', mime: 'image/png', size: 1_500_000 },
			{ id: 'f2', name: 'POSTER.PNG', mime: 'image/png', size: 1_500_000 },
			{ id: 'f3', name: 'poster.png', mime: 'image/png', size: 1_500_000 },
			{ id: 'f4', name: 'poster.png', mime: 'image/png', size: 400_000 },
			{ id: 'f5', name: 'notes.md', mime: 'text/markdown', size: 12_000 }
		];
		expect(cargoRedundantBytes(files)).toBe(3_000_000);
		expect(filesOfCargoCategory(files, 'image').map((f) => f.id)).toEqual(['f1', 'f2', 'f3', 'f4']);
		expect(filesOfCargoCategory(files, 'document').map((f) => f.id)).toEqual(['f5']);

		const s = emptySave();
		expect(cargoRankOf(s).title).toBe('新晋舱管');
		add(s, 'perk.cargo', 3);
		add(s, 'cargo.touched', 18);
		expect(cargoRankOf(s)).toEqual({ days: 3, touched: 18, tier: 2, title: '资深理货官' });
	});
});

describe('Batch 11 — ChatSort queue insights & rank', () => {
	it('counts hinted unfiled chats per folder and computes sorter rank', () => {
		const folders = [
			{ id: 'f-halo', name: 'HaloWebUI 开发' },
			{ id: 'f-ops', name: '服务器运维' }
		];
		const unfiled = [
			{ id: 'c1', title: '星港 Svelte 单测修复' },
			{ id: 'c2', title: 'HaloWebUI 折叠屏适配' },
			{ id: 'c3', title: '排查 nginx 502 日志' },
			{ id: 'c4', title: '随手记一下' }
		];
		const insights = sortQueueInsights(unfiled, folders);
		expect(insights.totalUnfiled).toBe(4);
		expect(insights.hintedCount).toBe(3);
		expect(insights.folderCounts[0]).toEqual({
			folderId: 'f-halo',
			folderName: 'HaloWebUI 开发',
			count: 2
		});

		const s = emptySave();
		expect(sortRankOf(s).title).toBe('见习分拣员');
		add(s, 'perk.sort', 8);
		add(s, 'sort.moved', 45);
		add(s, 'sort.best', 9);
		expect(sortRankOf(s).title).toBe('星港总调度');
	});
});

describe('Batch 11 — WebSearchScout tier filter & rank', () => {
	it('filters sources by tier and grades scout rank', () => {
		const analysis = analyzeSearchSources([
			'https://svelte.dev/docs/kit',
			'https://github.com/sveltejs/kit',
			'https://example.org/blog'
		]);
		expect(filterSearchSources(analysis.items, 'official').map((i) => i.host)).toEqual(['svelte.dev']);
		expect(filterSearchSources(analysis.items, 'code').map((i) => i.host)).toEqual(['github.com']);
		expect(filterSearchSources(analysis.items, 'all')).toHaveLength(3);

		const s = emptySave();
		expect(sourceRankOf(s).title).toBe('信源观测员');
		add(s, 'perk.source', 4);
		add(s, 'source.trusted', 10);
		add(s, 'source.doubted', 3);
		expect(sourceRankOf(s).title).toBe('资深质检官');
	});
});

describe('Batch 11 — VoyageLog reading profile, kept waypoints & rank', () => {
	it('estimates reading duration, extracts latest kept waypoints, and computes navigator rank', () => {
		const rows = [
			{ id: 'u1', role: 'user', text: '怎么优化 SQLite 锁竞争？' },
			{ id: 'a1', role: 'assistant', text: '```sql\nPRAGMA journal_mode=WAL;\n```' + '说明'.repeat(300), kept: true },
			{ id: 'a2', role: 'assistant', text: '第二条收藏的核心结论', kept: true },
			{ id: 'a3', role: 'assistant', text: '普通回复', kept: false }
		];
		const summary = analyzeVoyageRows(rows);
		const profile = voyageReadingProfile(summary);
		expect(profile.codeHeavy).toBe(true);
		expect(profile.paceLabel).toBe('代码实战航程');
		expect(profile.minutes).toBeGreaterThanOrEqual(2);

		expect(keptWaypointsOf(rows).map((k) => k.id)).toEqual(['a2', 'a1']);

		const s = emptySave();
		expect(logbookRankOf(s).title).toBe('见习记录员');
		add(s, 'perk.logbook', 2);
		expect(logbookRankOf(s).title).toBe('航线领航员');
	});
});

describe('Batch 11 — CronFleet next launch ETA & tier breakdown', () => {
	it('finds earliest active upcoming launch and counts healthy reliability tiers', () => {
		const now = Date.parse('2027-01-02T10:00:00Z');
		const jobs = [
			{
				id: 'j1',
				name: '已暂停任务',
				enabled: false,
				state: 'paused',
				last_status: 'ok',
				repeat: { completed: 12 },
				next_run_at: '2027-01-02T10:05:00Z'
			},
			{
				id: 'j2',
				name: '晚报巡检',
				enabled: true,
				state: 'active',
				last_status: 'ok',
				repeat: { completed: 35 },
				next_run_at: '2027-01-02T12:30:00Z'
			},
			{
				id: 'j3',
				name: '健康探测',
				enabled: true,
				state: 'active',
				last_status: 'ok',
				repeat: { completed: 14 },
				next_run_at: '2027-01-02T10:15:00Z'
			},
			{
				id: 'j4',
				name: '报错任务',
				enabled: true,
				state: 'active',
				last_status: 'error',
				last_error: 'timeout',
				repeat: { completed: 40 },
				next_run_at: '2027-01-02T10:20:00Z'
			}
		];

		const next = nextCronLaunch(jobs, now);
		expect(next?.id).toBe('j3');
		expect(next?.inMinutes).toBe(15);
		expect(next?.label).toBe('15 分钟后');

		const fleet = analyzeCronFleet(jobs);
		expect(cronTierCounts(fleet)).toEqual({ star: 1, gold: 2, silver: 0, bronze: 0 });
	});
});
