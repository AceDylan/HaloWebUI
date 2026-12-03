import { describe, expect, it } from 'vitest';

import { runnerLabel } from '../model';

import {
	crewTone,
	effortOf,
	currentNode,
	deployPipeline,
	freePipeline,
	layerPipeline,
	nodePosition,
	pipelineSummary,
	planPipeline,
	runLine,
	stepLabelOf,
	strategySummary,
	switchReasonOf,
	taskStep,
	uniqueEngines,
	workPipeline,
	backupOf,
	deployAuditOf,
	lastSwitch,
	needsRunner,
	noFixNeeded,
	pausesOnFail,
	previewPipeline,
	stepRunOf,
	strategyOf,
	strategyPreset,
	switchesOf,
	switchLine,
	type WorkProfileLike
} from './deck';

const profile = (flags: Partial<WorkProfileLike> = {}): WorkProfileLike => ({
	plan_review: false,
	dual_plan: false,
	plan_approval: false,
	ui_review: false,
	split_dev: false,
	codex_review: false,
	steps: {
		plan: { runner: 'offiagy' },
		plan_review: { runner: 'officlaude' },
		dev: { runner: 'codex' },
		frontend: { runner: 'offiagy' },
		review: { runner: 'officlaude' }
	},
	...flags
});

const task = (id: string, member: string, executor: string, parents: string[] = [], title = id) => ({
	id,
	key: id.toUpperCase(),
	seq: Number(id.replace(/\D/g, '')) || 0,
	title,
	member,
	executor,
	parents
});

describe('engines and run lines', () => {
	it('lists each engine family once, in order', () => {
		expect(uniqueEngines(['officlaude', 'cchclaude', 'codex', null, 'offiagy', 'agy'])).toEqual([
			'officlaude',
			'codex',
			'offiagy'
		]);
	});

	it('says who runs it on what, without a second effort', () => {
		expect(runLine('codex', 'gpt-5.5', 'xhigh')).toBe('codex · gpt-5.5 (xhigh)');
		expect(runLine('codex', 'gpt-5.5 (xhigh)', 'xhigh')).toBe('codex · gpt-5.5 (xhigh)');
		expect(runLine('officlaude', '', '')).toBe('官方 Claude');
		expect(runLine(null, '', 'high')).toBe('强度 high');
		expect(runLine(null, '', '')).toBe('');
	});

	it('reads one colour per state', () => {
		expect(crewTone('running')).toBe('run');
		expect(crewTone('waiting_user')).toBe('user');
		expect(crewTone('failed')).toBe('fail');
		expect(crewTone('waiting_deps')).toBe('wait');
		expect(crewTone('done')).toBe('done');
		expect(crewTone('stopped')).toBe('stop');
		expect(crewTone(undefined)).toBe('idle');
	});
});

describe('fields the backend is adding', () => {
	it('is empty when they are missing, never a placeholder', () => {
		expect(strategySummary(null, {}, { strategy: '  ' })).toBe('');
		expect(taskStep({})).toBeNull();
		expect(switchReasonOf({})).toBe('');
	});

	it('reads them where they come', () => {
		expect(strategySummary(null, { strategy: { summary: '先规划后并行' } })).toBe('先规划后并行');
		// Hermes' strategy_brief on the snapshot / HaloWebUI's work_strategy on the team record
		expect(
			strategySummary({
				strategy: {
					preset_label: '深度多模型',
					flow: 'AGY 出规划 → …',
					review: { fix_by: 'author', text: '原作者修 · 复审 1 轮' },
					audit: { enabled: true, text: '交付前独立审查（codex，最多 2 轮）' }
				}
			})
		).toBe('深度多模型 · 审修：原作者修 · 复审 1 轮 · 交付前独立审查（codex，最多 2 轮）');
		expect(
			strategySummary({ work_strategy: { preset_label: '快速精简', review: { text: '审阅者直接修' }, audit: { enabled: false, text: 'x' } } })
		).toBe('快速精简 · 审修：审阅者直接修');
		expect(taskStep({ step: 'dev', step_label: '后端 / 全栈开发' })).toEqual({ key: 'dev', label: '开发', full: '后端 / 全栈开发' });
		expect(taskStep({ step: 'x', step_label: '自定义' })).toEqual({ key: 'x', label: '自定义', full: '自定义' });
		expect(effortOf({ settings: { model: 'gpt-6.2', effort: 'xhigh' } })).toBe('xhigh');
		expect(switchReasonOf({ runner_note: 'officlaude 额度用完' })).toBe('officlaude 额度用完');
	});

	it('a task that says its step names its node', () => {
		const nodes = layerPipeline(
			[
				{ id: 'a', key: 'T1', seq: 1, title: 'AGY 出规划', member: 'p', executor: 'offiagy', parents: [], step: 'plan', step_label: '规划 / 方案顾问' },
				{ id: 'b', key: 'T2', seq: 2, title: 'Codex 写成块后端', member: 'd', executor: 'codex', parents: ['a'], step: 'fix' }
			],
			new Map()
		);
		expect(nodes.map((n) => n.label)).toEqual(['规划', '修复']);
		expect(nodes[0].title).toContain('【规划 / 方案顾问】');
	});
});

