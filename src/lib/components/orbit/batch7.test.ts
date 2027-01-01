// Unit tests for 玩法融入正事第七批:
// web-scout, selection-verify, cargo-audit, toolbox-craft, mission-debrief, voyage-log, plays.
import { describe, expect, it } from 'vitest';
import type { OrbitSave } from '$lib/apis/hermes';
import {
	analyzeSearchSources,
	buildSourceFollowup,
	claimSourceScoutReward,
	classifySourceUrl,
	sourceRunKey,
	sourceStatsOf
} from './web-scout';
import {
	buildCorrectionPrompt,
	claimVerifyReward,
	detectVerifyHint,
	verifyStageIndex,
	verifyStatsOf
} from './selection-verify';
import {
	auditCargoFiles,
	claimCargoAuditReward,
	classifyCargoFile,
	formatCargoBytes,
	cargoStatsOf,
	LARGE_FILE_BYTES
} from './cargo-audit';
import {
	claimCraftReward,
	craftStatsOf,
	markToolUsed,
	publishCompressBatch,
	summarizeCompression,
	usedToolKeys
} from './toolbox-craft';
import {
	buildDebriefFollowup,
	claimDebriefReward,
	debriefStatsOf,
	evaluateMissionDebrief
} from './mission-debrief';
import { analyzeVoyageRows, claimLogbookReward, logbookStatsOf } from './voyage-log';
import {
	CARGO_COINS,
	CRAFT_COINS,
	DEBRIEF_COINS,
	LOGBOOK_COINS,
	SOURCE_COINS,
	VERIFY_COINS
} from './perk';
import { plays } from './plays';

const freshSave = (): OrbitSave => ({ n: {}, lo: {}, own: [], day: {}, pref: {}, doc: {}, at: 0 });

describe('batch 7: web-scout (联网信源雷达)', () => {
	it('classifies official, code, media and web URLs and rejects invalid ones', () => {
		expect(classifySourceUrl('https://docs.python.org/3/library/sqlite3.html')?.tier).toBe('official');
		expect(classifySourceUrl('https://github.com/sveltejs/svelte')?.tier).toBe('code');
		expect(classifySourceUrl('https://zh.wikipedia.org/wiki/SQLite')?.tier).toBe('media');
		expect(classifySourceUrl('https://example.net/blog/post')?.tier).toBe('web');
		expect(classifySourceUrl('grok://search/abc')).toBeNull();
		expect(classifySourceUrl('not a url')).toBeNull();
	});

	it('deduplicates URLs, grades source quality, builds followup prompt, and caps rewards', () => {
		const analysis = analyzeSearchSources([
			'https://docs.python.org/3/',
			'https://docs.python.org/3/',
			'https://github.com/python/cpython',
			'https://example.org/notes'
		]);
		expect(analysis.items).toHaveLength(3);
		expect(analysis.uniqueHosts).toBe(3);
		expect(analysis.counts.official).toBe(1);
		expect(analysis.grade).toBe('A');

		const empty = analyzeSearchSources(['grok://internal', '']);
		expect(empty.items).toHaveLength(0);
		expect(empty.grade).toBe('C');

		const prompt = buildSourceFollowup('SQLite WAL', analysis.items, {
			'https://docs.python.org/3/': 'trust',
			'https://example.org/notes': 'doubt'
		});
		expect(prompt).toContain('SQLite WAL');
		expect(prompt).toContain('优先采信');
		expect(prompt).toContain('存疑');
		expect(buildSourceFollowup('SQLite', analysis.items, {})).toBe('');

		const s = freshSave();
		const k1 = sourceRunKey('SQLite WAL', ['https://docs.python.org/3/']);
		expect(claimSourceScoutReward(s, k1, 2, 1)).toBe(SOURCE_COINS);
		expect(claimSourceScoutReward(s, k1, 2, 1)).toBe(0);
		expect(sourceStatsOf(s)).toEqual({ runs: 1, trusted: 2, doubted: 1 });
	});
});

