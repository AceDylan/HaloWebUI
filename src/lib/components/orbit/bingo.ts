/**
 * 任务验收宾果 (Task Bingo / Suggestion Checklist Acceptance):
 * Zero-LLM extraction of verifiable requirement cards from either picked suggestion titles
 * (recorded when HermesQuickReplies sends a suggestion batch) or multi-clause user prompts.
 *
 * Cards auto-flip to "待核对" when matching evidence appears in progress/report text, let the
 * user mark ✅/🟡/❌/❓, jump to matched report lines, compose a follow-up prompt for failed items
 * (never auto-sends), and reward careful inspection equally whether all pass or gaps are caught.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { BINGO_COINS, marked, takePerk } from './perk';
import { add, num } from './save';
import { syncedRows } from './synced';

export type BingoVerdict = 'pending' | 'pass' | 'check' | 'fail' | 'unclear';

export interface BingoCard {
	id: string;
	title: string;
	keywords: string[];
	/** Auto-flipped to true once evidence was spotted in live progress or report text. */
	autoReady: boolean;
	evidence: string;
	verdict: BingoVerdict;
	source: 'suggestion' | 'prompt' | 'custom';
}

export interface BingoState {
	runId: string;
	cards: BingoCard[];
	updatedAt: number;
}

const DRAFT_KEY = 'halo.orbit.bingo.drafts.v1';
const STATE_KEY = 'halo.orbit.bingo.state.v1';
const MAX_CARDS = 6;

interface PickedDraft {
	chatId: string;
	/** What was sent: the one report these cards belong to was asked for with it. */
	text: string;
	titles: string[];
	release: boolean;
	at: number;
}

function readJson<T>(key: string, fallback: T): T {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return fallback;
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? (parsed as T) : fallback;
	} catch {
		return fallback;
	}
}

function writeJson(key: string, value: unknown) {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// Ignore quota / private mode.
	}
}

/** Remember suggestion titles ticked in HermesQuickReplies right before sending. */
export function rememberPickedSuggestions(chatId: string, text: string, titles: readonly string[], release = false) {
	if (!chatId || !text.trim() || !titles.length) return;
	const clean = titles.map((t) => String(t ?? '').trim()).filter(Boolean).slice(0, MAX_CARDS);
	if (!clean.length) return;
	const map = readJson<Record<string, PickedDraft>>(DRAFT_KEY, {});
	map[chatId] = { chatId, text: text.trim(), titles: clean, release, at: Date.now() };
	// Keep latest 16 chats.
	const kept = Object.entries(map)
		.sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0))
		.slice(0, 16);
	writeJson(DRAFT_KEY, Object.fromEntries(kept));
}

const plain = (text: string) => text.replace(/\s+/g, '').toLowerCase();

/** The suggestions a task was sent with: known by the words of its request, or, while it runs, by
 * having started right after they were sent. Any other task of the chat has cards of its own. */
export function getPickedSuggestions(chatId: string, task: { prompt?: string; startedAt?: number | null }): PickedDraft | null {
	const draft = chatId ? readJson<Record<string, PickedDraft>>(DRAFT_KEY, {})[chatId] : null;
	if (!draft?.text) return null;
	if (task.prompt) return plain(task.prompt).includes(plain(draft.text).slice(0, 160)) ? draft : null;
	const wait = (task.startedAt ?? 0) * 1000 - draft.at;
	return wait > -10_000 && wait < 3 * 60_000 ? draft : null;
}

const STOP_WORDS = new Set([
	'帮我', '请你', '麻烦', '一下', '这个', '那个', '现在', '目前', '已经', '可以', '需要', '进行', '然后',
	'就是', '还是', '不要', '没有', '如果', '因为', '所以', '以及', '或者', '并且', '但是', '不过', '看看',
	'看下', '梳理', '一起', '全部', '建议', '清单', '任务', '功能', '页面', '内容', '地方', '问题'
]);

