/**
 * 协作台 · 验船安检清单 (ShipInspect):
 * Deterministic risk grading and per-file pass/flag stamping for `ChangesView.svelte`.
 * Highlights sensitive files (auth, migrations, deploy scripts, workflows, config) so the reviewer
 * spots risky edits before clicking merge/deploy, turns flagged items into a structured rework
 * prompt (copy or handoff — never auto-sends), and rewards thorough review equally whether every
 * file passes or defects are caught.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { INSPECT_COINS, marked, takePerk } from './perk';
import { add, num } from './save';
import { syncedRows } from './synced';

export type FileRiskLevel = 'high' | 'medium' | 'low';
export type InspectVerdict = 'pending' | 'pass' | 'flag';

export interface ChangeFileLike {
	path: string;
	added?: number;
	removed?: number;
	binary?: boolean;
}

/** What was looked at: a file changed since is to be looked at again. */
export const signOf = (file: ChangeFileLike) => `${file.added ?? 0}/${file.removed ?? 0}`;

export interface InspectMark {
	verdict: InspectVerdict;
	sign?: string;
	note?: string;
}

export interface InspectItem {
	path: string;
	risk: FileRiskLevel;
	riskLabel: string;
	added: number;
	removed: number;
	binary: boolean;
	verdict: InspectVerdict;
	note: string;
}

export interface InspectSummary {
	total: number;
	checked: number;
	passed: number;
	flagged: number;
	highTotal: number;
	highChecked: number;
	target: number;
	readyToSettle: boolean;
}

const HIGH_PATH_PATTERNS: Array<{ re: RegExp; reason: string }> = [
	{ re: /(^|\/)(auth|auths|oauth|login|session|permission|security|rbac|token|secret)/i, reason: '权限/登录' },
	{ re: /(^|\/)(migrations?|alembic|schema|models\/.*db)/i, reason: '数据库迁移' },
	{ re: /(^|\/)(deploy\.sh|start\.sh|dockerfile|docker-compose|\.github\/workflows\/)/i, reason: '构建与发布' },
	{ re: /(^|\/)(pyproject\.toml|package\.json|requirements.*\.txt|vite\.config|tsconfig)/i, reason: '依赖/配置' },
	{ re: /(^|\/)routers\/(auths|configs|users|hermes|teams)\.py$/i, reason: '核心路由' }
];

const LOW_PATH_PATTERNS: RegExp[] = [
	/\.(test|spec|mount-test)\.[a-z0-9]+$/i,
	/(^|\/)(tests?|__tests__|test_[^/]+\.py$)/i,
	/\.(md|txt|css|scss|less|svg|webp|png|jpg|jpeg|ico)$/i,
	/(^|\/)docs\//i
];

const STORAGE_KEY = 'halo.orbit.inspect.v1';
const MAX_TEAMS = 30;

export function gradeChangeFile(file: ChangeFileLike): {
	risk: FileRiskLevel;
	riskLabel: string;
} {
	const path = (file.path || '').trim();
	const churn = (file.added ?? 0) + (file.removed ?? 0);

	for (const rule of HIGH_PATH_PATTERNS) {
		if (rule.re.test(path)) {
			return { risk: 'high', riskLabel: `重点舱 · ${rule.reason}` };
		}
	}
	if (LOW_PATH_PATTERNS.some((re) => re.test(path))) {
		return { risk: 'low', riskLabel: '测试/样式/文档' };
	}
	if (churn >= 350) {
		return { risk: 'high', riskLabel: '大改动舱段' };
	}
	return { risk: 'medium', riskLabel: '业务代码' };
}

const RISK_ORDER: Record<FileRiskLevel, number> = { high: 0, medium: 1, low: 2 };

export function buildInspectItems(
	files: ChangeFileLike[],
	marks: Record<string, InspectMark> = {}
): InspectItem[] {
	return files
		.map((file) => {
			const graded = gradeChangeFile(file);
			const kept = marks[file.path];
			const m = kept?.sign === signOf(file) ? kept : undefined;
			return {
				path: file.path,
				risk: graded.risk,
				riskLabel: graded.riskLabel,
				added: file.added ?? 0,
				removed: file.removed ?? 0,
				binary: !!file.binary,
				verdict: m?.verdict ?? 'pending',
				note: m?.note ?? ''
			};
		})
		.sort((a, b) => {
			const diff = RISK_ORDER[a.risk] - RISK_ORDER[b.risk];
			if (diff !== 0) return diff;
			return b.added + b.removed - (a.added + a.removed);
		});
}