describe('the pipeline of a /work preset', () => {
	it('fast: plan, develop, review and fix, ship', () => {
		const nodes = workPipeline(profile());
		expect(nodes.map((n) => n.key)).toEqual(['plan', 'dev', 'review', 'ship']);
		expect(nodes[0].engines).toEqual(['offiagy']);
		expect(nodes.every((n) => n.state === 'pending')).toBe(true);
	});

	it('deep: survey, two plans, merged and signed off, design, backend then frontend, Codex review', () => {
		const nodes = workPipeline(
			profile({ dual_plan: true, plan_approval: true, ui_review: true, split_dev: true, codex_review: true })
		);
		expect(nodes.map((n) => n.key)).toEqual([
			'survey',
			'dual_plan',
			'plan_review',
			'design',
			'backend',
			'frontend',
			'review',
			'codex_review',
			'ship'
		]);
		expect(nodes[2].label).toBe('合成并拍板');
		expect(nodes[1].engines).toEqual(['officlaude', 'offiagy']);
	});

	it('a runner picked for a family replaces the family’s', () => {
		const nodes = workPipeline(profile({ plan_review: true }), { claude: 'cchclaude' });
		expect(nodes.find((n) => n.key === 'plan_review')?.engines).toEqual(['cchclaude']);
		expect(nodes.find((n) => n.key === 'dev')?.engines).toEqual(['codex']);
	});

	it('free collaboration: approval is skipped when it starts at once', () => {
		expect(freePipeline().map((n) => n.state)).toEqual(['pending', 'pending', 'pending', 'pending', 'pending']);
		expect(freePipeline({ autoStart: true })[1]).toMatchObject({ label: '直接开始', state: 'skipped' });
	});
});

