import { describe, expect, it } from 'vitest';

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
});
