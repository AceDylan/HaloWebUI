import { describe, expect, it } from 'vitest';
import type { HermesWorkConfigResponse, WorkStrategy } from '$lib/apis/hermes';
import { rebaseStrategy } from './work-strategy-rebase';
import fixture from './work-strategy.fixture.json';
import {
	addSeat,
	customRef,
	hasStrategy,
	locateStrategyError,
	newSeatId,
	previewStepJump,
	refProblem,
	removeSeat,
	resolveRef,
	restoreAll,
	restoreProfile,
	SEAT_ID_RE,
	seatLabelError,
	seatUsage,
	strategyChanges,
	strategyDraftFrom,
	strategyFlowSummary,
	strategyPayload,
	strategyProfile,
	substepRef,
	updateSeat,
	withRunner,
	withStrategyProfile
} from './work-strategy';

// a GET computed by the plugin itself (integrations/hermes-plugin/halowebui-teams, work_strategy.public)
const res = fixture as unknown as HermesWorkConfigResponse;
const draft = () => strategyDraftFrom(res.strategy as WorkStrategy);

describe('shape', () => {
	it('tells a strategy gateway from an older one', () => {
		expect(hasStrategy(res)).toBe(true);
		expect(hasStrategy({ ...res, strategy: undefined })).toBe(false);
		expect(hasStrategy(null)).toBe(false);
		expect(
			hasStrategy({ ...res, strategy: { version: 1 } } as unknown as HermesWorkConfigResponse)
		).toBe(false);
	});

	it('trims seat refs to the id and keeps every field of a custom one', () => {
		const s = draft();
		expect(s.steps.plan).toEqual({ seat: 'planner' });
		expect(s.substeps.plan_alt).toBeNull();
		expect(s.review.fixer).toBeNull();
		expect(s.presets.deep.audit.reviewer).toEqual({ seat: 'auditor' });
		const raw = { ...(res.strategy as WorkStrategy) };
		raw.steps = {
			...raw.steps,
			frontend: {
				runner: 'cchclaude',
				fallback: ['anyclaude']
			} as unknown as WorkStrategy['steps']['frontend']
		};
		expect(strategyDraftFrom(raw).steps.frontend).toEqual({
			seat: null,
			runner: 'cchclaude',
			fallback: ['anyclaude'],
			model: '',
			effort: '',
			on_fail: 'fallback'
		});
	});

	it('an unchanged draft has no changes and its seat usage is the GET’s', () => {
		const s = draft();
		expect(strategyChanges(draft(), s).changed).toBe(false);
		const usage = Object.fromEntries(
			Object.entries(seatUsage(s)).map(([id, places]) => [id, places.map((p) => p.where)])
		);
		expect(usage).toEqual(res.seat_usage);
	});
});

describe('payload', () => {
	it('sends version 2, seats by id, custom refs without a seat key, inherit as null', () => {
		let s = draft();
		s = withStrategyProfile(s, 'deep', {
			...strategyProfile(s, 'deep'),
			steps: {
				...s.presets.deep.steps,
				dev: customRef({
					runner: 'codex',
					fallback: [],
					model: 'gpt-x',
					effort: 'xhigh',
					on_fail: 'pause'
				})
			}
		});
		const out = strategyPayload(s);
		expect(out.version).toBe(2);
		expect(out.steps.plan).toEqual({ seat: 'planner' });
		expect(out.presets.deep.steps.dev).toEqual({
			runner: 'codex',
			fallback: [],
			model: 'gpt-x',
			effort: 'xhigh',
			on_fail: 'pause'
		});
		expect(out.substeps.design).toBeNull();
		expect(out.seats).toHaveLength(6);
	});
});

