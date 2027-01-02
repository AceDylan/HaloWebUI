/**
 * 协作台 · 出征沙盘体检 (PlanAudit):
 * Pure deterministic pre-flight audit of a proposed team plan (`PlanReview.svelte`) before approval.
 * Surfaces structural blind spots (unavailable runner, missing test/verification task, auto-deploy
 * without independent review, runner fallback, member overload, long serial chain), lets the user
 * stamp each item "✓ 放行" or "需补齐", prefills the existing replan textarea with chosen fixes
 * (never auto-submits or auto-approves), and awards a daily-capped pre-flight check-in perk.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { AUDIT_COINS, marked, takePerk } from './perk';
import { add, num } from './save';

export type AuditSeverity = 'high' | 'medium' | 'low';
export type AuditChoice = 'pending' | 'ok' | 'fix';

export interface PlanAuditTaskLike {
	key: string;
	title?: string;
	description?: string;
	member?: string;
	depends_on?: string[];
}

export interface PlanAuditMemberLike {
	name: string;
	executor?: string;
	blocked?: boolean;
	changed?: boolean;
}

export interface PlanAuditInput {
	teamId: string;
	tasks: PlanAuditTaskLike[];
	members: PlanAuditMemberLike[];
	layersCount: number;
	widestLayer: number;
	repoChange: boolean;
	autoDeploy: boolean;
	hasReview: boolean;
}

export interface PlanFinding {
	id: string;
	severity: AuditSeverity;
	title: string;
	detail: string;
	fixSuggestion: string;
}

export interface PlanAuditReport {
	score: number;
	tone: 'good' | 'warn' | 'alert';
	grade: string;
	findings: PlanFinding[];
}

const VERIFY_RE = /测试|单测|验证|验收|检查|审查|复核|回归|test|pytest|vitest|verify|lint|check|review/i;

export function auditTeamPlan(input: PlanAuditInput): PlanAuditReport {
	const findings: PlanFinding[] = [];
	const taskCount = input.tasks.length;
	const memberCount = input.members.length;

	// 1. Blocked / unavailable runners
	const blockedMembers = input.members.filter((m) => m.blocked);
	if (blockedMembers.length > 0) {
		findings.push({
			id: 'blocked-runner',
			severity: 'high',
			title: `${blockedMembers.length} 位成员当前无可用执行者`,
			detail: `涉及 ${blockedMembers.map((m) => m.name).join('、')}，直接批准会启动失败。`,
			fixSuggestion: `请为 ${blockedMembers.map((m) => m.name).join('、')} 换成当前可用的执行者或合并步骤`
		});
	}

	// 2. Repo-changing multi-task plan lacking explicit test/verification step
	if (input.repoChange && taskCount >= 2) {
		const hasVerify = input.tasks.some((t) => VERIFY_RE.test(`${t.title || ''} ${t.description || ''}`));
		if (!hasVerify) {
			findings.push({
				id: 'missing-verify',
				severity: 'high',
				title: '改代码计划缺少明确测试或验收步骤',
				detail: `共 ${taskCount} 个任务均未明确写明单测、类型检查或验收核对。`,
				fixSuggestion: '请补充明确的定向测试与回归验收步骤，确认通过后再收尾'
			});
		}
	}

	// 3. Auto-deploy enabled without independent code review
	if (input.repoChange && input.autoDeploy && !input.hasReview) {
		findings.push({
			id: 'deploy-no-review',
			severity: 'medium',
			title: '开启了自动发布，但未安排独立审查',
			detail: '代码改完将直接走合并推送，建议确认改动风险可控或补一轮独立审查。',
			fixSuggestion: '请开启合并前独立审查，或改成先保留团队分支待人工确认后再发布'
		});
	}

	// 4. Fallback runners active
	const fallbackMembers = input.members.filter((m) => m.changed && !m.blocked);
	if (fallbackMembers.length > 0) {
		findings.push({
			id: 'runner-fallback',
			severity: 'medium',
			title: `${fallbackMembers.length} 位成员触发了备选执行者顺延`,
			detail: `${fallbackMembers.map((m) => m.name).join('、')} 未用首选执行者，开跑前可再瞄一眼模型匹配度。`,
			fixSuggestion: `请核对 ${fallbackMembers.map((m) => m.name).join('、')} 使用备选执行者是否胜任对应步骤`
		});
	}

	// 5. Heavy single-member overload
	if (taskCount >= 4 && memberCount >= 2) {
		const counts = new Map<string, number>();
		for (const t of input.tasks) {
			const who = t.member || 'unknown';
			counts.set(who, (counts.get(who) ?? 0) + 1);
		}
		const heaviest = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
		if (heaviest && heaviest[1] / taskCount >= 0.65) {
			findings.push({
				id: 'member-overload',
				severity: 'medium',
				title: `任务集中度偏高（${heaviest[0]} 承担 ${heaviest[1]}/${taskCount} 项）`,
				detail: '单个成员任务过密容易成为瓶颈或上下文超长。',
				fixSuggestion: `请把 ${heaviest[0]} 承担的部分独立子任务拆分给其他成员并行`
			});
		}
	}

	// 6. Purely serial chain with >= 4 layers
	if (input.layersCount >= 4 && input.widestLayer <= 1) {
		findings.push({
			id: 'serial-chain',
			severity: 'low',
			title: `${input.layersCount} 步全部串行，无并行加速`,
			detail: '前后依赖链较长，总耗时可能偏久。',
			fixSuggestion: '请检查中间几步是否可以解除非必要依赖、并行执行以缩短总耗时'
		});
	}

	let penalty = 0;
	for (const f of findings) {
		penalty += f.severity === 'high' ? 22 : f.severity === 'medium' ? 12 : 6;
	}
	const high = findings.some((f) => f.severity === 'high');
	// a plan that fails at the start is no good one, however clean the rest
	const score = Math.max(25, Math.min(high ? 59 : 100, 100 - penalty));
	const tone: PlanAuditReport['tone'] =
		high
			? 'alert'
			: findings.length > 0
				? 'warn'
				: 'good';
	const grade =
		score >= 92 ? '可以出发' : score >= 78 ? '基本稳妥' : score >= 60 ? '建议补漏' : '先处理高危项';

	return { score, tone, grade, findings };
}

export function buildPlanReplanNote(
	findings: PlanFinding[],
	choices: Record<string, AuditChoice>
): string {
	const picked = findings.filter((f) => choices[f.id] === 'fix');
	if (!picked.length) return '';
	const lines = picked.map((f, idx) => `${idx + 1}. ${f.fixSuggestion}`);
	return `出征前沙盘检阅希望调整以下 ${picked.length} 处：\n${lines.join('\n')}`;
}

export const auditRewarded = (s: OrbitSave, teamId: string) => marked(s, 'audit', teamId);

/** Claim pre-flight plan audit reward (call inside `change`). */
export function claimAuditReward(
	s: OrbitSave,
	teamId: string,
	findingsCount: number,
	flaggedCount: number
): number {
	if (!teamId) return 0;
	const fresh = !marked(s, 'audit', teamId);
	const paid = takePerk(s, 'audit', teamId, AUDIT_COINS);
	if (fresh) {
		add(s, 'audit.checks', Math.max(1, findingsCount));
		if (flaggedCount > 0) add(s, 'audit.flagged', flaggedCount);
	}
	return paid;
}