export function inspectSummaryOf(items: InspectItem[]): InspectSummary {
	const total = items.length;
	let checked = 0;
	let passed = 0;
	let flagged = 0;
	let highTotal = 0;
	let highChecked = 0;
	for (const item of items) {
		if (item.risk === 'high') highTotal++;
		if (item.verdict !== 'pending') {
			checked++;
			if (item.verdict === 'pass') passed++;
			else flagged++;
			if (item.risk === 'high') highChecked++;
		}
	}
	const target = total === 0 ? 0 : Math.min(total, Math.max(highTotal, Math.min(total, 3)));
	const readyToSettle = total > 0 && checked >= target && highChecked >= highTotal;
	return { total, checked, passed, flagged, highTotal, highChecked, target, readyToSettle };
}

interface StoredTeamInspect {
	marks: Record<string, InspectMark>;
	updatedAt: number;
}

const { read: readAll, write: writeAll } = syncedRows<StoredTeamInspect>('play.inspect', STORAGE_KEY, MAX_TEAMS, (row) => row.updatedAt);

export function loadInspectMarks(teamId: string): Record<string, InspectMark> {
	if (!teamId) return {};
	return readAll()[teamId]?.marks ?? {};
}

export function saveInspectMarks(teamId: string, marks: Record<string, InspectMark>) {
	if (!teamId) return;
	const all = readAll();
	all[teamId] = { marks, updatedAt: Date.now() };
	writeAll(all);
}

export function buildReworkPrompt(projectName: string, branch: string, items: InspectItem[]): string {
	const flagged = items.filter((i) => i.verdict === 'flag');
	if (!flagged.length) return '';
	const header = `请核查并修正 ${projectName || '本项目'}${branch ? `（分支 ${branch}）` : ''} 变更中标记存疑的 ${flagged.length} 个文件：`;
	const lines = flagged.map((item, idx) => {
		const note = item.note.trim() ? `：${item.note.trim()}` : '（需重点复查边界与回归影响）';
		return `${idx + 1}. \`${item.path}\`${note}`;
	});
	return `${header}\n${lines.join('\n')}\n请逐项确认并说明修改结果。`;
}

export const inspectRewarded = (s: OrbitSave, teamId: string) => marked(s, 'inspect', teamId);

/** Settle a team change inspection into orbit_state (call inside `change`). */
export function claimInspectReward(s: OrbitSave, teamId: string, items: InspectItem[]): number {
	const summary = inspectSummaryOf(items);
	if (!summary.readyToSettle) return 0;
	const fresh = !marked(s, 'inspect', teamId);
	const paid = takePerk(s, 'inspect', teamId, INSPECT_COINS);
	if (fresh) {
		add(s, 'inspect.files', summary.checked);
		if (summary.flagged > 0) add(s, 'inspect.flagged', summary.flagged);
	}
	return paid;
}

export function inspectStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.inspect'),
		files: num(s, 'inspect.files'),
		flagged: num(s, 'inspect.flagged')
	};
}

export type InspectFilter = 'all' | 'high' | 'pending' | 'flagged';

export function filterInspectItems(
	items: readonly InspectItem[],
	filter: InspectFilter
): InspectItem[] {
	if (filter === 'all') return [...items];
	if (filter === 'high') return items.filter((i) => i.risk === 'high');
	if (filter === 'pending') return items.filter((i) => i.verdict === 'pending');
	return items.filter((i) => i.verdict === 'flag');
}

/**
 * Only low-risk (`risk === 'low'`, i.e. tests/styles/docs) pending files may be batch-passed.
 * High-risk and medium business-logic files are strictly excluded and must be stamped explicitly.
 */
export function safeLowRiskPending(items: readonly InspectItem[]): InspectItem[] {
	return items.filter((i) => i.risk === 'low' && i.verdict === 'pending');
}

export interface InspectRank {
	runs: number;
	files: number;
	flagged: number;
	tier: number;
	title: string;
	catchRate: number;
}

export function inspectRankOf(s: OrbitSave): InspectRank {
	const { runs, files, flagged } = inspectStatsOf(s);
	const tier = runs >= 8 ? 3 : runs >= 3 ? 2 : runs >= 1 ? 1 : 0;
	const titles = ['见习验船员', '值班安检官', '资深验船师', '首席适航官'];
	const catchRate = files > 0 ? Math.round((flagged / files) * 100) : 0;
	return { runs, files, flagged, tier, title: titles[tier], catchRate };
}