describe('batch 7: selection-verify (选句证物官)', () => {
	it('advances verification stages and detects false / mixed / true hints accurately', () => {
		expect(verifyStageIndex(0, false)).toBe(0);
		expect(verifyStageIndex(5, false)).toBe(1);
		expect(verifyStageIndex(15, false)).toBe(2);
		expect(verifyStageIndex(30, false)).toBe(3);
		expect(verifyStageIndex(1, true)).toBe(4);

		// False/mixed must take precedence over substring "准确"/"正确"
		expect(detectVerifyHint('该说法并不准确，官方文档已废弃此参数').hint).toBe('false');
		expect(detectVerifyHint('这句话部分正确，但有前提条件限制').hint).toBe('mixed');
		expect(detectVerifyHint('经查证该结论基本属实，与规范一致').hint).toBe('true');
		expect(detectVerifyHint('这是一段中性背景介绍').hint).toBe('unknown');
		expect(detectVerifyHint('').hint).toBe('unknown');
	});

	it('builds correction prompts and tracks bug / confirmed / note verdicts once per thread', () => {
		const fix = buildCorrectionPrompt('Python 3.8 支持 match 语句', 'match 在 3.10 引入', 'bug');
		expect(fix).toContain('Python 3.8 支持 match 语句');
		expect(fix).toContain('修正');

		const s = freshSave();
		expect(claimVerifyReward(s, 'th-1', 'bug')).toBe(VERIFY_COINS);
		expect(claimVerifyReward(s, 'th-1', 'bug')).toBe(0);
		expect(claimVerifyReward(s, 'th-2', 'verified')).toBe(VERIFY_COINS);
		expect(claimVerifyReward(s, 'th-3', 'note')).toBe(VERIFY_COINS);
		// Daily cap is 3
		expect(claimVerifyReward(s, 'th-4', 'bug')).toBe(0);
		expect(verifyStatsOf(s)).toEqual({ runs: 4, bugs: 2, confirmed: 1, notes: 1 });
	});
});

describe('batch 7: cargo-audit (星港货舱盘点师)', () => {
	it('classifies cargo files, finds large/duplicate/unstarred AI works, and handles empty lists', () => {
		expect(classifyCargoFile({ id: '1', name: 'a.webp', mime: 'image/webp' })).toBe('image');
		expect(classifyCargoFile({ id: '2', name: 'clip.mp4' })).toBe('video');
		expect(classifyCargoFile({ id: '3', name: 'bgm.mp3' })).toBe('audio');
		expect(classifyCargoFile({ id: '4', name: 'bundle.zip' })).toBe('archive');
		expect(classifyCargoFile({ id: '5', name: 'notes.md' })).toBe('document');

		expect(formatCargoBytes(500)).toBe('500 B');
		expect(formatCargoBytes(2048)).toBe('2 KB');
		expect(formatCargoBytes(3 * 1024 * 1024)).toBe('3.0 MB');

		const empty = auditCargoFiles([]);
		expect(empty.loadedCount).toBe(0);
		expect(empty.statusBadge).toBe('空舱待命');

		const report = auditCargoFiles(
			[
				{ id: 'f1', name: 'poster.png', mime: 'image/png', size: LARGE_FILE_BYTES + 100, generated: true, favorite: false, created: 200 },
				{ id: 'f2', name: 'Poster.png', mime: 'image/png', size: 120_000, generated: true, favorite: false, created: 100 },
				{ id: 'f3', name: 'spec.pdf', mime: 'application/pdf', size: 45_000, generated: false, favorite: true, created: 50 }
			],
			10,
			5_000_000
		);
		expect(report.totalCount).toBe(10);
		expect(report.largeFiles.map((f) => f.id)).toEqual(['f1']);
		expect(report.duplicateFiles).toHaveLength(2);
		expect(report.unstarredGenerated.map((f) => f.id)).toEqual(['f1', 'f2']);
		expect(report.slices[0].key).toBe('image');

		const s = freshSave();
		expect(claimCargoAuditReward(s, '2027-01-01', 3)).toBe(CARGO_COINS);
		expect(claimCargoAuditReward(s, '2027-01-01', 2)).toBe(0);
		expect(cargoStatsOf(s)).toEqual({ days: 1, touched: 3 });
	});
});

describe('batch 7: toolbox-craft (星港维修工坊)', () => {
	it('summarizes image compression honestly and lights up tool codex badges', () => {
		const great = summarizeCompression(1_000_000, 300_000);
		expect(great.optimal).toBe(false);
		expect(great.savedPct).toBe(70);
		expect(great.rankLabel).toBe('超轻量化大师');

		const bigger = summarizeCompression(200_000, 240_000);
		expect(bigger.optimal).toBe(true);
		expect(bigger.savedBytes).toBe(0);
		expect(bigger.rankLabel).toBe('原图已最优');

		const sig = publishCompressBatch(2, 1_000_000, 400_000);
		expect(sig?.savedPct).toBe(60);
		expect(publishCompressBatch(0, 0, 0)).toBeNull();

		const s = freshSave();
		expect(markToolUsed(s, 'invalid-key')).toBe(false);
		expect(markToolUsed(s, 'qr')).toBe(true);
		expect(markToolUsed(s, 'qr')).toBe(false);
		expect(usedToolKeys(s)).toEqual(['qr']);

		expect(claimCraftReward(s, 'img-batch-1', 'image', 600_000, 60)).toBe(CRAFT_COINS);
		expect(claimCraftReward(s, 'img-batch-1', 'image', 600_000, 60)).toBe(0);
		expect(craftStatsOf(s)).toEqual({
			runs: 1,
			toolsLit: 2,
			totalTools: 12,
			savedKb: 586,
			bestPct: 60
		});
	});
});

