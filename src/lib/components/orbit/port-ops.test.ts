import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { HermesJob } from '$lib/apis/hermes';
import { HANDOFF_KEY, takeHandoff } from '$lib/utils/handoff';
import { cards as alchemyCards, nearSecretOf, secrets as alchemySecrets } from './alchemy-data';
import { extractCardsFromText } from './alchemy-gallery';
import { shortOf } from './blind';
import { lots } from './city-data';
import { boardOf, hintTileOf, tileAligned, undoTurn } from './pipes';
import {
	buildArenaContinuePrompt,
	buildArenaNote,
	buildDayLogVaultEntry,
	buildDigestNote,
	buildingRealAction,
	buildJobOutputNote,
	buildOpsDispatch,
	buildQuickCargoJob,
	buildWeeklyAwardNote,
	canResendJobOutput,
	cargoControlState,
	defaultNoteTitle,
	dispatchFromPort,
	extractFirstUrl,
	featActionFor,
	filterMemoryMatches,
	filterPromptMatches,
	HERO_RUNNER_CMD,
	heroRealPage,
	inboxItemStoppable,
	inboxRows,
	LOT_PORT_PLACE,
	lotDispatchPrompt,
	matchHeroModel,
	matchTasteChatModel,
	matchTasteImageModel,
	normalizeActiveTeams,
	normalizeChatHits,
	normalizeGatewayPlatforms,
	normalizeHermesErrors,
	normalizeJobExecutions,
	normalizeKnowledgeList,
	OPS_TARGETS,
	pcStatusBrief,
	PILOT_RUNNER_CMD,
	pilotRecentVoyages,
	portPlaceForModule,
	probeModelAliasFor,
	promptSaveSpec,
	teamPlanBrief
} from './port-ops';
import { steerableRunsOf } from './task-watch';

function makeStorage() {
	const map = new Map<string, string>();
	return {
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k)
	};
}

