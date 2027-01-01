/**
 * 选句证物官 (SelectionVerify — Batch 7):
 * Turns the wait and verdict of inline selection verification / Q&A (`FloatingButtons.svelte`)
 * into a manual stamp ("已证真" / "揪出硬伤" /
 * "记入要点"), 1-click correction prompt copy, and daily-capped coin perks.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, takePerk, VERIFY_COINS } from './perk';
import { add, num } from './save';

export type VerifyVerdict = 'verified' | 'bug' | 'note';
export type AutoVerifyHint = 'true' | 'off' | 'unknown';

/** What the check itself concluded: it says so in its first words (utils/fact_check.py). The text below
 * them quotes the pages, where "有误" or "属实" can stand about anything. */
export function detectVerifyHint(replyText: string): AutoVerifyHint {
	const said = (replyText || '').trim().slice(0, 40);
	if (/^[^\u4e00-\u9fffA-Za-z]*(有出入|不属实|有误)/.test(said)) return 'off';
	if (/^[^\u4e00-\u9fffA-Za-z]*属实/.test(said)) return 'true';
	return 'unknown';
}

export function buildCorrectionPrompt(
	quote: string,
	replyText: string,
	verdict: VerifyVerdict
): string {
	const cleanQuote = (quote || '').trim().replace(/\s+/g, ' ').slice(0, 180);
	const cleanReply = (replyText || '').trim().replace(/\s+/g, ' ').slice(0, 260);
	if (!cleanQuote) return '';
	if (verdict === 'bug') {
		return `你刚才的回答里有这句话：「${cleanQuote}」。\n我单独核实后发现存在偏差（核实摘要：${cleanReply || '见核实结果'}）。\n请直接修正这一处，给出准确说法和依据。`;
	}
	if (verdict === 'note') {
		return `结合刚才对「${cleanQuote}」的补充核验（${cleanReply || '已留档'}），请顺着这个细节继续展开说明。`;
	}
	return `已核实「${cleanQuote}」基本属实，可以基于这个结论继续往下推演。`;
}

export const verifyRewarded = (s: OrbitSave, threadKey: string) => marked(s, 'verify', threadKey);

export function claimVerifyReward(
	s: OrbitSave,
	threadKey: string,
	verdict: VerifyVerdict
): number {
	if (!threadKey) return 0;
	const fresh = !marked(s, 'verify', threadKey);
	const paid = takePerk(s, 'verify', threadKey, VERIFY_COINS);
	if (fresh) {
		if (verdict === 'bug') add(s, 'verify.bugs', 1);
		else if (verdict === 'verified') add(s, 'verify.confirmed', 1);
		else add(s, 'verify.notes', 1);
	}
	return paid;
}

export function verifyStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.verify'),
		bugs: num(s, 'verify.bugs'),
		confirmed: num(s, 'verify.confirmed'),
		notes: num(s, 'verify.notes')
	};
}