describe('a team’s tasks as a chain', () => {
	const tasks = [
		task('t1', 'agy-planner', 'offiagy', [], 'AGY 出规划'),
		task('t2', 'plan-reviewer', 'officlaude', ['t1'], '审阅规划并定稿'),
		task('t3', 'codex-dev', 'codex', ['t2'], 'Codex 写成块后端'),
		task('t4', 'frontend-dev', 'offiagy', ['t2'], 'AGY 写前端')
	];
	const states = new Map([
		['t1', { status: 'done', sub_status: 'done' }],
		['t2', { status: 'done', sub_status: 'done' }],
		['t3', { status: 'running', sub_status: 'running' }],
		['t4', { status: 'todo', sub_status: 'waiting_deps' }]
	]);

	it('one node per dependency layer, the stage filter’s ids, its runners and state', () => {
		const nodes = layerPipeline(tasks, states);
		expect(nodes.map((n) => n.key)).toEqual(['layer-0', 'layer-1', 'layer-2']);
		expect(nodes[0]).toMatchObject({ label: '出规划', sub: 'agy-planner', engines: ['offiagy'], state: 'done' });
		expect(nodes[2]).toMatchObject({ label: '2 项并行', state: 'active', meter: { done: 0, total: 2 } });
		expect(nodes[2].engines).toEqual(['codex', 'offiagy']);
		expect(nodes[2].taskIds).toEqual(['t3', 't4']);
	});

	it('a member waiting for you makes its step wait; a failure shows', () => {
		const ask = new Map(states).set('t3', { status: 'blocked', sub_status: 'waiting_user' });
		expect(layerPipeline(tasks, ask)[2].state).toBe('waiting');
		const fail = new Map(states).set('t4', { status: 'blocked', sub_status: 'failed' });
		expect(layerPipeline(tasks, fail)[2].state).toBe('failed');
	});

	it('the deploy pipeline is the last node once there, and 发布 waits for it when it ships', () => {
		const nodes = layerPipeline(tasks, states, {
			status: 'running',
			steps: [
				{ key: 'merge', label: '合并', status: 'done' },
				{ key: 'ci', label: '等待 CI', status: 'running' }
			]
		});
		expect(nodes.at(-1)).toMatchObject({ key: 'deploy', label: '发布', state: 'active', sub: '推送部署中' });
		expect(layerPipeline(tasks, states, null, { ship: true }).at(-1)).toMatchObject({ key: 'deploy', state: 'pending' });
	});

	it('where it is: the step at work, its place in the chain', () => {
		const nodes = layerPipeline(tasks, states);
		expect(currentNode(nodes)?.key).toBe('layer-2');
		expect(nodePosition(nodes)).toEqual({ index: 3, total: 3 });
		expect(pipelineSummary(nodes)).toMatchObject({ pos: '03/03', label: '2 项并行' });
		const fresh = layerPipeline(tasks, new Map());
		expect(nodePosition(fresh).index).toBe(0);
	});

	it('a plan before it runs: its layers, who runs each, shipping when it changes a project', () => {
		const nodes = planPipeline(
			{
				tasks: [
					{ key: 'T1', title: 'AGY 出规划', description: '', member: 'a', depends_on: [] },
					{ key: 'T2', title: '写后端', description: '', member: 'b', depends_on: ['T1'] }
				],
				members: [],
				project: { name: 'HaloWebUI', path: '/root/HaloWebUI' } as never,
				repo_change: true
			},
			(m) => (m === 'a' ? 'offiagy' : 'codex')
		);
		expect(nodes.map((n) => [n.key, n.label, n.engines?.[0]])).toEqual([
			['layer-0', '出规划', 'offiagy'],
			['layer-1', '写后端', 'codex'],
			['deploy', '发布', undefined]
		]);
		expect(stepLabelOf('Codex 写成块后端')).toBe('写成块后端');
	});
});

describe('the deploy pipeline', () => {
	it('marks where a failed run stopped; the steps after it wait', () => {
		const nodes = deployPipeline({
			status: 'failed',
			steps: [
				{ key: 'merge', label: '合并', status: 'done' },
				{ key: 'ci', label: '等待 CI', status: 'running' },
				{ key: 'deploy', label: '部署', status: 'pending' }
			]
		});
		expect(nodes.map((n) => n.state)).toEqual(['done', 'failed', 'pending']);
	});

	it('nothing when there is no pipeline', () => {
		expect(deployPipeline(null)).toEqual([]);
	});

	it('its review step says who reviews and the round, not the planned name in its label', () => {
		const nodes = deployPipeline({
			status: 'running',
			steps: [
				{ key: 'review', label: '交付前独立审查（Codex，最多 2 轮）', status: 'running', detail: '第 2/2 轮 cchclaude 审查中' },
				{ key: 'merge', label: '合并到主分支', status: 'pending' }
			],
			audit: { reviewer: 'cchclaude', label: 'cchclaude', rounds: 2 }
		} as never);
		expect(nodes[0]).toMatchObject({ key: 'review', label: '独立审查', engines: ['cchclaude'], sub: '第 2/2 轮', state: 'active' });
		expect(nodes[0].title).toContain('交付前独立审查（Codex，最多 2 轮）');
		expect(nodes[1]).toMatchObject({ key: 'merge', label: '合并到主分支', state: 'pending' });
	});
});

// --- the /work strategy fields (shapes copied from a team the plugin built and ran: work_strategy.build,
// teams.snapshot, deploy.public_state — see docs/work-strategy.md §7)