describe('seats', () => {
	it('makes ids Hermes accepts and checks names', () => {
		const s = draft();
		const id = newSeatId(s.seats);
		expect(SEAT_ID_RE.test(id)).toBe(true);
		expect(s.seats.some((seat) => seat.id === id)).toBe(false);
		expect(seatLabelError('', s.seats)).toBeTruthy();
		expect(seatLabelError('规划席', s.seats)).toBe('已有同名席位');
		expect(seatLabelError('规划席', s.seats, 'planner')).toBe('');
		expect(seatLabelError('一二三四五六七八九十一二三四五六七八九十一', s.seats)).toContain('20');
	});

	it('an edited seat moves every step that uses it', () => {
		let s = draft();
		s = updateSeat(s, 'backend', { runner: 'cchclaude', model: 'opus' });
		for (const preset of ['default', 'deep', 'fast'] as const) {
			expect(resolveRef(strategyProfile(s, preset).steps.dev, s.seats)?.runner).toBe('cchclaude');
		}
		const diff = strategyChanges(draft(), s);
		expect(diff.items).toEqual([
			{
				jump: 'work-seat:backend',
				line: '席位「后端席」：codex → cchclaude · opus'
			}
		]);
	});

	it('a renamed seat is one change; a new and a deleted seat are listed', () => {
		let s = updateSeat(draft(), 'frontend', { label: '视觉席' });
		const added = addSeat(s, {
			runner: 'codex',
			fallback: [],
			model: '',
			effort: 'high',
			on_fail: 'fallback'
		});
		s = added.strategy;
		expect(strategyChanges(draft(), s).lines).toEqual([
			'席位改名：前端席 → 视觉席',
			'新增席位「新席位」：codex · 强度 high'
		]);
		s = removeSeat(s, added.id);
		expect(s.seats.some((seat) => seat.id === added.id)).toBe(false);
	});

	it('a seat in use is not deleted; usage names where', () => {
		const s = draft();
		expect(removeSeat(s, 'auditor')).toBe(s);
		expect(seatUsage(s).auditor.map((p) => p.jump)).toEqual([
			'work-audit',
			'work-audit',
			'work-audit'
		]);
		// unused once every step points elsewhere
		let t = s;
		for (const preset of ['default', 'deep', 'fast'] as const) {
			const p = strategyProfile(t, preset);
			t = withStrategyProfile(t, preset, {
				...p,
				audit: { ...p.audit, reviewer: { seat: 'reviewer' } }
			});
		}
		expect(seatUsage(t).auditor).toEqual([]);
		expect(removeSeat(t, 'auditor').seats.some((seat) => seat.id === 'auditor')).toBe(false);
		expect(strategyChanges(s, removeSeat(t, 'auditor')).items[0]).toEqual({
			jump: 'work-seats',
			line: '删除席位「独立审查席」'
		});
	});
});

describe('changes', () => {
	it('lists flags, steps, substeps, review and audit with where to jump', () => {
		let s = draft();
		const p = strategyProfile(s, 'fast');
		s = withStrategyProfile(s, 'fast', {
			...p,
			ui_review: true,
			substeps: { ...p.substeps, design: { seat: 'frontend' } },
			review: { ...p.review, fix_by: 'fixer', split: 'separate', fixer: { seat: 'backend' } },
			audit: { ...p.audit, split: 'separate' }
		});
		const items = strategyChanges(draft(), s).items;
		expect(items.map((i) => [i.preset, i.jump])).toEqual([
			['fast', 'work-flags'],
			['fast', 'work-sub:design'],
			['fast', 'work-review'],
			['fast', 'work-review'],
			['fast', 'work-review'],
			['fast', 'work-audit']
		]);
		expect(items[1].line).toBe('快速 /work · 设计稿：继承规划审阅 / 主控 → 席位「前端席」');
		expect(items[4].line).toBe('快速 /work · 修复者：未选 → 席位「后端席」');
	});
});

describe('refs and capabilities', () => {
	it('a substep inherits its main step until it has its own', () => {
		const s = draft();
		const p = strategyProfile(s, 'deep');
		expect(substepRef(p, 'plan_alt')).toEqual({ seat: 'planner' });
		expect(substepRef(p, 'design_final')).toEqual({ seat: 'plan_reviewer' });
	});

	it('a new runner drops what it cannot take', () => {
		const runners = res.runners;
		const base = {
			runner: 'codex',
			fallback: ['offiagy'],
			model: 'gpt-x',
			effort: 'xhigh',
			on_fail: 'fallback' as const
		};
		expect(withRunner(base, 'agy', runners)).toEqual({
			...base,
			runner: 'agy',
			model: '',
			effort: ''
		});
		expect(withRunner(base, 'offiagy', runners).fallback).toEqual([]);
		expect(withRunner(base, 'codex', runners)).toEqual(base);
	});

	it('a runner that cannot review or fix in the pipeline is named', () => {
		const s = draft();
		const hermes = customRef({
			runner: 'hermes',
			fallback: [],
			model: '',
			effort: '',
			on_fail: 'fallback'
		});
		expect(refProblem(hermes, s.seats, res.runners, 'audit')).toBe('hermes 不能做独立审查');
		expect(refProblem(hermes, s.seats, res.runners, 'pipeline')).toContain('流水线');
		expect(refProblem({ seat: 'auditor' }, s.seats, res.runners, 'audit')).toBe('');
	});
});

