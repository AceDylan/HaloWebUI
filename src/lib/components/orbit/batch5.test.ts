// Unit tests for 玩法融入正事第五批:
// 塔台预判 (auto-tower), 验船安检 (ship-inspect), 巡航巡检 (cron-fleet),
// 金句捕手 (quote-catch), 片场场记 (video-clapper), 情报拆包 (digest-scout), and plays registry.
import { describe, expect, it } from 'vitest';
import { emptySave } from './save';
import {
	evaluateTowerGuess,
	settleTowerGuess,
	submitTowerFeedback,
	towerProfileOf
} from './auto-tower';
import {
	buildInspectItems,
	buildReworkPrompt,
	claimInspectReward,
	gradeChangeFile,
	inspectStatsOf,
	inspectSummaryOf
} from './ship-inspect';
import {
	analyzeCronFleet,
	buildCronTriagePrompt,
	claimPatrolReward,
	patrolCheckedToday,
	patrolStatsOf
} from './cron-fleet';
import {
	buildUnadoptedFollowup,
	claimQuoteReward,
	evaluateCaughtQuotes,
	extractKeySnippet,
	matchQuoteInConclusion,
	quoteProfileOf,
	type CaughtQuote
} from './quote-catch';
import {
	addCustomCheck,
	buildClapperRevision,
	claimClapperReward,
	CLAPPER_PRESETS,
	clapperStageOf,
	clapperStatsOf,
	togglePresetCheck,
	type DirectorCheck
} from './video-clapper';
import {
	buildScoutCardCopy,
	buildScoutFollowup,
	claimScoutReward,
	classifyDigestSource,
	digestStageIndex,
	extractDigestPoints,
	scoutStatsOf
} from './digest-scout';
import { plays } from './plays';
import {
	CLAPPER_COINS,
	INSPECT_COINS,
	PATROL_COINS,
	QUOTE_COINS,
	SCOUT_COINS,
	TOWER_COINS
} from './perk';

describe('auto-tower (塔台预判)', () => {
	it('evaluates hits and reroutes, settles coins once, and aggregates profile', () => {
		expect(evaluateTowerGuess('answer', 'answer').matched).toBe(true);
		expect(evaluateTowerGuess('discuss', 'team').matched).toBe(false);

		const s = emptySave();
		const paid1 = settleTowerGuess(s, 'rt-1', 'answer', 'answer');
		expect(paid1).toBe(TOWER_COINS);
		// Second settle for same routeId pays 0 and does not double-count
		expect(settleTowerGuess(s, 'rt-1', 'answer', 'answer')).toBe(0);

		// Post-dispatch feedback on same routeId records fit without double-paying
		expect(submitTowerFeedback(s, 'rt-1', 'fit', 'answer')).toBe(0);
		// Duplicate feedback click ignored
		expect(submitTowerFeedback(s, 'rt-1', 'miss', 'answer')).toBe(0);

		// Feedback without prior guess pays once
		const paid2 = submitTowerFeedback(s, 'rt-2', 'miss', 'hermes');
		expect(paid2).toBe(TOWER_COINS);

		const prof = towerProfileOf(s);
		expect(prof.guesses).toBe(1);
		expect(prof.hits).toBe(1);
		expect(prof.hitRate).toBe(100);
		expect(prof.fit).toBe(1);
		expect(prof.miss).toBe(1);
		expect(prof.fitRate).toBe(50);
		expect(prof.byMode.find((m) => m.mode === 'answer')?.count).toBe(1);
		expect(prof.byMode.find((m) => m.mode === 'hermes')?.count).toBe(1);
	});
});