describe('batch 7: mission-debrief (远征结案授勋台)', () => {
	it('grades completed S/A/B/C missions, extracts unmet followups, and rewards once per team', () => {
		const sGrade = evaluateMissionDebrief({
			teamId: 'tm-1',
			title: '折叠屏重构',
			phase: 'completed',
			done: 4,
			total: 4,
			tookSec: 420,
			acceptanceVerdict: 'met',
			acceptanceItems: [{ text: '手机端无溢出', result: 'pass' }],
			deployStatus: 'succeeded',
			runners: ['Claude', 'Codex'],
			crewNames: ['前端架构师', '测试工程师']
		});
		expect(sGrade.ready).toBe(true);
		expect(sGrade.grade).toBe('S');
		expect(sGrade.badges.map((b) => b.key)).toEqual(['met', 'deployed', 'clear']);
		expect(sGrade.followups).toEqual([]);

		const partial = evaluateMissionDebrief({
			teamId: 'tm-2',
			title: '接口迁移',
			phase: 'stopped',
			done: 2,
			total: 4,
			acceptanceVerdict: 'partial',
			acceptanceItems: [
				{ text: '旧路径兼容', result: 'pass' },
				{ text: '补充边界单测', result: 'fail' }
			],
			deployStatus: 'failed'
		});
		expect(partial.grade).toBe('B');
		expect(partial.followups).toEqual(['补充边界单测']);
		expect(buildDebriefFollowup('接口迁移', partial.followups)).toContain('1. 补充边界单测');

		const running = evaluateMissionDebrief({
			teamId: 'tm-3',
			phase: 'running',
			done: 1,
			total: 4
		});
		expect(running.ready).toBe(false);

		const s = freshSave();
		expect(claimDebriefReward(s, 'tm-1', 'S', '前端架构师')).toBe(DEBRIEF_COINS);
		expect(claimDebriefReward(s, 'tm-1', 'S', '前端架构师')).toBe(0);
		expect(debriefStatsOf(s)).toEqual({ runs: 1, sCount: 1, aCount: 0, mvpPicks: 1 });
	});
});

describe('batch 7: voyage-log (航线黑匣子) & plays registry', () => {
	it('picks distinct report/code/deep waypoints and tracks logbook archiving', () => {
		expect(analyzeVoyageRows([{ id: '1', role: 'user', text: 'hi' }]).eligible).toBe(false);

		const summary = analyzeVoyageRows([
			{ id: 'u1', role: 'user', text: '帮我看下脚本问题', kept: false },
			{ id: 'a1', role: 'assistant', text: '```ts\nconst x = 1;\n```\n```ts\nconst y = 2;\n```', kept: true },
			{ id: 'r1', role: 'assistant', text: '任务完成', report: '部署核验报告', kept: false },
			{ id: 'a2', role: 'assistant', text: '详细分析：'.repeat(40), kept: false }
		]);
		expect(summary.eligible).toBe(true);
		expect(summary.reportCount).toBe(1);
		expect(summary.keptCount).toBe(1);
		expect(summary.waypoints.map((w) => w.kind)).toEqual(['report', 'code', 'deep']);
		expect(summary.waypoints.map((w) => w.id)).toEqual(['r1', 'a1', 'a2']);

		const s = freshSave();
		expect(claimLogbookReward(s, 'chat-1', 2, true)).toBe(LOGBOOK_COINS);
		expect(claimLogbookReward(s, 'chat-1', 2, true)).toBe(0);
		expect(logbookStatsOf(s)).toEqual({ runs: 1, jumps: 2, excerpts: 1 });
	});

	it('registers all 6 batch 7 plays with unique ids', () => {
		const ids = plays.map((p) => p.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const id of [
			'web-scout',
			'selection-verify',
			'cargo-audit',
			'toolbox-craft',
			'mission-debrief',
			'voyage-log'
		]) {
			expect(ids).toContain(id);
		}
	});
});
