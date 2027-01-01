/**
 * 多模型讨论 · 金句捕手 (QuoteCatch):
 * While models speak in `/discuss/[id]`, lets the user pin up to 3 standout arguments
 * ("⭐ 押进结论") from finished turns. Once the moderator concludes, runs pure client-side
 * keyword/phrase overlap matching to show which pinned views made it into the final conclusion,
 * offers a 1-tap follow-up prompt into the discussion input for unadopted points (never auto-sends),
 * and tracks quote-spotting accuracy in `orbit_state`.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, QUOTE_COINS, takePerk } from './perk';
import { add, num } from './save';

export const MAX_CAUGHT_QUOTES = 3;

export interface CaughtQuote {
	turnId: string;
	seatId: string;
	seatLabel: string;
	round: number;
	snippet: string;
	at: number;
}

export interface QuoteMatchResult {
	turnId: string;
	adopted: boolean;
	score: number;
	matchedTerms: string[];
}

const STORAGE_KEY = 'halo.orbit.quotes.v1';
const MAX_ASKS = 40;

const STOP_WORDS = new Set([
	'这个', '那个', '我们', '你们', '他们', '可以', '应该', '需要', '进行', '通过', '使用', '实现',
	'问题', '方案', '建议', '如果', '但是', '因为', '所以', '而且', '或者', '以及', '目前', '已经',
	'比较', '非常', '可能', '主要', '核心', '方面', '情况下', '因此', '同时', '另外', '首先', '其次',
	'最后', '总结', '结论', '认为', '觉得', '对于', '关于', '基于', '结合', '提供', '支持', '考虑',
	'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'will', 'your', 'into', 'more', 'about'
]);

/** Extract a sharp, readable 1-sentence core thesis from a markdown discussion turn. */
export function extractKeySnippet(content: string, maxLen = 76): string {
	const cleaned = (content || '')
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/`([^`]+)`/g, '$1')
		.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
		.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/^\s*[-*+]\s+/gm, '')
		.replace(/^\s*\d+\.\s+/gm, '')
		.replace(/\*\*|__/g, '');

	const candidates = cleaned
		.split(/[\n。！？!?]+/)
		.map((s) => s.replace(/\s+/g, ' ').trim())
		.filter((s) => s.length >= 10);

	// Prefer the first substantive declarative line that isn't pure greeting/meta filler
	const picked =
		candidates.find((s) => !/^(好的|同意|我赞同|关于这个问题|总的来说|综上所述)[，,：:]?$/.test(s)) ??
		candidates[0] ??
		cleaned.replace(/\s+/g, ' ').trim();

	if (!picked) return '（空发言）';
	return picked.length > maxLen ? `${picked.slice(0, maxLen - 1)}…` : picked;
}

/** Extract salient CJK tokens (2-3 chars) and Latin/number tokens (>=3 chars) for adoption matching. */
export function extractSalientTerms(text: string): string[] {
	const norm = (text || '')
		.toLowerCase()
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/https?:\/\/\S+/g, ' ');
	const out = new Set<string>();

	// Latin / numeric identifiers
	for (const m of norm.matchAll(/[a-z][a-z0-9_-]{2,24}/g)) {
		if (!STOP_WORDS.has(m[0])) out.add(m[0]);
	}

	// CJK runs -> 2-char and 3-char sliding grams
	for (const run of norm.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
		const s = run[0];
		if (s.length <= 4) {
			if (!STOP_WORDS.has(s)) out.add(s);
			if (s.length >= 3) {
				for (let i = 0; i <= s.length - 2; i++) {
					const bi = s.slice(i, i + 2);
					if (!STOP_WORDS.has(bi)) out.add(bi);
				}
			}
			continue;
		}
		for (let i = 0; i <= s.length - 2; i++) {
			const bi = s.slice(i, i + 2);
			if (!STOP_WORDS.has(bi)) out.add(bi);
		}
	}

	return [...out].slice(0, 48);
}

/** Evaluate whether a caught quote's core ideas were adopted in the moderator conclusion. */
export function matchQuoteInConclusion(
	quote: CaughtQuote,
	conclusionText: string
): QuoteMatchResult {
	const body = (conclusionText || '').toLowerCase();
	if (!body.trim()) {
		return { turnId: quote.turnId, adopted: false, score: 0, matchedTerms: [] };
	}
	const terms = extractSalientTerms(quote.snippet);
	if (!terms.length) {
		return { turnId: quote.turnId, adopted: false, score: 0, matchedTerms: [] };
	}
	const matchedTerms = terms.filter((t) => body.includes(t));
	const ratio = matchedTerms.length / terms.length;
	const score = Math.round(ratio * 100);
	// Adopted if at least 2 distinct salient terms matched and ratio >= 22%, OR >= 3 terms matched
	const adopted = (matchedTerms.length >= 2 && ratio >= 0.22) || matchedTerms.length >= 3;
	return {
		turnId: quote.turnId,
		adopted,
		score,
		matchedTerms: matchedTerms.slice(0, 4)
	};
}

export function evaluateCaughtQuotes(
	quotes: CaughtQuote[],
	conclusionText: string
): QuoteMatchResult[] {
	return quotes.map((q) => matchQuoteInConclusion(q, conclusionText));
}

export function buildUnadoptedFollowup(
	quotes: CaughtQuote[],
	results: QuoteMatchResult[]
): string {
	const missed = quotes.filter((q) => {
		const r = results.find((x) => x.turnId === q.turnId);
		return r && !r.adopted;
	});
	if (!missed.length) return '';
	const lines = missed.map((q, i) => `${i + 1}. ${q.seatLabel}（第 ${q.round} 轮）：「${q.snippet}」`);
	return `最终结论里好像没有采纳我之前圈出的这几条观点，能补充说明一下为什么取舍、或者是否值得纳入吗？\n${lines.join('\n')}`;
}

interface StoredAskQuotes {
	quotes: CaughtQuote[];
	updatedAt: number;
}

function readStore(): Record<string, StoredAskQuotes> {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? parsed : {};
	} catch {
		return {};
	}
}

function writeStore(map: Record<string, StoredAskQuotes>) {
	try {
		const kept = Object.entries(map)
			.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
			.slice(0, MAX_ASKS);
		localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
	} catch {
		// storage unavailable
	}
}

export function loadCaughtQuotes(askId: string): CaughtQuote[] {
	if (!askId) return [];
	return readStore()[askId]?.quotes ?? [];
}

export function toggleCaughtQuote(askId: string, candidate: CaughtQuote): CaughtQuote[] {
	if (!askId) return [];
	const map = readStore();
	const current = map[askId]?.quotes ?? [];
	const exists = current.some((q) => q.turnId === candidate.turnId);
	let next: CaughtQuote[];
	if (exists) {
		next = current.filter((q) => q.turnId !== candidate.turnId);
	} else {
		if (current.length >= MAX_CAUGHT_QUOTES) return current;
		next = [...current, candidate];
	}
	map[askId] = { quotes: next, updatedAt: Date.now() };
	writeStore(map);
	return next;
}

export const quoteRewarded = (s: OrbitSave, askId: string) => marked(s, 'quote', askId);

/** Settle caught quotes against a finished conclusion (call inside `change`). */
export function claimQuoteReward(
	s: OrbitSave,
	askId: string,
	quotes: CaughtQuote[],
	results: QuoteMatchResult[]
): number {
	if (!quotes.length) return 0;
	const fresh = !marked(s, 'quote', askId);
	const paid = takePerk(s, 'quote', askId, QUOTE_COINS);
	if (fresh) {
		const hits = results.filter((r) => r.adopted).length;
		add(s, 'quote.picks', quotes.length);
		if (hits > 0) add(s, 'quote.hits', hits);
	}
	return paid;
}

export function quoteProfileOf(s: OrbitSave) {
	const runs = num(s, 'perk.quote');
	const picks = num(s, 'quote.picks');
	const hits = num(s, 'quote.hits');
	return {
		runs,
		picks,
		hits,
		hitRate: picks ? Math.round((hits / picks) * 100) : 0
	};
}