const liveStrategy = {
	version: 2,
	preset: '',
	preset_label: '默认工作流',
	command: '/work',
	flow: 'offiagy（不行换 agy） 出规划 → … → 提交推送部署清理',
	review: { fix_by: 'author', fix_by_label: '原作者修', split: 'separate', split_effective: 'separate', rounds: 2, text: '原作者修 · 前后端分开修 · 复审 2 轮' },
	audit: {
		enabled: true,
		rounds: 2,
		split: 'together',
		split_effective: 'together',
		text: '交付前独立审查（Codex·gpt-6.2-astra (high)，最多 2 轮）',
		reviewer: { key: 'audit', label: '交付前独立审查', runner: 'codex', fallback: ['cchclaude'], model: 'gpt-6.2-astra', effort: 'high', on_fail: 'fallback', locked: '', executor: 'codex' },
		fixer: { key: 'audit_fix', runner: 'officlaude', auto: 'claude', executor: '', locked: '' },
		fixer_frontend: null
	},
	roles: {
		review: { key: 'review', label: '审阅修复', runner: 'officlaude', fallback: ['cchclaude'], model: 'opus', effort: 'high', on_fail: 'fallback', seat_label: '审阅席', locked: '', executor: 'officlaude' },
		plan: { key: 'plan', label: '规划 / 方案顾问', runner: 'offiagy', fallback: ['agy'], model: '', effort: '', on_fail: 'fallback', locked: '', executor: 'offiagy' },
		frontend: { key: 'frontend', label: '前端开发', runner: 'cchclaude', fallback: ['anyclaude'], model: 'opus', effort: 'high', on_fail: 'pause', locked: '', executor: 'cchclaude' },
		dev: { key: 'dev', label: '后端 / 全栈开发', runner: 'codex', fallback: [], model: 'gpt-6.2-astra', effort: 'xhigh', on_fail: 'fallback', locked: 'cchclaude', executor: 'cchclaude' }
	}
};

describe('the /work strategy', () => {
	it('reads Hermes’ brief, roles in run order; a runner the command named runs on its defaults', () => {
		const s = strategyOf({ strategy: liveStrategy });
		expect(s).toMatchObject({
			presetLabel: '默认工作流',
			review: { text: '原作者修 · 前后端分开修 · 复审 2 轮', fixBy: 'author', separate: true, rounds: 2 },
			audit: { rounds: 2, runner: 'codex', model: 'gpt-6.2-astra', effort: 'high' }
		});
		expect(s?.roles.map((r) => r.key)).toEqual(['plan', 'dev', 'frontend', 'review']);
		expect(s?.roles.find((r) => r.key === 'frontend')).toMatchObject({ pause: true, fallback: ['anyclaude'] });
		expect(s?.roles.find((r) => r.key === 'dev')).toMatchObject({ runner: 'cchclaude', model: '', effort: '', fallback: [] });
	});

	it('reads HaloWebUI’s brief on the team record, the roles from the plan', () => {
		const record = {
			work_strategy: {
				preset: 'deep',
				preset_label: '深度多模型',
				flow: 'x',
				review: { fix_by: 'reviewer', fix_by_label: '审阅者直接修', split_effective: 'together', rounds: 0, text: '审阅者直接修' },
				audit: { enabled: true, rounds: 3, text: '交付前独立审查（officlaude，最多 3 轮）', reviewer: 'officlaude', model: 'opus' }
			}
		};
		expect(strategyOf(record)?.audit).toMatchObject({ runner: 'officlaude', model: 'opus', rounds: 3 });
		expect(strategyOf(record)?.roles).toEqual([]);
		expect(strategyOf(record, { strategy: liveStrategy })?.roles.length).toBe(4);
		expect(strategyPreset(record)).toBe('深度多模型');
		expect(strategySummary(record)).toBe('深度多模型 · 审修：审阅者直接修 · 交付前独立审查（officlaude，最多 3 轮）');
	});

	it('a team that is not /work has none: null, empty, never a placeholder', () => {
		expect(strategyOf(null, {}, { work_strategy: null }, { strategy: 'x' })).toBeNull();
		expect(strategyPreset({ work_strategy: null })).toBe('');
		expect(strategyOf({ strategy: { audit: { enabled: false, text: 'x' } } })).toBeNull();
	});
});