const SIGNAL_CARDS: Array<{ re: RegExp; title: string; keywords: string[] }> = [
	{ re: /折叠屏|小平板|fold/i, title: '折叠屏适配', keywords: ['折叠屏', 'fold', '小平板', '600', '双列', '触屏', 'pointer'] },
	{ re: /测试|单测|挂载测试|vitest|pytest/i, title: '测试验证', keywords: ['vitest', 'pytest', '单测', '挂载', '通过', 'passed', 'ruff'] },
	{ re: /按发布流程做|发布上线|部署上线/i, title: '按发布流程上线', keywords: ['推送', 'push', 'CI', 'deploy', '部署', 'digest', '上线'] },
	{ re: /线上核验|验证线上|只读走查/i, title: '线上核验', keywords: ['健康', 'healthy', '200', '线上', '核验', 'readonly_web'] },
	{ re: /(?:推|提交|放|做)到?.{0,8}(?:开发分支|子分支)|不要推.*main/i, title: '推送至开发分支', keywords: ['分支', 'branch', 'feat/', 'push', '提交', 'commit'] }
];

/** Extract meaningful search tokens from a card title for zero-LLM evidence spotting. */
export function keywordsOf(title: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (w: string) => {
		const clean = w.trim().toLowerCase();
		if (clean.length < 2 || STOP_WORDS.has(clean) || seen.has(clean)) return;
		seen.add(clean);
		out.push(clean);
	};
	const stripped = title.replace(/[\s()（）【】[\]「」『』《》"'`.,，。；;：:!?！？/\\|]+/g, ' ').trim();
	// ASCII / identifier tokens
	for (const m of stripped.matchAll(/[a-zA-Z0-9_-]{3,}/g)) push(m[0]);
	// Chinese chunks (2..6 chars and 2-char windows for longer chunks)
	for (const m of stripped.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
		const seg = m[0];
		if (seg.length <= 6) {
			push(seg);
		} else {
			push(seg.slice(0, 4));
			push(seg.slice(-4));
		}
		if (seg.length >= 4) {
			push(seg.slice(0, 2));
			push(seg.slice(-2));
		}
	}
	return out.slice(0, 8);
}

const NOISE_CLAUSE_RE =
	/^(?:请|帮我|麻烦|然后|另外|顺便|还有|最后|注意|要求|希望|如果|并且|以及|但是|可以|也可以|直接|先|再|把|给|对|让|用|在|我希望|我想|你?(?:看看|看下|看一下)|你(?=[直先再细把给]))+\s*/;
const IGNORE_CLAUSE_RE = /^(?:做建议清单|没选的先留着不做|按你推荐|按推荐|全部做|全做|梳理一下|分析一下|复核\s)/;
/** A question, or how one feels about it: nothing to tick off. */
const QUESTION_RE = /[吗呢]$|如何|怎么|什么|哪[些里个]|有没有|能否|能不能|是否|是不是|为什么|觉得|[?？]$|太.{1,5}了$|了(?:很多|不少|一些)?$/;
/** What can be held against the report: something to do, or a wish of more / less. */
const ACTION_RE =
	/改|修|加(?!载)|增|去掉|去除|删|移除|做|实现|优化|合入|合并|支持|换|调[整用大小]|生成|写|整理|统一|放[到在]|显示|隐藏|补|接入|升级|清理|恢复|迁移|更新|提供|丰富|适配|拆|不要|别|更[多大小快好有加]|保留|检查|核对|验证/;
/** Said by the app or a command, not by the user: what was asked for is somewhere else. */
const RELAY_RE = /^(?:\[后台任务完成通知\]|\/\w+\s+(?:接手|复核|接着)|回答你的问题)/;

/** Clean a free-text prompt into compact requirement titles (zero LLM). */
export function splitPromptRequirements(prompt: string): Array<{ title: string; keywords: string[] }> {
	const raw = String(prompt ?? '')
		.split('Hermes 附加上下文')[0]
		.trim()
		.replace(/^\/\w+\s+(?:改\s+)?(?!接手|复核|接着)/, '');
	if (!raw || RELAY_RE.test(raw)) return [];

	const cards: Array<{ title: string; keywords: string[] }> = [];
	const seen = new Set<string>();
	const addCard = (title: string, extraKeywords: string[] = []) => {
		const full = title.replace(/\s+/g, ' ').trim();
		const clean = full.length > 22 ? `${full.slice(0, 21)}…` : full;
		if (clean.length < 2) return;
		const key = clean.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		const kws = [...new Set([...extraKeywords, ...keywordsOf(clean)])].slice(0, 8);
		cards.push({ title: clean, keywords: kws });
	};

	// 1. Explicit numbered/bulleted lines first
	const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	for (const line of lines) {
		const m = /^(?:[-*•]|\d{1,2}[.、)）])\s*(?:\[[ xX]\]\s*)?(.+)$/.exec(line);
		if (m) {
			const head = m[1].split(/[：:——]/)[0].trim();
			if (head && !IGNORE_CLAUSE_RE.test(head) && !QUESTION_RE.test(head)) addCard(head);
		}
	}

	// 2. Multi-clause comma/semicolon splitting when bullet list didn't already supply enough cards
	if (cards.length < 2) {
		const clauses = raw
			.replace(/```[\s\S]*?```/g, ' ')
			// "改这个 再改那个": a space between Chinese words is a comma
			.replace(/([\u4e00-\u9fff])[ \u3000]+(?=[\u4e00-\u9fff])/g, '$1，')
			.split(/(?<=[？?])|[，,。；;！!\n]+/)
			.map((s) => s.trim().replace(NOISE_CLAUSE_RE, '').trim())
			.filter((s) => s.length >= 3 && !IGNORE_CLAUSE_RE.test(s) && !QUESTION_RE.test(s) && ACTION_RE.test(s));

		for (const clause of clauses) {
			if (cards.length >= MAX_CARDS - 1) break;
			// Skip pure delivery phrases handled by SIGNAL_CARDS below
			if (SIGNAL_CARDS.some((sig) => sig.re.test(clause) && clause.length <= 12)) continue;
			addCard(clause);
		}
	}

	// 3. Well-known delivery signals (折叠屏、测试、发布流程、线上核验、开发分支)
	for (const sig of SIGNAL_CARDS) {
		if (cards.length >= MAX_CARDS) break;
		if (sig.re.test(raw)) addCard(sig.title, sig.keywords);
	}

	return cards.slice(0, MAX_CARDS);
}

/** Find a matching evidence line in report / progress text for a card. */
export function matchCardEvidence(card: Pick<BingoCard, 'title' | 'keywords'>, text: string): string {
	const body = String(text ?? '').trim();
	if (!body) return '';
	const lines = body
		.split(/\r?\n/)
		.map((l) => l.replace(/^[#>*\-\s]+/, '').trim())
		.filter((l) => l.length >= 4);
	const kws = card.keywords.length ? card.keywords : keywordsOf(card.title);
	if (!kws.length) return '';

	let bestLine = '';
	let bestHits = 0;
	for (const line of lines) {
		const lower = line.toLowerCase();
		const hits = kws.reduce((sum, kw) => sum + hitOf(lower, kw.toLowerCase()), 0);
		if (hits > bestHits) {
			bestHits = hits;
			bestLine = line;
		}
	}
	// one short word is in half of all lines: it takes a telling one, or two together
	return bestHits >= 2 ? bestLine.slice(0, 110) : '';
}

function hitOf(line: string, kw: string): number {
	if (!/^[\w/-]+$/.test(kw)) return line.includes(kw) ? (kw.length >= 3 ? 2 : 1) : 0;
	const at = ` ${line.replace(/[^\w/-]+/g, ' ')} `;
	return at.includes(` ${kw}`) ? (kw.length >= 4 ? 2 : 1) : 0;
}

/** Build or hydrate Bingo cards for a task run. */
export function buildBingoCards(opts: {
	runId: string;
	prompt?: string;
	pickedTitles?: readonly string[];
	release?: boolean;
	reportText?: string;
	liveActivity?: string;
}): BingoCard[] {
	const stored = loadBingoState(opts.runId);
	let base: BingoCard[] = [];

	if (stored?.cards?.length) {
		base = stored.cards.map((c) => ({ ...c }));
	} else if (opts.pickedTitles?.length) {
		base = opts.pickedTitles.slice(0, MAX_CARDS).map((title, i) => ({
			id: `s-${i}`,
			title: title.trim().slice(0, 24),
			keywords: keywordsOf(title),
			autoReady: false,
			evidence: '',
			verdict: 'pending' as BingoVerdict,
			source: 'suggestion' as const
		}));
		if (opts.release && base.length < MAX_CARDS) {
			base.push({
				id: 's-rel',
				title: '按发布流程上线',
				keywords: ['推送', 'CI', 'deploy', '部署', '上线', 'healthy'],
				autoReady: false,
				evidence: '',
				verdict: 'pending',
				source: 'suggestion'
			});
		}
	} else if (opts.prompt) {
		const extracted = splitPromptRequirements(opts.prompt);
		base = extracted.map((item, i) => ({
			id: `p-${i}`,
			title: item.title,
			keywords: item.keywords,
			autoReady: false,
			evidence: '',
			verdict: 'pending' as BingoVerdict,
			source: 'prompt' as const
		}));
	}

	const haystack = [opts.reportText ?? '', opts.liveActivity ?? ''].filter(Boolean).join('\n');
	if (haystack) {
		for (const card of base) {
			const hit = matchCardEvidence(card, haystack);
			if (hit) {
				card.autoReady = true;
				if (!card.evidence || opts.reportText) card.evidence = hit;
			}
		}
	}
	return base;
}

const { read: readStates, write: writeStates } = syncedRows<BingoState>('play.bingo', STATE_KEY, 30, (row) => row.updatedAt);

export function loadBingoState(runId: string): BingoState | null {
	if (!runId) return null;
	return readStates()[runId] ?? null;
}

export function saveBingoState(runId: string, cards: BingoCard[]) {
	if (!runId) return;
	const map = readStates();
	map[runId] = { runId, cards, updatedAt: Date.now() };
	writeStates(map);
}

export function summarizeBingo(cards: readonly BingoCard[]) {
	const total = cards.length;
	const checked = cards.filter((c) => c.verdict !== 'pending').length;
	const pass = cards.filter((c) => c.verdict === 'pass').length;
	const issues = cards.filter((c) => c.verdict === 'fail' || c.verdict === 'check' || c.verdict === 'unclear');
	const failed = cards.filter((c) => c.verdict === 'fail').length;
	const ready = cards.filter((c) => c.autoReady).length;
	return {
		total,
		checked,
		pass,
		failed,
		issues,
		ready,
		allChecked: total > 0 && checked === total
	};
}

/** Compose a follow-up prompt from non-pass cards; user reviews and sends manually. */
export function buildBingoFollowup(cards: readonly BingoCard[]): string {
	const items = cards.filter((c) => c.verdict === 'fail' || c.verdict === 'check' || c.verdict === 'unclear');
	if (!items.length) return '';
	const label: Record<BingoVerdict, string> = {
		fail: '未做到，请补做',
		check: '需要确认效果',
		unclear: '报告没说清楚，请补充说明',
		pass: '',
		pending: ''
	};
	const lines = items.map((c, i) => `${i + 1}. ${c.title}（${label[c.verdict]}）`);
	return `对照要求核对后，请补充处理以下几项：\n${lines.join('\n')}`;
}

/**
 * Reward finishing an inspection card set inside `change((s) => ...)`.
 * Equally rewards spotting gaps and confirming full passes (never incentivizes blind passes).
 */
export function claimBingoReward(s: OrbitSave, runId: string, cards: readonly BingoCard[]): number {
	const sum = summarizeBingo(cards);
	if (!sum.allChecked) return 0;
	const wasMarked = marked(s, 'bingo', runId);
	const paid = takePerk(s, 'bingo', runId, BINGO_COINS);
	if (!wasMarked) {
		add(s, 'bingo.cards', sum.total);
		if (sum.failed > 0) add(s, 'bingo.caught', sum.failed);
	}
	return paid;
}

/** Mark only cards that already have matched report evidence (`autoReady && pending`) as `'pass'`. */
export function markEvidencePass(cards: readonly BingoCard[]): BingoCard[] {
	return cards.map((card) =>
		card.autoReady && card.verdict === 'pending' ? { ...card, verdict: 'pass' as BingoVerdict } : card
	);
}

export interface BingoInspectorStats {
	cards: number;
	caught: number;
	rank: string;
}

/** Read cumulative acceptance inspection stats from existing `bingo.cards` / `bingo.caught` counters. */
export function bingoInspectorStatsOf(s: OrbitSave): BingoInspectorStats {
	const cards = num(s, 'bingo.cards');
	const caught = num(s, 'bingo.caught');
	const rank =
		caught >= 10 || cards >= 40
			? '金牌总检官'
			: caught >= 4 || cards >= 15
				? '资深验收官'
				: cards >= 4
					? '认真核对员'
					: '新晋验收员';
	return { cards, caught, rank };
}
