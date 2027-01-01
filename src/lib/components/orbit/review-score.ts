/**
 * 交叉复核「船员挑刺战绩」: detects cross-review reports (Claude / Codex / AGY reviewing another
 * pilot's report), lets the user record a 1-tap verdict (抓到硬伤 / 补充到位 / 过度挑刺), and
 * tracks each pilot's review record in `orbit_state` for 我的眼光 (Taste.svelte).
 *
 * Strictly manual 1-tap rating — never alters default suggestion ticks or auto-dispatches runs.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { crew, pilotOf } from './orbit';
import { marked, takePerk, XREV_COINS } from './perk';
import { add, num } from './save';

export type ReviewVerdict = 'hit' | 'plus' | 'nit';

export interface CrossReviewInfo {
	reviewerWho: number;
	authorWho: number; // -1 if unknown
}

export interface PilotReviewStats {
	who: number;
	name: string;
	reviewed: number;
	hit: number;
	plus: number;
	nit: number;
	caughtOnMe: number;
}

const REPORT_REVIEW_HEAD_RE = /^\s*(?:\*\*)?原(?:方案|报告)共\s*\d+\s*(?:项|个结论)/m;
const AUTHOR_TARGET_RE = /复核\s+(officlaude|reclaude|anyclaude|cchclaude|claude|codex|offiagy|agy)\s+运行/i;

/** Detect whether a finished runner report is a cross-review and infer reviewer & author pilots. */
export function detectCrossReview(opts: {
	reviewerAgent: string;
	reportText?: string;
	promptText?: string;
	noticeText?: string;
}): CrossReviewInfo | null {
	const reviewerWho = pilotOf(opts.reviewerAgent);
	if (reviewerWho < 0) return null;

	const report = String(opts.reportText ?? '');
	const prompt = String(opts.promptText ?? '');
	const notice = String(opts.noticeText ?? '');
	const combined = `${prompt}\n${notice}\n${report.slice(0, 600)}`;

	const isReview =
		REPORT_REVIEW_HEAD_RE.test(report) ||
		/交叉复核/.test(combined) ||
		AUTHOR_TARGET_RE.test(combined);
	if (!isReview) return null;

	const m = AUTHOR_TARGET_RE.exec(combined);
	const authorWho = m ? pilotOf(m[1]) : -1;
	return { reviewerWho, authorWho };
}

/** Record a one-tap verdict for a cross-review run inside `change((s) => ...)`. */
export function recordReviewVerdict(
	s: OrbitSave,
	runId: string,
	info: CrossReviewInfo,
	verdict: ReviewVerdict
): number {
	if (!runId || info.reviewerWho < 0) return 0;
	if (marked(s, 'xrev', runId)) return 0;
	const paid = takePerk(s, 'xrev', runId, XREV_COINS);
	add(s, `xrev.r.${info.reviewerWho}.${verdict}`);
	if (info.authorWho >= 0 && verdict === 'hit') {
		add(s, `xrev.a.${info.authorWho}.hit`);
	}
	return paid;
}

export const reviewRated = (s: OrbitSave, runId: string): boolean => marked(s, 'xrev', runId);

/** Summarize cross-review performance across Claude / Codex / AGY for 我的眼光. */
export function reviewStatsOf(s: OrbitSave): PilotReviewStats[] {
	return crew
		.map((member, who) => {
			const hit = num(s, `xrev.r.${who}.hit`);
			const plus = num(s, `xrev.r.${who}.plus`);
			const nit = num(s, `xrev.r.${who}.nit`);
			const reviewed = hit + plus + nit;
			return {
				who,
				name: member.name,
				reviewed,
				hit,
				plus,
				nit,
				caughtOnMe: num(s, `xrev.a.${who}.hit`)
			};
		})
		.filter((row) => row.reviewed > 0 || row.caughtOnMe > 0)
		.sort((a, b) => b.hit * 2 + b.plus - (a.hit * 2 + a.plus) || b.reviewed - a.reviewed);
}

export function totalCrossReviews(s: OrbitSave): number {
	return crew.reduce(
		(sum, _, who) =>
			sum + num(s, `xrev.r.${who}.hit`) + num(s, `xrev.r.${who}.plus`) + num(s, `xrev.r.${who}.nit`),
		0
	);
}