describe('a step’s runner, model and effort', () => {
	it('once it ran: the run’s own label (the effort in it once)', () => {
		const t = { executor: 'codex', model: 'gpt-6.2-astra (xhigh)', settings: { model: 'gpt-6.2-astra', effort: 'xhigh' }, current_run: { runner_args: { model: 'gpt-6.2-astra', effort: 'xhigh' } } };
		const run = stepRunOf(t)!;
		expect(run).toEqual({ runner: 'codex', model: 'gpt-6.2-astra (xhigh)', effort: 'xhigh', planned: false });
		expect(runLine(run.runner, run.model, run.effort)).toBe('codex · gpt-6.2-astra (xhigh)');
		expect(stepRunOf({ executor: 'cchclaude', current_run: { runner_args: { effort: 'high' } } })).toEqual({ runner: 'cchclaude', model: '', effort: 'high', planned: false });
	});

	it('before it runs: what the step is set to, marked planned; nothing set, the runner alone', () => {
		expect(stepRunOf({ executor: 'officlaude', model: '', settings: { model: 'opus', effort: 'high' } })).toEqual({ runner: 'officlaude', model: 'opus', effort: 'high', planned: true });
		expect(stepRunOf({ executor: 'officlaude' })).toEqual({ runner: 'officlaude', model: '', effort: '', planned: false });
		// a member: its runner's settings
		expect(stepRunOf(null, { executor: 'codex', runner_settings: { codex: { effort: 'xhigh' } } })).toEqual({ runner: 'codex', model: '', effort: 'xhigh', planned: true });
		expect(stepRunOf(null, {})).toBeNull();
	});

	it('a step set to pause, and its backups', () => {
		expect(pausesOnFail({ on_fail: 'pause' })).toBe(true);
		expect(pausesOnFail({})).toBe(false);
		expect(backupOf({ on_fail: 'pause', backup: ['anyclaude', '', 3] })).toEqual(['anyclaude']);
		expect(backupOf(null)).toEqual([]);
	});
});

describe('runner switches', () => {
	const moved = { executor: 'agy', status: 'done', sub_status: 'done', trail: [{ from: 'offiagy', to: 'agy', reason: 'offiagy 现在不可用（未登录）', phase: 'plan', at: 1 }] };
	const paused = {
		executor: 'cchclaude',
		status: 'blocked',
		sub_status: 'failed',
		on_fail: 'pause',
		trail: [{ from: 'cchclaude', to: null, reason: '指定的执行来源不可用（cchclaude；这一步设为不可用时暂停问你，备用可选 anyclaude，请选择执行来源后重试）', phase: 'plan', at: 2 }]
	};

	it('who to whom, and why', () => {
		expect(switchesOf(moved)).toHaveLength(1);
		expect(lastSwitch(moved)).toMatchObject({ from: 'offiagy', to: 'agy' });
		expect(switchReasonOf(moved)).toBe('offiagy 现在不可用（未登录）');
		expect(switchLine({ from: 'codex', to: null })).toContain('等你换');
		expect(switchesOf({ trail: [null, { to: 'x' }] })).toEqual([]);
	});

	it('stopped with nowhere to go: it needs you, until it moves on', () => {
		expect(needsRunner(paused)).toBe(true);
		expect(needsRunner(moved)).toBe(false);
		expect(needsRunner(paused, { status: 'running', sub_status: 'running' })).toBe(false);
		expect(needsRunner({ ...paused, trail: [...paused.trail, { from: 'cchclaude', to: 'anyclaude', reason: '', phase: 'user', at: 3 }] })).toBe(false);
	});
});

