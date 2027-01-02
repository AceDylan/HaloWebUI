/**
 * 精答深度研究星图：探索进度汇总、全星系点亮判定与单星详情摘要。
 * 纯函数模块（无 DOM）。
 */
import type { DeepQuestion } from '$lib/apis/answers';

export interface StarMapSummary {
	total: number;
	cleared: number;
	pct: number;
	sources: number;
	findings: number;
	allClear: boolean;
	missingCount: number;
}

export const isStarClear = (q: Pick<DeepQuestion, 'status' | 'missing'>): boolean =>
	q.status === 'done' && !q.missing.length;

export function starMapSummaryOf(questions: readonly DeepQuestion[]): StarMapSummary {
	const total = questions.length;
	let cleared = 0;
	let sources = 0;
	let findings = 0;
	let missingCount = 0;

	for (const q of questions) {
		if (isStarClear(q)) cleared++;
		sources += Array.isArray(q.sources) ? q.sources.length : 0;
		findings += Number(q.findings) || 0;
		missingCount += Array.isArray(q.missing) ? q.missing.length : 0;
	}

	const pct = total ? Math.round((cleared / total) * 100) : 0;
	return {
		total,
		cleared,
		pct,
		sources,
		findings,
		allClear: total > 0 && cleared === total,
		missingCount
	};
}