describe('port-ops pure helpers', () => {
	it('maps HaloWebUI live working modules to the most fitting 星港 room', () => {
		expect(portPlaceForModule('cron')).toEqual({ place: 'cargo', label: '星际物流 ›' });
		expect(portPlaceForModule('image')).toEqual({ place: 'alchemy', label: '灵感炼金 ›' });
		expect(portPlaceForModule('team')).toEqual({ place: 'gate', label: '星门讨伐 ›' });
		expect(portPlaceForModule('files')).toEqual({ place: 'base', label: '星港建设 ›' });
		expect(portPlaceForModule('answer')).toEqual({ place: 'port', label: '星港 ›' });
		expect(portPlaceForModule('discuss')).toEqual({ place: 'port', label: '星港 ›' });
	});

	it('covers every Digital City lot with a port room link and project dispatch prompt', () => {
		for (const lot of lots) {
			expect(LOT_PORT_PLACE[lot.id]).toBeTruthy();
			const text = lotDispatchPrompt(lot);
			expect(text).toContain('/officlaude ');
			expect(text).toContain(lot.project);
		}
		expect(buildingRealAction('cargo')?.href).toBe('/workspace/schedules');
		expect(buildingRealAction('lab')?.href).toBe('/workspace/images?tab=workbench');
		expect(buildingRealAction('forge')?.href).toBe('/teams');
		expect(buildingRealAction('unknown')).toBeNull();
	});

	it('matches hero partners to visible HaloWebUI chat models while preferring active gateway aliases', () => {
		const models = [
			{ id: 'hidden-gpt', name: 'Hidden GPT', info: { meta: { hidden: true } } },
			{ id: 'gpt-4o', name: 'GPT-4o' },
			{ id: 'gpt-5', name: 'GPT-5' },
			{ id: 'deepseek-chat', name: 'DeepSeek' },
			{ id: 'claude-sonnet', name: 'Claude Sonnet' }
		];
		expect(matchHeroModel('gpt', models, ['gpt-5'])).toEqual({ id: 'gpt-5', name: 'GPT-5' });
		expect(matchHeroModel('gpt', models)).toEqual({ id: 'gpt-4o', name: 'GPT-4o' });
		expect(matchHeroModel('deepseek', models)).toEqual({ id: 'deepseek-chat', name: 'DeepSeek' });
		expect(matchHeroModel('image', models)).toBeNull();
		expect(heroRealPage('image')?.href).toBe('/workspace/images?tab=workbench');
		expect(heroRealPage('index')?.href).toBe('/workspace/knowledge');
		expect(heroRealPage('jev')?.href).toBe('/auto');
		expect(HERO_RUNNER_CMD.claude).toBe('/officlaude ');
		expect(HERO_RUNNER_CMD.codex).toBe('/codex ');
		expect(HERO_RUNNER_CMD.agy).toBe('/offiagy ');
	});

	it('classifies real scheduled jobs into failed / running / ready / paused cleanly', () => {
		const base = {
			id: 'j1',
			name: '晨报',
			prompt: 'hi',
			schedule_display: '0 8 * * *',
			repeat: {},
			deliver: 'origin',
			enabled: true,
			state: 'scheduled',
			last_status: 'ok'
		} as unknown as HermesJob;
		expect(cargoControlState(base)).toBe('ready');
		expect(cargoControlState({ ...base, enabled: false })).toBe('paused');
		expect(cargoControlState({ ...base, state: 'running' })).toBe('running');
		expect(cargoControlState({ ...base, last_status: 'error' })).toBe('failed');
	});

	it('builds safe prefill-only dispatch payloads for every target including runner commands', () => {
		expect(OPS_TARGETS.map((t) => t.id)).toEqual([
			'chat',
			'auto',
			'answer',
			'discuss',
			'studio',
			'video',
			'teams',
			'runner'
		]);

		const runner = buildOpsDispatch('runner', '检查首页样式', { runner: 'codex', hermesModel: 'hermes-agent' });
		expect(runner).toEqual({
			to: 'chat',
			href: '/',
			text: '/codex 检查首页样式',
			models: ['hermes-agent']
		});

		const alreadySlash = buildOpsDispatch('runner', '/agy 跑一遍单测', { runner: 'officlaude' });
		expect(alreadySlash.text).toBe('/agy 跑一遍单测');

		const studio = buildOpsDispatch('studio', '  星际港口的清晨  ');
		expect(studio).toEqual({
			to: 'studio',
			href: '/workspace/images?tab=workbench',
			text: '星际港口的清晨',
			models: []
		});
	});

	it('writes handoff and invokes portGo when dispatching from 星港', async () => {
		const storage = makeStorage();
		const prevSession = (globalThis as { sessionStorage?: unknown }).sessionStorage;
		(globalThis as { sessionStorage?: unknown }).sessionStorage = storage;
		try {
			const go = vi.fn();
			const state = await dispatchFromPort(
				{ to: 'studio', text: '赛璐璐星空列车', ownerId: 'u1' },
				{ go, pathname: '/teams' }
			);
			expect(state).toBe('handoff');
			expect(go).toHaveBeenCalledWith('/workspace/images?tab=workbench');
			const taken = takeHandoff(storage, 'studio', { ownerId: 'u1' });
			expect(taken?.text).toBe('赛璐璐星空列车');
			expect(storage.getItem(HANDOFF_KEY)).toBeNull();
		} finally {
			(globalThis as { sessionStorage?: unknown }).sessionStorage = prevSession;
		}
	});

	it('formats deterministic default note titles for quick notes and day/week logs', () => {
		const d = new Date(2027, 0, 2, 20, 30, 0);
		expect(defaultNoteTitle('quick', d)).toBe('2027-01-02 星港随手记');
		expect(defaultNoteTitle('daylog', d)).toBe('2027-01-02 今天的航线');
		expect(defaultNoteTitle('weeklog', d)).toBe('2027-01-02 这周的航线');
	});

	it('extracts the first HTTP(S) URL cleanly and strips trailing punctuation', () => {
		expect(extractFirstUrl('帮我看这篇文章 https://example.com/a/b?x=1，重点是什么')).toBe(
			'https://example.com/a/b?x=1'
		);
		expect(extractFirstUrl('http://127.0.0.1:8080/health.')).toBe('http://127.0.0.1:8080/health');
		expect(extractFirstUrl('普通文字没有链接')).toBeNull();
	});

	it('filters and ranks AI memories with pinned first then newest first', () => {
		const rows = [
			{ id: 'm1', content: '喜欢中文简洁回答', pinned: false, updated_at: 200 },
			{ id: 'm2', content: '默认使用中文', pinned: true, updated_at: 100 },
			{ id: 'm3', content: '喜欢中文先给结论', pinned: false, updated_at: 300 },
			{ id: 'm4', content: '英文测试无关项', pinned: true, updated_at: 400 }
		];
		expect(filterMemoryMatches(rows, '中文').map((m) => m.id)).toEqual(['m2', 'm3', 'm1']);
		expect(filterMemoryMatches(rows, '', 2).map((m) => m.id)).toEqual(['m4', 'm2']);
	});

	it('normalizes both array and {items} knowledge base list payloads', () => {
		const fromArray = normalizeKnowledgeList([
			{
				id: 'kb-1',
				name: '架构文档',
				description: '核心设计',
				files: [{ id: 'f1', meta: { name: 'overview.md' } }, { id: 'f2', filename: 'api.md' }]
			},
			{ id: '', name: '无效项' }
		]);
		expect(fromArray).toEqual([
			{
				id: 'kb-1',
				name: '架构文档',
				description: '核心设计',
				files: [
					{ id: 'f1', name: 'overview.md' },
					{ id: 'f2', name: 'api.md' }
				]
			}
		]);
		expect(normalizeKnowledgeList({ items: [{ id: 'kb-2', name: '运维手册' }] })).toEqual([
			{ id: 'kb-2', name: '运维手册', description: '', files: [] }
		]);
		expect(normalizeKnowledgeList(null)).toEqual([]);
	});

	it('determines task inbox stop eligibility and partner probe aliases accurately', () => {
		expect(inboxItemStoppable({ id: 'runner:r1', bucket: 'running', stop_ref: null })).toBe(true);
		expect(inboxItemStoppable({ id: 'custom:1', bucket: 'running', stop_ref: 'ref-9' })).toBe(true);
		expect(inboxItemStoppable({ id: 'chat:c1', bucket: 'running', stop_ref: null })).toBe(false);
		expect(inboxItemStoppable({ id: 'runner:r1', bucket: 'ended', stop_ref: 'r1' })).toBe(false);

		expect(probeModelAliasFor({ lastModel: 'gpt-5', names: ['gpt-4o'], fallbackModelId: 'gpt-fallback' })).toBe('gpt-5');
		expect(probeModelAliasFor({ lastModel: '', names: ['claude-sonnet'], fallbackModelId: 'c1' })).toBe('claude-sonnet');
		expect(probeModelAliasFor({ lastModel: null, names: [], fallbackModelId: 'deepseek-chat' })).toBe('deepseek-chat');
		expect(probeModelAliasFor({})).toBe('');
	});

	it('matches blind-test taste winners to real chat and image models', () => {
		const chatModels = [
			{ id: 'hidden-m', name: 'Hidden', info: { meta: { hidden: true } } },
			{ id: 'gpt-5', name: 'GPT-5' },
			{ id: 'claude-sonnet', name: 'Claude Sonnet' }
		];
		expect(matchTasteChatModel({ key: shortOf('gpt-5'), name: '任意名' }, chatModels)).toEqual({
			id: 'gpt-5',
			name: 'GPT-5'
		});
		expect(matchTasteChatModel({ key: 'nomatch', name: 'Claude-Sonnet' }, chatModels)).toEqual({
			id: 'claude-sonnet',
			name: 'Claude Sonnet'
		});
		expect(matchTasteChatModel({ key: shortOf('hidden-m'), name: 'Hidden' }, chatModels)).toBeNull();

		const imgCandidates = [
			{ id: 'img-gpt', name: 'GPT Image', connection: 'c1', provider: 'openai' },
			{ id: 'img-banana', name: 'Nano Banana', connection: 'c2', provider: 'google' }
		];
		expect(matchTasteImageModel({ key: shortOf('img-banana'), name: '香蕉' }, imgCandidates)?.id).toBe('img-banana');
		expect(matchTasteImageModel({ key: 'other', name: 'GPT Image' }, imgCandidates)?.id).toBe('img-gpt');
		expect(matchTasteImageModel({ key: 'missing', name: '无此模型' }, imgCandidates)).toBeNull();
	});

	it('normalizes chat search hits, builds weekly award notes, and maps feat actions', () => {
		const chats = normalizeChatHits(
			[
				{ id: 'c1', title: '架构讨论', updated_at: 200 },
				{ id: 'c1', title: '重复项', updated_at: 100 },
				{ id: 'c2', title: '', updated_at: 150 }
			],
			new Set(['c1']),
			5
		);
		expect(chats).toEqual([
			{ id: 'c1', title: '架构讨论', updated_at: 200, pinned: true },
			{ id: 'c2', title: '未命名对话', updated_at: 150, pinned: false }
		]);

		const note = buildWeeklyAwardNote(
			{
				key: '2026-12-28',
				dates: '12.28 – 1.3',
				total: 18,
				by: [10, 5, 3],
				hours: 9,
				order: [0, 1, 2],
				awards: [
					{ id: 'steady', name: '全勤奖', text: '7 天都在出勤' },
					{ id: 'deep', name: '深挖奖', text: '一趟做了 80 个动作' },
					{ id: 'quick', name: '快手奖', text: '一般 5 分钟就交活' }
				],
				records: ['单周新高 18 件'],
				change: 4
			},
			['Claude', 'Codex', 'AGY']
		);
		expect(note.title).toContain('2026-12-28');
		expect(note.content).toContain('**18 件**（较前一周 +4 件）');
		expect(note.content).toContain('单周新高 18 件');
		expect(note.content).toContain('**Claude**（10 件）：全勤奖');

		expect(featActionFor('paint')).toEqual({ label: '去生图工作台 ›', href: '/workspace/images?tab=workbench' });
		expect(featActionFor('port')).toEqual({ label: '去星港建设 ›', place: 'base' });
		expect(featActionFor('nonexistent')).toBeNull();
	});

	it('builds pilot commands, recent pilot voyages, prompt specs, and active team summaries', () => {
		expect(PILOT_RUNNER_CMD).toEqual(['/officlaude ', '/codex ', '/offiagy ']);
		const trips = pilotRecentVoyages(
			[
				{ id: 'v1', agent: 'officlaude', at: 100, title: '旧任务' },
				{ id: 'v2', agent: 'codex', at: 300, title: 'Codex 任务' },
				{ id: 'v3', agent: 'officlaude', at: 400, title: '最新修复' },
				{ id: 'v4', agent: 'officlaude', at: 500 }
			],
			0,
			2
		);
		expect(trips.map((v) => v.id)).toEqual(['v3', 'v1']);

		const spec = promptSaveSpec('/codex 检查所有路由边界条件\n输出清单', '', 123456);
		expect(spec).toEqual({
			name: '检查所有路由边界条件',
			command: 'port-2n9c',
			content: '/codex 检查所有路由边界条件\n输出清单'
		});
		expect(promptSaveSpec('   ')).toBeNull();

		const prompts = filterPromptMatches(
			[
				{ id: 'p1', name: '代码体检', command: 'review', content: '查边界条件' },
				{ id: 'p2', name: '部署核对', command: 'ship', content: '查健康接口' },
				{ id: 'p3', name: '空提示', command: 'empty', content: '   ' }
			],
			'review'
		);
		expect(prompts.map((p) => p.id)).toEqual(['p1']);

		const active = normalizeActiveTeams({
			teams: [
				{ id: 't-done', title: '已完成', goal: '', status: 'cancelled', task_count: 2 } as never,
				{ id: 't-run', title: '执行中任务', goal: '', status: 'running', updated_at: 300, task_count: 4, progress: { done: 2, running: 1, attention: 0 } } as never,
				{ id: 't-wait', title: '待审方案', goal: '', status: 'plan_ready', updated_at: 200, task_count: 3, plan: { project: { name: 'HaloWebUI' } } } as never
			]
		});
		expect(active.map((t) => ({ id: t.id, approvable: t.approvable, project: t.project, done: t.doneCount }))).toEqual([
			{ id: 't-wait', approvable: true, project: 'HaloWebUI', done: 0 },
			{ id: 't-run', approvable: false, project: '', done: 2 }
		]);
	});

	it('provides pipe hint & undo helpers, text-to-alchemy extraction, near-secret missingId, and Arena note/continuation exports', () => {
		const b = boardOf(0);
		const hinted = hintTileOf(b);
		expect(hinted).toBeGreaterThanOrEqual(0);
		expect(tileAligned(b.base[hinted], b.turns[hinted])).toBe(false);
		const beforeTurns = b.turns[hinted];
		b.turns[hinted] += 1;
		const hist = [hinted];
		expect(undoTurn(b, hist)).toBe(hinted);
		expect(b.turns[hinted]).toBe(beforeTurns);
		expect(hist).toEqual([]);

		// Text-to-alchemy extraction & nearSecret missingId
		const extracted = extractCardsFromText('霓虹雨夜里的赛博猫武士与星尘', alchemyCards);
		expect(extracted.ids.length).toBeGreaterThanOrEqual(3);
		expect(extracted.pot.who).toBe('who-1');

		const secret = alchemySecrets[0];
		const partial = secret.need.slice(0, secret.need.length - 1);
		const expectedMissing = secret.need[secret.need.length - 1];
		const near = nearSecretOf(partial, new Set(alchemyCards.map((c) => c.id)), []);
		expect(near?.missingId).toBe(expectedMissing);
		expect(near?.missingOwned).toBe(true);

		// Arena note & continuation prompt
		const bout = {
			question: 'SQLite WAL 模式在 Docker 卷下有哪些坑？',
			sides: [
				{ model: 'gpt-5', label: 'GPT-5', text: '注意不要用网络文件系统挂载，确保同机读写。' },
				{ model: 'claude-sonnet', label: 'Claude', text: '备份要用 online backup API，避免直接拷文件。' }
			]
		};
		const winNote = buildArenaNote(bout, 1, new Date(2027, 0, 2));
		expect(winNote.title).toContain('2027-01-02 Claude');
		expect(winNote.content).toContain('胜出模型：**Claude**');
		expect(winNote.content).toContain('online backup API');

		const tieNote = buildArenaNote(bout, 'tie', new Date(2027, 0, 2));
		expect(tieNote.title).toContain('擂台平局');
		expect(tieNote.content).toContain('GPT-5');
		expect(tieNote.content).toContain('Claude');

		const cont = buildArenaContinuePrompt(bout, 0);
		expect(cont).toContain('SQLite WAL');
		expect(cont).toContain('不要用网络文件系统');
	});

	it('Batch 6: fixes video route, adds auto/video targets, filters steerable Hermes runs, and formats Cargo executions/notes/resend', () => {
		// Fixed real route (/workspace/videos, not 404 /workspace/video)
		expect(featActionFor('film')?.href).toBe('/workspace/videos');
		expect(featActionFor('hunt')?.href).toBe('/workspace/videos');

		// Full workbench coverage in PortOpsSheet
		const targetIds = OPS_TARGETS.map((t) => t.id);
		expect(targetIds).toEqual(expect.arrayContaining(['chat', 'auto', 'answer', 'discuss', 'studio', 'video', 'teams', 'runner']));
		expect(buildOpsDispatch('auto', '帮我分流这道题')).toEqual({
			to: 'auto',
			href: '/auto',
			text: '帮我分流这道题',
			models: []
		});
		expect(buildOpsDispatch('video', '海边日落航拍 5 秒')).toEqual({
			to: 'video',
			href: '/workspace/videos',
			text: '海边日落航拍 5 秒',
			models: []
		});

		// Steerable Hermes runs exclude approval-blocked runs & deduplicate
		const steerable = steerableRunsOf([
			{ chat_id: 'c1', message_id: 'm1', run_id: 'r1', started_at: 100, title: '重构计划', steers: 0 },
			{ chat_id: 'c1', message_id: 'm1', run_id: 'r1', started_at: 100, title: '重复', steers: 0 },
			{ chat_id: 'c2', message_id: 'm2', run_id: 'r2', started_at: 101, title: '等审批', awaiting_approval: true },
			{ chat_id: 'c3', run_id: 'r3', started_at: 102, title: '缺 message_id' }
		]);
		expect(steerable).toEqual([
			{ chat_id: 'c1', message_id: 'm1', run_id: 'r1', title: '重构计划', steers: 0 }
		]);

		// Cargo output resend eligibility + execution timeline + note export
		expect(canResendJobOutput({ deliver: 'telegram:1234' }, { name: 'out.md' })).toBe(true);
		expect(canResendJobOutput({ deliver: 'origin' }, { name: 'out.md' })).toBe(true);
		expect(canResendJobOutput({ deliver: 'local' }, { name: 'out.md' })).toBe(false);
		expect(canResendJobOutput({ deliver: 'telegram:1234' }, { name: '' })).toBe(false);

		const execs = normalizeJobExecutions(
			[
				{
					status: 'completed',
					source: 'builtin',
					claimed_at: null,
					started_at: '2027-01-02T08:00:00+08:00',
					finished_at: '2027-01-02T08:01:00+08:00',
					scheduled_at: null,
					delivery: 'delivered',
					error: null
				},
				{
					status: 'failed',
					source: 'direct',
					claimed_at: null,
					started_at: '2027-01-01T21:00:00+08:00',
					finished_at: null,
					scheduled_at: null,
					delivery: 'failed',
					error: 'timeout'
				}
			],
			4
		);
		expect(execs).toHaveLength(2);
		expect(execs[0]).toMatchObject({ status: 'ok', label: '成功', sourceLabel: '定时' });
		expect(execs[1]).toMatchObject({ status: 'failed', label: '失败', sourceLabel: '手动', error: 'timeout' });

		const note = buildJobOutputNote({ name: '早报巡检', schedule_display: '每天 08:00' }, '一切正常', new Date(2027, 0, 2));
		expect(note.title).toBe('2027-01-02 定时产出：早报巡检');
		expect(note.content).toContain('每天 08:00');
		expect(note.content).toContain('一切正常');
	});

	it('Batch 7: validates and builds quick real Hermes scheduled job payloads for Cargo', () => {
		expect(buildQuickCargoJob({ name: '', prompt: 'check', frequency: 'daily', time: '09:00' })).toEqual({
			error: '先给这条新航线起个名字'
		});
		expect(buildQuickCargoJob({ name: '早报', prompt: '   ', frequency: 'daily', time: '09:00' })).toEqual({
			error: '写一句定时要执行的内容'
		});
		expect(buildQuickCargoJob({ name: '高频', prompt: 'ping', frequency: 'every', every: 2, unit: 'm' })).toHaveProperty('error');

		const daily = buildQuickCargoJob({
			name: '每日巡检',
			prompt: '检查线上健康',
			frequency: 'daily',
			time: '08:30',
			deliver: 'telegram:9988'
		});
		expect(daily).toEqual({
			fields: {
				name: '每日巡检',
				schedule: '30 8 * * *',
				prompt: '检查线上健康',
				deliver: 'telegram:9988'
			}
		});

		const interval = buildQuickCargoJob({
			name: '每两小时同步',
			prompt: '同步记录',
			frequency: 'every',
			every: 2,
			unit: 'h'
		});
		expect(interval).toEqual({
			fields: {
				name: '每两小时同步',
				schedule: 'every 2h',
				prompt: '同步记录',
				deliver: 'local'
			}
		});
	});

	it('Batch 8: formats Link Digest notes, Hermes gateway platforms, and recent error briefs', () => {
		const note = buildDigestNote(
			{
				title: '深入理解 SQLite WAL',
				url: 'https://example.com/wal',
				source: 'Blog',
				author: 'Alice',
				text: '## 核心结论\n- WAL 允许并发读'
			},
			new Date(2027, 0, 2)
		);
		expect(note.title).toBe('2027-01-02 链接要点：深入理解 SQLite WAL');
		expect(note.content).toContain('> Blog · Alice · https://example.com/wal');
		expect(note.content).toContain('WAL 允许并发读');

		const platforms = normalizeGatewayPlatforms([
			{ id: 'telegram', label: 'Telegram', state: 'connected', enabled: true, configured: true, switchable: true, error: null },
			{ id: 'qq', label: 'QQ', state: 'disconnected', enabled: false, configured: true, switchable: true, error: '' },
			{ id: 'discord', label: 'Discord', state: 'error', enabled: true, configured: true, switchable: false, error: 'token expired' }
		]);
		expect(platforms).toEqual([
			{ id: 'telegram', label: 'Telegram', connected: true, enabled: true, switchable: true, stateLabel: '在线', error: '' },
			{ id: 'qq', label: 'QQ', connected: false, enabled: false, switchable: true, stateLabel: '已关闭', error: '' },
			{ id: 'discord', label: 'Discord', connected: false, enabled: true, switchable: false, stateLabel: '异常', error: 'token expired' }
		]);

		const errs = normalizeHermesErrors(
			[
				{ at: '2027-01-02T20:00:00Z', logger: 'gateway.tg', message: 'timeout', count: 3 },
				{ at: '2027-01-02T19:50:00Z', detail: 'fallback detail' }
			],
			1
		);
		expect(errs).toEqual([{ at: '2027-01-02T20:00:00Z', logger: 'gateway.tg', message: 'timeout', count: 3 }]);
	});

	it('Batch 9: formats home PC status briefs and deterministic Obsidian DayLog journal entries', () => {
		expect(pcStatusBrief({ state: 'ready', checkedAt: 100 })).toMatchObject({
			state: 'ready',
			online: true,
			label: '在线就绪'
		});
		expect(pcStatusBrief({ state: 'off', checkedAt: 100 })).toMatchObject({
			state: 'off',
			online: false,
			label: '离线 / 休眠'
		});
		expect(pcStatusBrief({ state: 'on-no-ssh', checkedAt: 100 }).label).toBe('开机未通 SSH');
		expect(pcStatusBrief(null).state).toBe('unknown');

		expect(buildDayLogVaultEntry('标题', '   ', '2027-01-02-d', ['a'])).toBeNull();
		const entryA = buildDayLogVaultEntry('2027-01-02 今天的航线', '- 完成了第 9 批', '2027-01-02-d', ['b', 'a']);
		const entryB = buildDayLogVaultEntry('2027-01-02 今天的航线', '- 完成了第 9 批', '2027-01-02-d', ['a', 'b']);
		expect(entryA).toEqual(entryB);
		expect(entryA?.key).toBe('orbit-daylog:2027-01-02-d:a,b');
	});
});