describe('the /work review loop in the chain', () => {
	const t = (id: string, step: string, parents: string[], extra: Record<string, unknown> = {}) => ({
		id,
		key: id.toUpperCase(),
		seq: Number(id.slice(1)),
		title: id,
		member: step,
		executor: 'codex',
		parents,
		step,
		...extra
	});
	// review → backend + frontend fix → re-review → fix → re-review (author fixes, separately, 2 rounds)
	const loop = [
		t('t1', 'plan', []),
		t('t2', 'dev', ['t1']),
		t('t3', 'frontend', ['t2']),
		t('t4', 'review', ['t3']),
		t('t5', 'fix', ['t4']),
		t('t6', 'fix_frontend', ['t4']),
		t('t7', 'review', ['t5', 't6']),
		t('t8', 'fix', ['t7'], { result: '无需修复' }),
		t('t9', 'fix_frontend', ['t7'], { result: '【前端】无需修复：没有归我修的问题' }),
		t('t10', 'review', ['t8', 't9'])
	];

	it('审阅 → 修复 (apart: its meter) → 复审, numbered when it goes round twice', () => {
		const nodes = layerPipeline(loop, new Map());
		expect(nodes.map((n) => n.label)).toEqual(['规划', '后端开发', '前端开发', '审阅', '修复·1', '复审·1', '修复·2', '复审·2']);
		expect(nodes[4].meter).toEqual({ done: 0, total: 2 });
	});

	it('the reviewer fixing it itself stays 审阅修复', () => {
		const nodes = layerPipeline([t('t1', 'dev', []), t('t2', 'review', ['t1'])], new Map());
		expect(nodes.map((n) => n.label)).toEqual(['开发', '审阅修复']);
	});

	it('a fix with nothing to fix is a light skip', () => {
		const done = new Map(loop.map((x) => [x.id, { status: 'done', sub_status: 'done' }]));
		const nodes = layerPipeline(loop, done);
		expect(nodes[6]).toMatchObject({ state: 'skipped', sub: '无需修复' });
		expect(nodes[4].state).toBe('done');
		expect(noFixNeeded({ step: 'review', status: 'done', result: '无需修复' })).toBe(false);
		expect(noFixNeeded({ step: 'fix', status: 'running', result: '无需修复' })).toBe(false);
	});

	it('a step stopped for a runner waits for you, and says so', () => {
		const stuck = [
			t('t1', 'dev', []),
			t('t2', 'frontend', ['t1'], { on_fail: 'pause', trail: [{ from: 'cchclaude', to: null, reason: '暂停问你', phase: 'plan', at: 1 }] })
		];
		const states = new Map([
			['t1', { status: 'done', sub_status: 'done' }],
			['t2', { status: 'blocked', sub_status: 'failed' }]
		]);
		const nodes = layerPipeline(stuck, states);
		expect(nodes[1]).toMatchObject({ state: 'waiting', sub: '等你换执行来源', pause: true });
		expect(nodes[1].title).toContain('cchclaude → 等你换');
		expect(nodes[1].title).toContain('不可用时暂停问你');
	});

	it('the tooltip says who runs each task on what, the configured one marked', () => {
		const nodes = layerPipeline([t('t1', 'dev', [], { settings: { model: 'gpt-6.2-astra', effort: 'xhigh' } })], new Map());
		expect(nodes[0].title).toContain('codex · gpt-6.2-astra (xhigh)（设定）');
	});
});

describe('the review before release', () => {
	const steps = (review: Record<string, unknown>) => [
		{ key: 'review', label: '交付前独立审查（Codex，最多 2 轮）', ...review },
		{ key: 'merge', label: '合并到主分支', status: 'pending' },
		{ key: 'push', label: '推送 origin', status: 'pending' }
	];
	const audit = { reviewer: 'cchclaude', label: 'cchclaude', rounds: 2, split: 'together' };
	const switches = [{ what: '审查者', text: 'codex 不可用（额度用完），改由 cchclaude 审查', at: 1 }];

	it('who reviews after a switch, the round, who fixes now', () => {
		const fixing = deployAuditOf({ status: 'running', steps: steps({ status: 'running', detail: '第 1 轮发现问题，正由 officlaude 修复' }), audit, audit_switches: switches });
		expect(fixing).toMatchObject({ runner: 'cchclaude', rounds: 2, round: 1, fixer: 'officlaude', passed: false, state: 'active' });
		expect(fixing?.switches[0].text).toContain('改由 cchclaude 审查');
		const passed = deployAuditOf({ status: 'succeeded', steps: steps({ status: 'done', detail: '第 2 轮审查通过（cchclaude）' }), audit, audit_switches: switches });
		expect(passed).toMatchObject({ round: 2, passed: true, state: 'done', fixer: '' });
	});

	it('before it starts: the strategy’s reviewer; no review step, none', () => {
		const s = strategyOf({ strategy: liveStrategy });
		expect(deployAuditOf({ status: 'running', steps: steps({ status: 'pending' }) }, s)).toMatchObject({ runner: 'codex', model: 'gpt-6.2-astra', rounds: 2, round: 0 });
		expect(deployAuditOf({ status: 'running', steps: [{ key: 'merge', label: 'x', status: 'running' }] })).toBeNull();
		expect(deployAuditOf(null)).toBeNull();
	});

	it('in the chain: its own node ahead of 发布, which waits for it', () => {
		const nodes = layerPipeline([], new Map(), { status: 'running', steps: steps({ status: 'running', detail: '第 2/2 轮 cchclaude 审查中' }), audit } as never);
		expect(nodes.map((n) => [n.key, n.state, n.sub])).toEqual([
			['audit', 'active', '第 2/2 轮'],
			['deploy', 'pending', '等审查通过']
		]);
		expect(nodes[0].engines).toEqual(['cchclaude']);
		// before the deploy: from the strategy, when it ships
		const ahead = layerPipeline([], new Map(), null, { ship: true, strategy: strategyOf({ strategy: liveStrategy }) });
		expect(ahead.map((n) => [n.key, n.sub])).toEqual([
			['audit', '最多 2 轮'],
			['deploy', '合并 · 推送 · 部署']
		]);
		// an older team: no strategy, 发布 alone
		expect(layerPipeline([], new Map(), null, { ship: true }).map((n) => n.key)).toEqual(['deploy']);
	});

	it('a review cut off by a failed pipeline shows where', () => {
		const nodes = layerPipeline([], new Map(), { status: 'failed', steps: steps({ status: 'running', detail: '第 1/2 轮 Codex 审查中' }) } as never);
		expect(nodes[0].state).toBe('failed');
	});
});

