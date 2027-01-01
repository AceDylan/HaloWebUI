/**
 * 星舰驾驶执照月报 (PilotLicense — Batch 8 / #388):
 * Translates 30-day real reply & token stats inside `MyUsageCard.svelte` into a spacecraft
 * pilot license (rank Lv.1–Lv.5, flagship model share, light-year token distance) with a
 * 1-click copyable monthly card and a strictly once-per-month stamp reward.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { LICENSE_COINS, marked, takePerk } from './perk';
import { num } from './save';

export interface UsageModelRow {
	model: string | null;
	message_count: number;
	total_tokens: number;
}

export interface PilotLicenseInput {
	messageCount: number;
	totalTokens: number;
	models: readonly UsageModelRow[];
	resolveName?: (modelId: string | null) => string;
}

export interface PilotLicenseEval {
	level: number;
	rankTitle: string;
	nextGoalText: string;
	progressPct: number;
	flagshipName: string;
	flagshipPct: number;
	lightYears: string;
}

const RANKS = [
	{ level: 1, minMsgs: 0, title: '见习领航员', nextMsgs: 30 },
	{ level: 2, minMsgs: 30, title: '星域副驾', nextMsgs: 120 },
	{ level: 3, minMsgs: 120, title: '深空机长', nextMsgs: 400 },
	{ level: 4, minMsgs: 400, title: '星际舰长', nextMsgs: 1000 },
	{ level: 5, minMsgs: 1000, title: '银河元帅', nextMsgs: 1000 }
];

export function monthKeyOf(date = new Date()): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

export function evaluatePilotLicense(input: PilotLicenseInput): PilotLicenseEval {
	const msgs = Math.max(0, Math.round(Number(input.messageCount) || 0));
	const tokens = Math.max(0, Math.round(Number(input.totalTokens) || 0));

	let rank = RANKS[0];
	for (const r of RANKS) {
		if (msgs >= r.minMsgs) rank = r;
	}
	if (tokens >= 10_000_000) rank = RANKS[4];

	let progressPct = 100;
	let nextGoalText = '已达最高星际军衔';
	if (rank.level < 5) {
		const span = Math.max(1, rank.nextMsgs - rank.minMsgs);
		progressPct = Math.min(99, Math.max(4, Math.round(((msgs - rank.minMsgs) / span) * 100)));
		const left = Math.max(1, rank.nextMsgs - msgs);
		const nextRank = RANKS[rank.level];
		nextGoalText = `再聊 ${left} 条升「${nextRank.title}」`;
	}

	const top = (input.models ?? []).slice().sort((a, b) => (b.message_count || 0) - (a.message_count || 0))[0];
	const flagshipName = top
		? (input.resolveName ? input.resolveName(top.model) : top.model || '常用模型')
		: '待定座驾';
	const flagshipPct = top && msgs > 0 ? Math.min(100, Math.round((top.message_count / msgs) * 100)) : 0;
	const lightYears = (tokens / 100_000).toFixed(1);

	return {
		level: rank.level,
		rankTitle: rank.title,
		nextGoalText,
		progressPct,
		flagshipName,
		flagshipPct,
		lightYears
	};
}

export function buildLicenseCardCopy(
	evalResult: PilotLicenseEval,
	monthKey: string,
	messageCount: number,
	totalTokens: number
): string {
	const tokenText =
		totalTokens >= 1_000_000
			? `${(totalTokens / 1_000_000).toFixed(1)}M`
			: totalTokens >= 10_000
				? `${(totalTokens / 10_000).toFixed(1)} 万`
				: String(totalTokens);
	return [
		`【HaloWebUI 星舰驾驶执照 · ${monthKey}】`,
		`- 执照军衔：Lv.${evalResult.level} ${evalResult.rankTitle}`,
		`- 近 30 天航程：${messageCount} 条回复 · ${tokenText} tokens（等效 ${evalResult.lightYears} 光年）`,
		`- 主力座驾：${evalResult.flagshipName}（占比 ${evalResult.flagshipPct}%）`
	].join('\n');
}

export function licenseRewarded(s: OrbitSave, monthKey: string): boolean {
	if (!monthKey) return false;
	const own = Array.isArray(s?.own) ? s.own : [];
	return own.includes(`lic.${monthKey}`) || marked(s, 'license', monthKey);
}

export function claimLicenseReward(s: OrbitSave, monthKey: string, level: number): number {
	if (!monthKey || licenseRewarded(s, monthKey)) return 0;
	if (!Array.isArray(s.own)) s.own = [];
	s.own.push(`lic.${monthKey}`);
	const paid = takePerk(s, 'license', monthKey, LICENSE_COINS);
	const lv = Math.max(1, Math.min(5, Math.round(level || 1)));
	if (lv > num(s, 'license.max_lv')) {
		s.n['license.max_lv'] = lv;
	}
	return paid;
}

export function licenseStatsOf(s: OrbitSave) {
	return {
		months: num(s, 'perk.license'),
		maxLevel: num(s, 'license.max_lv')
	};
}
