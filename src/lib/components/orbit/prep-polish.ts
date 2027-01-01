/**
 * 剧本与配方打磨台 (PrepPolish — Batch 8):
 * Enhances `StudioPrepPanel.svelte` (used in both Image Studio & Video Studio) during and after
 * prompt/script enhancement: shows live craft steps while running, summarizes sources & reviewer
 * checks once done, and lets the user rate whether the polish saved time ("省心采纳" / "微调" /
 * "还是原版好") with daily-capped coins and acceptance-rate stats.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, PREP_COINS, takePerk } from './perk';
import { add, num } from './save';

export type PrepRating = 'accept' | 'tweak' | 'undo';

export interface PrepStepLike {
	key: string;
	label: string;
	status: string;
	detail?: string;
}

export interface PrepReviewLike {
	by?: string;
	verdict?: string;
	applied?: boolean;
	summary?: string;
	issues?: string[];
}

export interface PrepResultLike {
	notes?: string;
	sources?: Array<{ url: string; title?: string }>;
	review?: PrepReviewLike | null;
	prompt?: string;
}

export interface PrepProgress {
	done: number;
	total: number;
	pct: number;
	activeLabel: string;
}

export interface PrepOutcome {
	sourceCount: number;
	reviewIssues: number;
	reviewVerdict: string;
	applied: boolean;
	badge: string;
	summary: string;
}

export function analyzePrepProgress(steps: readonly PrepStepLike[]): PrepProgress {
	const list = Array.isArray(steps) ? steps : [];
	if (!list.length) return { done: 0, total: 0, pct: 0, activeLabel: '正在预热配方' };
	const done = list.filter((s) => s.status === 'done').length;
	const running = list.find((s) => s.status === 'running');
	const pct = Math.min(100, Math.round((done / list.length) * 100));
	return {
		done,
		total: list.length,
		pct,
		activeLabel: running ? running.label : done === list.length ? '打磨完成' : list[0].label
	};
}

export function analyzePrepOutcome(result: PrepResultLike | null | undefined): PrepOutcome {
	if (!result) {
		return {
			sourceCount: 0,
			reviewIssues: 0,
			reviewVerdict: '',
			applied: false,
			badge: '待评估',
			summary: ''
		};
	}
	const sourceCount = Array.isArray(result.sources) ? result.sources.length : 0;
	const review = result.review ?? null;
	const reviewIssues = Array.isArray(review?.issues) ? review.issues.length : 0;
	const reviewVerdict = review?.verdict ?? '';
	const applied = Boolean(review?.applied);

	const badge =
		reviewVerdict === 'pass'
			? '复核直通'
			: review && applied
				? `已修 ${reviewIssues || 1} 处`
				: sourceCount > 0
					? `参考 ${sourceCount} 源`
					: '精修出炉';

	const parts: string[] = [];
	if (sourceCount > 0) parts.push(`联网查证 ${sourceCount} 条资料`);
	if (review) {
		parts.push(
			reviewVerdict === 'pass'
				? `${review.by || '复核员'}审查通过`
				: applied
					? `${review.by || '复核员'}揪出并修正 ${reviewIssues || 1} 处`
					: `${review.by || '复核员'}提了 ${reviewIssues || 1} 条建议`
		);
	}
	if (!parts.length) parts.push('已按需求补全画面与执行细节');

	return {
		sourceCount,
		reviewIssues,
		reviewVerdict,
		applied,
		badge,
		summary: parts.join(' · ')
	};
}

export function prepRunKey(result: PrepResultLike | null | undefined, model = ''): string {
	if (!result) return '';
	const base = (result.prompt || result.notes || '').trim().slice(0, 120);
	const src = (result.sources ?? []).map((s) => s.url).slice(0, 3).join(',');
	return `${model}|${base}|${src}`;
}

export const prepRewarded = (s: OrbitSave, runKey: string) => marked(s, 'prep', runKey);

export function claimPrepRating(s: OrbitSave, runKey: string, rating: PrepRating): number {
	if (!runKey) return 0;
	const fresh = !marked(s, 'prep', runKey);
	const paid = takePerk(s, 'prep', runKey, PREP_COINS);
	if (fresh) {
		if (rating === 'accept') add(s, 'prep.accept', 1);
		else if (rating === 'tweak') add(s, 'prep.tweak', 1);
		else add(s, 'prep.undo', 1);
	}
	return paid;
}

export function prepStatsOf(s: OrbitSave) {
	const runs = num(s, 'perk.prep');
	const accepted = num(s, 'prep.accept');
	const tweaked = num(s, 'prep.tweak');
	const undone = num(s, 'prep.undo');
	return {
		runs,
		accepted,
		tweaked,
		undone,
		acceptRate: runs > 0 ? Math.round((accepted / runs) * 100) : 0
	};
}
