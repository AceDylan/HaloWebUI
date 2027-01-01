/**
 * 选句证物官 (SelectionVerify — Batch 7):
 * Turns the wait and verdict of inline selection verification / Q&A (`FloatingButtons.svelte`)
 * into a 4-stage evidence check with automatic stance detection, manual stamp ("已证真" / "揪出硬伤" /
 * "记入要点"), 1-click correction prompt copy, and daily-capped coin perks.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, takePerk, VERIFY_COINS } from './perk';
import { add, num } from './save';

export type VerifyVerdict = 'verified' | 'bug' | 'note';
export type AutoVerifyHint = 'true' | 'mixed' | 'false' | 'unknown';

export interface VerifyStage {
	key: string;
	label: string;
}

export const VERIFY_STAGES: VerifyStage[] = [
	{ key: 'lock', label: '锁定原句' },
	{ key: 'search', label: '联网取证' },
	{ key: 'compare', label: '交叉比对' },
	{ key: 'verdict', label: '出具证词' }
];

export interface AutoHintMeta {
	hint: AutoVerifyHint;
	badge: string;
	summary: string;
}

export function verifyStageIndex(elapsedSec: number, done: boolean): number {
	if (done) return VERIFY_STAGES.length;
	const sec = Math.max(0, Number(elapsedSec) || 0);
	if (sec < 4) return 0;
	if (sec < 12) return 1;
	if (sec < 22) return 2;
	return 3;
}

const FALSE_RE =
	/(并不准确|不准确|有误|错误|不属实|并不属实|虚假|捏造|存在明显偏差|与事实不符|事实不符|说反了|站不住脚|完全不对|false|inaccurate|incorrect|contradicted)/i;
const MIXED_RE =
	/(部分正确|部分属实|不完全准确|存疑|存在偏差|略有偏差|需补充|需要补充|前提条件|已过时|过时|有争议|尚无定论|证据不足|无法证实|partially|mixed|outdated|nuanced|unverified|uncertain)/i;
const TRUE_RE =
	/(基本属实|完全属实|属实|基本准确|表述准确|准确无误|符合事实|说法正确|正确|成立|已核实|verified|accurate|supported by|confirmed|true)/i;

export function detectVerifyHint(replyText: string): AutoHintMeta {
	const text = (replyText || '').trim();
	if (!text) {
		return { hint: 'unknown', badge: '待定性', summary: '看完核实说明后，可手动盖章留档' };
	}
	if (FALSE_RE.test(text)) {
		return {
			hint: 'false',
			badge: '⚠️ 疑似存在偏差',
			summary: '核实文本指向偏差或错误，建议核对后一键复制修正指令'
		};
	}
	if (MIXED_RE.test(text)) {
		return {
			hint: 'mixed',
			badge: '🔎 部分存疑 / 需限定',
			summary: '这句话可能需要补全前提或核对最新时效'
		};
	}
	if (TRUE_RE.test(text)) {
		return {
			hint: 'true',
			badge: '✅ 初步指向属实',
			summary: '核实结果支持原句，可一键盖章记入核验战绩'
		};
	}
	return { hint: 'unknown', badge: '📋 核验完成', summary: '可按你的判断给这条证物盖章' };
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