describe('defaults', () => {
	it('restores one profile, bringing back the seats it needs', () => {
		let s = draft();
		const p = strategyProfile(s, 'deep');
		s = withStrategyProfile(s, 'deep', {
			...p,
			dual_plan: false,
			audit: { ...p.audit, reviewer: { seat: 'reviewer' } }
		});
		// drop the auditor everywhere else too, then delete it
		for (const preset of ['default', 'fast'] as const) {
			const q = strategyProfile(s, preset);
			s = withStrategyProfile(s, preset, {
				...q,
				audit: { ...q.audit, reviewer: { seat: 'reviewer' } }
			});
		}
		s = removeSeat(s, 'auditor');
		const back = restoreProfile(s, res.strategy_defaults as WorkStrategy, 'deep');
		expect(back.presets.deep.dual_plan).toBe(true);
		expect(back.presets.deep.audit.reviewer).toEqual({ seat: 'auditor' });
		expect(back.seats.some((seat) => seat.id === 'auditor')).toBe(true);
		// the other profiles are untouched
		expect(back.audit.reviewer).toEqual({ seat: 'reviewer' });
		const all = restoreAll(res.strategy_defaults as WorkStrategy);
		expect(all.audit.reviewer).toEqual({ seat: 'auditor' });
	});
});

describe('errors and jumps', () => {
	it('points a Hermes error at its profile and block', () => {
		const seats = draft().seats;
		expect(
			locateStrategyError('默认工作流 · 后端 / 全栈开发：引用的席位「nope」不存在', seats)
		).toEqual({
			preset: 'default',
			jump: 'work-step:dev'
		});
		expect(
			locateStrategyError('深度多模型 · 交付前独立审查 · 审查者：Hermes 不能…', seats)
		).toEqual({
			preset: 'deep',
			jump: 'work-audit'
		});
		expect(
			locateStrategyError('快速精简 · 审修策略 · 前后端：只能是 一起修 / 前后端分开修', seats)
		).toEqual({
			preset: 'fast',
			jump: 'work-review'
		});
		expect(locateStrategyError('席位「规划席」：agy 不能按次指定模型', seats)).toEqual({
			jump: 'work-seat:planner'
		});
		expect(locateStrategyError('默认工作流 · 设计定稿：…', seats).jump).toBe(
			'work-sub:design_final'
		);
		expect(
			locateStrategyError('presets 必须包含深度（deep）和快速（fast）两档配置', seats)
		).toEqual({});
		expect(previewStepJump('fix_frontend')).toBe('work-review');
		expect(previewStepJump('audit_fix')).toBe('work-audit');
		expect(previewStepJump('plan_merge')).toBe('work-sub:plan_merge');
		expect(previewStepJump('dev')).toBe('work-step:dev');
	});
});

describe('route map lanes', () => {
	it('resolve runners through seats and show the review policy and the audit', () => {
		let s = draft();
		expect(strategyFlowSummary(s, 'default').map((i) => `${i.title}:${i.runner}`)).toEqual([
			'规划:offiagy',
			'规划审阅:officlaude',
			'后端开发:codex',
			'前端开发:offiagy',
			'审阅修复:officlaude'
		]);
		const p = strategyProfile(s, 'default');
		s = withStrategyProfile(s, 'default', {
			...p,
			codex_review: true,
			review: { ...p.review, fix_by: 'author', split: 'separate' }
		});
		s = updateSeat(s, 'auditor', { runner: 'cchclaude' });
		expect(
			strategyFlowSummary(s, 'default')
				.slice(-3)
				.map((i) => `${i.title}:${i.runner}`)
		).toEqual(['审阅:officlaude', '原作者修:codex + offiagy', '独立审查:cchclaude']);
	});
});

describe('merge after a stale save', () => {
	it('keeps unrelated edits in different seats and the same profile; does not mutate either draft', () => {
		const base = draft(),
			mine = draft(),
			theirs = draft();
		mine.seats[0].model = 'mine';
		theirs.seats[1].model = 'theirs';
		mine.presets.deep.audit.split = 'separate';
		theirs.presets.deep.review.fix_by = 'author';
		const { merged, overlaps } = rebaseStrategy(base, mine, theirs);
		expect(overlaps).toEqual([]);
		expect(merged.seats.slice(0, 2).map((s) => s.model)).toEqual(['mine', 'theirs']);
		expect(merged.presets.deep.audit.split).toBe('separate');
		expect(merged.presets.deep.review.fix_by).toBe('author');
		expect(mine.seats[1].model).toBe(base.seats[1].model);
	});
	it('surfaces a changed runner vs a model edit, and deletion vs edit, without losing the remote values', () => {
		const base = draft(),
			mine = draft(),
			theirs = draft();
		mine.seats[0].model = 'local';
		theirs.seats[0].runner = 'other-runner';
		mine.seats[1].label = 'renamed';
		theirs.seats.splice(1, 1);
		const { merged, overlaps } = rebaseStrategy(base, mine, theirs);
		expect(overlaps).toEqual(
			expect.arrayContaining([`seats.${base.seats[0].id}`, `seats.${base.seats[1].id}`])
		);
		expect(merged.seats[0]).toEqual(theirs.seats[0]);
		expect(merged.seats.find((s) => s.id === base.seats[1].id)).toBeUndefined();
	});
});