export function auditStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.audit'),
		flagged: num(s, 'audit.flagged')
	};
}

export interface AuditSeverityCounts {
	high: number;
	medium: number;
	low: number;
	total: number;
}

export function auditSeverityCounts(findings: readonly PlanFinding[]): AuditSeverityCounts {
	let high = 0;
	let medium = 0;
	let low = 0;
	for (const f of findings) {
		if (f.severity === 'high') high++;
		else if (f.severity === 'medium') medium++;
		else low++;
	}
	return { high, medium, low, total: findings.length };
}

export interface AuditProgress {
	total: number;
	judged: number;
	ok: number;
	fix: number;
	pending: number;
	highUnresolved: number;
	allJudged: boolean;
}

export function auditProgressOf(
	findings: readonly PlanFinding[],
	choices: Record<string, AuditChoice>
): AuditProgress {
	let ok = 0;
	let fix = 0;
	let highUnresolved = 0;
	for (const f of findings) {
		const c = choices[f.id] ?? 'pending';
		if (c === 'ok') ok++;
		else if (c === 'fix') fix++;
		else if (f.severity === 'high') highUnresolved++;
	}
	const total = findings.length;
	const judged = ok + fix;
	return {
		total,
		judged,
		ok,
		fix,
		pending: Math.max(0, total - judged),
		highUnresolved,
		allJudged: total === 0 || judged >= total
	};
}

export interface AuditRank {
	runs: number;
	flagged: number;
	tier: number;
	title: string;
}

export function auditRankOf(s: OrbitSave): AuditRank {
	const { runs, flagged } = auditStatsOf(s);
	const tier = runs >= 8 ? 3 : runs >= 3 ? 2 : runs >= 1 ? 1 : 0;
	const titles = ['沙盘新兵', '战前参谋', '战术总审', '星港大参谋长'];
	return { runs, flagged, tier, title: titles[tier] };
}