describe('a /work profile as the server resolves it', () => {
	const preview = {
		preset: '',
		preset_label: '默认工作流',
		steps: [
			{ task: 'T1', title: 'AGY 出规划', member: 'agy-planner', depends_on: [], step: 'plan', step_label: '规划 / 方案顾问', runner: 'offiagy', model: '', effort: '', on_fail: 'fallback' },
			{ task: 'T2', title: 'Codex 写成块后端并交回执', member: 'codex-dev', depends_on: ['T1'], step: 'dev', runner: 'codex', model: 'gpt-6.2-astra', effort: 'xhigh', on_fail: 'fallback' },
			{ task: 'T3', title: 'cchclaude 读改动并写前端', member: 'frontend-dev', depends_on: ['T2'], step: 'frontend', runner: 'cchclaude', model: 'opus', effort: 'high', on_fail: 'pause' },
			{ task: 'T4', title: 'Claude 审阅并列出问题（不改代码）', member: 'claude-review', depends_on: ['T3'], step: 'review', runner: 'officlaude', model: '', effort: '' },
			{ task: 'T5', title: 'Codex 修复审阅问题', member: 'codex-dev', depends_on: ['T4'], step: 'fix', runner: 'codex', model: 'gpt-6.2-astra', effort: 'xhigh' },
			{ task: null, title: '交付前独立审查（最多 2 轮，不通过就修复后再审）', step: 'audit', runner: 'codex', model: 'gpt-6.2-astra', effort: 'high' },
			{ task: null, title: '审查不通过时修复', step: 'audit_fix', runner: '', auto: 'claude' }
		],
		audit: { enabled: true, rounds: 2 }
	};

	it('its steps, who runs each on what, the review before release, shipping', () => {
		const nodes = previewPipeline(preview)!;
		expect(nodes.map((n) => n.label)).toEqual(['规划', '后端开发', '前端开发', '审阅', '修复', '独立审查', '发布']);
		expect(nodes[1]).toMatchObject({ engines: ['codex'], sub: 'gpt-6.2-astra (xhigh)' });
		expect(nodes[2].pause).toBe(true);
		expect(nodes[5]).toMatchObject({ key: 'audit', sub: '最多 2 轮', engines: ['codex'] });
		expect(nodes[5].title).toContain('Claude 家族自动挑');
	});

	it('a runner picked for its family takes its steps over, on its own defaults', () => {
		const nodes = previewPipeline(preview, { claude: 'cchclaude', codex: 'codex' })!;
		expect(nodes[3].engines).toEqual(['cchclaude']);
		expect(nodes[3].sub).toBe(runnerLabel('cchclaude')); // officlaude → cchclaude: on its own defaults
		// the same runner named: its settings stay; named, it no longer pauses to ask
		expect(nodes[2]).toMatchObject({ sub: 'opus (high)', engines: ['cchclaude'] });
		expect(nodes[2].pause).toBeUndefined();
		expect(nodes[1].sub).toBe('gpt-6.2-astra (xhigh)');
	});

	it('no preview (an older Hermes): null', () => {
		expect(previewPipeline(undefined)).toBeNull();
		expect(previewPipeline({ steps: [] })).toBeNull();
	});
});