describe('ship-inspect (协作台验船安检)', () => {
	it('grades sensitive paths as high risk, sorts high-first, and enforces high-risk completion', () => {
		expect(gradeChangeFile({ path: 'backend/open_webui/routers/auths.py', added: 20, removed: 5 }).risk).toBe('high');
		expect(gradeChangeFile({ path: 'scripts/deploy.sh', added: 10, removed: 2 }).risk).toBe('high');
		expect(gradeChangeFile({ path: 'src/lib/components/orbit/batch5.test.ts', added: 200, removed: 0 }).risk).toBe('low');
		expect(gradeChangeFile({ path: 'src/lib/components/chat/Chat.svelte', added: 400, removed: 20 }).risk).toBe('high');
		expect(gradeChangeFile({ path: 'src/lib/components/auto/AutoHome.svelte', added: 12, removed: 2 }).risk).toBe('medium');

		const files = [
			{ path: 'README.md', added: 5, removed: 0 },
			{ path: 'src/lib/utils/foo.ts', added: 15, removed: 3 },
			{ path: 'backend/open_webui/migrations/001_init.py', added: 40, removed: 0 },
			{ path: 'src/lib/utils/bar.ts', added: 10, removed: 1 }
		];

		const items = buildInspectItems(files, {
			'README.md': { verdict: 'pass', sign: '5/0' },
			'src/lib/utils/foo.ts': { verdict: 'pass', sign: '15/3' },
			'src/lib/utils/bar.ts': { verdict: 'pass', sign: '10/1' }
		});
		expect(items[0].path).toBe('backend/open_webui/migrations/001_init.py');
		// High risk file not checked yet -> not ready to settle even though 3 files checked
		expect(inspectSummaryOf(items).readyToSettle).toBe(false);

		const doneItems = buildInspectItems(files, {
			'backend/open_webui/migrations/001_init.py': { verdict: 'flag', sign: '40/0', note: '检查回滚脚本' },
			'src/lib/utils/foo.ts': { verdict: 'pass', sign: '15/3' },
			'src/lib/utils/bar.ts': { verdict: 'pass', sign: '10/1' }
		});
		expect(inspectSummaryOf(doneItems).readyToSettle).toBe(true);

		// changed after it was passed: to be looked at again
		const later = files.map((file) => (file.path.endsWith('foo.ts') ? { ...file, added: 90 } : file));
		const again = buildInspectItems(later, { 'src/lib/utils/foo.ts': { verdict: 'pass', sign: '15/3' } });
		expect(again.find((item) => item.path.endsWith('foo.ts'))?.verdict).toBe('pending');

		const rework = buildReworkPrompt('HaloWebUI', 'team/x', doneItems);
		expect(rework).toContain('backend/open_webui/migrations/001_init.py');
		expect(rework).toContain('检查回滚脚本');

		const s = emptySave();
		expect(claimInspectReward(s, 'team-1', doneItems)).toBe(INSPECT_COINS);
		expect(claimInspectReward(s, 'team-1', doneItems)).toBe(0);
		expect(inspectStatsOf(s)).toEqual({ runs: 1, files: 3, flagged: 1 });
	});
});

describe('cron-fleet (定时任务巡航巡检)', () => {
	it('computes health score, tiers, triage prompts, and once-daily patrol check-in', () => {
		const fleet = analyzeCronFleet([
			{ id: 'j1', name: '早报推送', enabled: true, state: 'active', last_status: 'ok', repeat: { completed: 35 } },
			{ id: 'j2', name: '磁盘巡检', enabled: true, state: 'active', last_status: 'error', last_error: 'SSH timeout', repeat: { completed: 12 } },
			{ id: 'j3', name: '每周同步', enabled: false, state: 'paused', last_status: 'ok', repeat: { completed: 5 } }
		]);
		expect(fleet.total).toBe(3);
		expect(fleet.active).toBe(2);
		expect(fleet.paused).toBe(1);
		expect(fleet.failing).toBe(1);
		expect(fleet.totalRuns).toBe(52);
		expect(fleet.healthScore).toBe(50);
		expect(fleet.statusTone).toBe('alert');
		expect(fleet.routes['j1'].tier).toBe('star');
		expect(fleet.routes['j2'].failing).toBe(true);

		const prompt = buildCronTriagePrompt(fleet.alerts);
		expect(prompt).toContain('磁盘巡检');
		expect(prompt).toContain('SSH timeout');

		const s = emptySave();
		const now = Date.UTC(2027, 0, 1, 10, 0, 0);
		expect(patrolCheckedToday(s, now)).toBe(false);
		expect(claimPatrolReward(s, fleet, now)).toBe(PATROL_COINS);
		expect(patrolCheckedToday(s, now)).toBe(true);
		expect(claimPatrolReward(s, fleet, now)).toBe(0);
		expect(patrolStatsOf(s)).toEqual({ days: 1, alerts: 1 });
	});
});

describe('quote-catch (多模型讨论金句捕手)', () => {
	it('extracts sharp snippets, matches adopted views in conclusion, and builds follow-up for missed views', () => {
		const snip = extractKeySnippet('## 观点\n- 优先用 PostgreSQL pgvector 做混合检索，运维成本远低于独立 Milvus 集群。');
		expect(snip).toContain('pgvector');
		expect(snip).not.toContain('##');

		const q1: CaughtQuote = {
			turnId: 't1',
			seatId: 's1',
			seatLabel: 'Claude',
			round: 1,
			snippet: '优先用 pgvector 做混合检索，运维成本远低于独立 Milvus 集群',
			at: 100
		};
		const q2: CaughtQuote = {
			turnId: 't2',
			seatId: 's2',
			seatLabel: 'GPT',
			round: 1,
			snippet: '强制引入多租户冷热分层与 Kafka 异步消费队列',
			at: 101
		};
		const conclusion = '综合来看，建议团队先采用 pgvector 混合检索方案，可以大幅降低独立 Milvus 集群的运维成本。';

		const r1 = matchQuoteInConclusion(q1, conclusion);
		const r2 = matchQuoteInConclusion(q2, conclusion);
		expect(r1.adopted).toBe(true);
		expect(r2.adopted).toBe(false);

		const results = evaluateCaughtQuotes([q1, q2], conclusion);
		const followup = buildUnadoptedFollowup([q1, q2], results);
		expect(followup).toContain('GPT');
		expect(followup).toContain('Kafka');
		expect(followup).not.toContain('pgvector');

		const s = emptySave();
		expect(claimQuoteReward(s, 'ask-1', [q1, q2], results)).toBe(QUOTE_COINS);
		expect(claimQuoteReward(s, 'ask-1', [q1, q2], results)).toBe(0);
		expect(quoteProfileOf(s)).toEqual({ runs: 1, picks: 2, hits: 1, hitRate: 50 });
	});
});