describe('收件箱与方案', () => {
	it('lists nothing twice, and no team that stands in the queue already', () => {
		const row = (id: string) => ({ id }) as never;
		const rows = inboxRows({ attention: [row('team:t1'), row('a')], running: [row('a'), row('b')], ended: [row('b'), row('c'), row('d')] }, [{ id: 't1' }], 2);
		expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
	});
	it('says what a plan will do and who does it, and refuses an empty one', () => {
		const tasks = Array.from({ length: 10 }, (_, i) => ({ key: `k${i}`, title: `第 ${i} 件`, description: '', member: '甲', depends_on: [] }));
		const plan = { title: '', summary: ' 先查 ', members: [{ name: '甲', role: '', executor: 'codex' }], tasks };
		const brief = teamPlanBrief({ id: 't', plan: plan as never });
		expect(brief).toMatchObject({ id: 't', summary: '先查', more: 2 });
		expect(brief.tasks[0]).toEqual({ title: '第 0 件', who: '甲 · codex' });
		expect(() => teamPlanBrief({ id: 't', plan: null })).toThrow();
	});
	it('has somebody with a face behind every way out', () => {
		for (const t of OPS_TARGETS) expect(existsSync(`static/static/port/hface-${t.hero}.webp`), t.id).toBe(true);
	});
});