describe('video-clapper (视频片场场记)', () => {
	it('maps video steps to film stages, manages director checklist, and settles reward once all judged', () => {
		const st = clapperStageOf({
			chatId: 'vc-1',
			state: 'running',
			maker: 'codex',
			round: 1,
			now: '正在合成剪辑并压制 1080p'
		});
		expect(st.take).toBe('TAKE 02');
		expect(st.sceneLabel).toBe('主片剪辑渲染');
		expect(st.pilotIdx).toBe(1);

		let list: DirectorCheck[] = [];
		list = togglePresetCheck(list, CLAPPER_PRESETS[0]);
		list = togglePresetCheck(list, CLAPPER_PRESETS[1]);
		list = addCustomCheck(list, '第 3 幕诗词断句要对齐');
		expect(list).toHaveLength(3);

		const s = emptySave();
		// Not all judged yet -> cannot settle
		expect(claimClapperReward(s, 'vc-1:r1', list)).toBe(0);

		const judged: DirectorCheck[] = [
			{ ...list[0], verdict: 'ok' },
			{ ...list[1], verdict: 'fix' },
			{ ...list[2], verdict: 'ok' }
		];
		const rev = buildClapperRevision('长征短片', judged);
		expect(rev).toContain('长征短片');
		expect(rev).toContain('音画');

		expect(claimClapperReward(s, 'vc-1:r1', judged)).toBe(CLAPPER_COINS);
		expect(claimClapperReward(s, 'vc-1:r1', judged)).toBe(0);
		expect(clapperStatsOf(s)).toEqual({ runs: 1, checks: 3, fixes: 1 });
	});
});

describe('digest-scout (链接要点情报拆包)', () => {
	it('classifies sources, maps live decoder stages, extracts points, and rewards picking', () => {
		expect(classifyDigestSource({ id: 'd1', status: 'running', repo: 'AceDylan/HaloWebUI' }).kind).toBe('repo');
		expect(classifyDigestSource({ id: 'd2', status: 'running', url: 'https://youtu.be/abc' }).kind).toBe('video');
		expect(digestStageIndex('正在转写字幕', 'running')).toBe(1);
		expect(digestStageIndex('正在提炼要点', 'running')).toBe(2);
		expect(digestStageIndex('完成', 'done')).toBe(3);

		const md = [
			'## 核心要点',
			'- SQLite WAL 模式下并发读性能显著提升，但需要定期 checkpoint',
			'- 容器部署前务必用在线 backup API 做一致性快照并校验 quick_check',
			'- 折叠屏横屏 770px 属于触屏设备，必须按 coarse pointer 禁用无限重绘动画'
		].join('\n');
		const pts = extractDigestPoints(md);
		expect(pts).toHaveLength(3);
		expect(pts[0].text).toContain('SQLite WAL');

		const copyText = buildScoutCardCopy('部署指南', 'https://example.com/a', pts.slice(0, 2));
		expect(copyText).toContain('【情报精选】部署指南');
		expect(copyText).toContain('SQLite WAL');

		const followup = buildScoutFollowup('部署指南', 'https://example.com/a', pts.slice(0, 1));
		expect(followup).toContain('SQLite WAL');

		const s = emptySave();
		expect(claimScoutReward(s, 'd1', 2)).toBe(SCOUT_COINS);
		expect(claimScoutReward(s, 'd1', 2)).toBe(0);
		expect(scoutStatsOf(s)).toEqual({ runs: 1, picks: 2 });
	});
});

describe('plays registry includes all 6 batch 5 modules', () => {
	it('registers auto-tower, ship-inspect, cron-fleet, quote-catch, video-clapper, digest-scout', () => {
		const ids = new Set(plays.map((p) => p.id));
		for (const id of ['auto-tower', 'ship-inspect', 'cron-fleet', 'quote-catch', 'video-clapper', 'digest-scout']) {
			expect(ids.has(id)).toBe(true);
		}
	});
});
