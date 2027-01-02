/**
 * 指令卡组工坊 (PromptDeck — Batch 8 / #389):
 * Audits the user's prompt library in `/workspace/prompts` (variable slots, preset dispatch,
 * active ratio) and adds a "手气抽一卡" draw bench to play a prompt into a new chat
 * (with 4 curated starter cards when the deck is sparse). What one keeps typing can be cast into a
 * card, and a card nobody played for a month waits to be changed or deleted.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import type { Said } from '$lib/apis/prompts/use';
import { DECK_COINS, marked, takePerk } from './perk';
import { hash, seeded, shuffle } from './rand';
import { add, num } from './save';

export interface PromptCardLike {
	id: string;
	name?: string | null;
	command?: string | null;
	content?: string | null;
	tags?: string[] | null;
	attachments?: unknown[];
	data?: { dispatch?: string | null } | null;
	is_active?: boolean;
	user_id?: string;
	meta?: { used?: { n?: number; at?: number } } | null;
	created_at?: number | null;
	updated_at?: number | null;
}

const DAY = 86400_000;
/** A card not played for so long waits for 回炉. */
export const STALE_DAYS = 30;
/** when this card was last of use, in ms: played, written, or said to be worth keeping */
const lastOf = (card: PromptCardLike, still: (id: string) => number) =>
	Math.max((card.meta?.used?.at ?? 0) * 1000, (card.updated_at ?? card.created_at ?? 0) * 1000, still(`prompt:${card.id}`));

/** One's own cards not used for a month, the longest first. Uses are only counted since `since`
 * (ms; 0: not yet), so before that month is over none is. */
export function staleCards<T extends PromptCardLike>(cards: readonly T[], owner: string, since: number, still: (id: string) => number, now = Date.now()): T[] {
	if (!since || now - since < STALE_DAYS * DAY) return [];
	return cards
		.filter((card) => card.user_id === owner && card.is_active !== false && now - lastOf(card, still) >= STALE_DAYS * DAY)
		.sort((a, b) => lastOf(a, still) - lastOf(b, still) || (a.id < b.id ? -1 : 1));
}

export const staleText = (card: PromptCardLike, now = Date.now()) =>
	card.meta?.used?.at ? `${Math.floor((now - card.meta.used.at * 1000) / DAY)} 天没用过` : '一个多月没用过';

/** The card an often typed sentence becomes: an opening ends ready for what comes behind it. */
export const castOf = (one: Said) => ({
	name: one.text.replace(/\s+/g, ' ').slice(0, 14),
	content: one.opening ? `${one.text.trim()}：\n` : one.text.trim()
});

export interface DrawnPromptCard {
	id: string;
	name: string;
	command: string;
	content: string;
	vars: string[];
	isStarter: boolean;
}

export interface PromptDeckAudit {
	total: number;
	activeCount: number;
	withVarsCount: number;
	withDispatchCount: number;
	rankLabel: string;
	tip: string;
}

export const STARTER_CARDS: DrawnPromptCard[] = [
	{
		id: 'starter-review',
		name: '代码改动快速审阅',
		command: '/code-review',
		content:
			'请按「正确性 / 边界条件 / 回归风险 / 可简化点」四项审阅下面这段改动，只列真正值得改的问题，给出最小改法：\n\n{{代码或diff}}',
		vars: ['代码或diff'],
		isStarter: true
	},
	{
		id: 'starter-brief',
		name: '长文三段式提炼',
		command: '/brief',
		content:
			'请把下面内容压缩成：① 一句话结论 ② 3–5 条关键事实（保留数字和出处） ③ 对我接下来行动的影响：\n\n{{原文内容}}',
		vars: ['原文内容'],
		isStarter: true
	},
	{
		id: 'starter-compare',
		name: '方案利弊决策卡',
		command: '/compare',
		content:
			'围绕目标「{{目标}}」，对比「{{方案A}}」和「{{方案B}}」的落地成本、维护隐患与可逆性，最后直接给一个首选建议和反面提醒。',
		vars: ['目标', '方案A', '方案B'],
		isStarter: true
	},
	{
		id: 'starter-postmortem',
		name: '故障复盘行动单',
		command: '/postmortem',
		content:
			'根据以下现象与日志，列出：① 直接根因 ② 最小止血步骤 ③ 防止复发的验证点，禁止给空泛建议：\n\n{{现象与日志}}',
		vars: ['现象与日志'],
		isStarter: true
	}
];

export function extractPromptVars(content: string | null | undefined): string[] {
	const text = String(content || '');
	const seen = new Set<string>();
	const out: string[] = [];
	for (const m of text.matchAll(/\{\{\s*([^{}|]+?)(?:\s*\|[^{}]*)?\s*\}\}/g)) {
		const key = m[1].trim();
		if (key && !seen.has(key)) {
			seen.add(key);
			out.push(key);
		}
	}
	return out;
}

/** Names the message box fills by itself ({{CURRENT_DATE}}, {{CLIPBOARD}}…). */
const ITS_OWN = /^[A-Z][A-Z0-9_]*$/;
export const askedVars = (vars: readonly string[]) => vars.filter((name) => !ITS_OWN.test(name));

/** The card's words with what was filled in; what was left empty keeps its {{name}}. */
export const filledCard = (content: string, values: Record<string, string>) =>
	content.replace(/\{\{\s*([^{}|]+?)(?:\s*\|[^{}]*)?\s*\}\}/g, (whole, name: string) => values[name.trim()]?.trim() || whole);

export function analyzePromptDeck(prompts: readonly PromptCardLike[]): PromptDeckAudit {
	const list = Array.isArray(prompts) ? prompts : [];
	const total = list.length;
	const activeCount = list.filter((p) => p.is_active !== false).length;
	const withVarsCount = list.filter((p) => extractPromptVars(p.content).length > 0).length;
	const withDispatchCount = list.filter(
		(p) => Boolean(p.data?.dispatch) || (p.attachments?.length ?? 0) > 0
	).length;

	const rankLabel =
		total >= 12 && withVarsCount >= 4
			? '王牌指令卡组'
			: total >= 5
				? '进阶实用卡组'
				: total > 0
					? '起步卡组'
					: '空卡槽待装填';

	const tip =
		total === 0
			? '还没有自建提示词，可以先点「手气抽一卡」收一张精选模板。'
			: withVarsCount === 0
				? '提示词里写上 {{主题}}，用的时候会弹窗让你填。'
				: '随手抽一张来试。';

	return {
		total,
		activeCount,
		withVarsCount,
		withDispatchCount,
		rankLabel,
		tip
	};
}

export function drawPromptCard(
	prompts: readonly PromptCardLike[],
	excludeId = '',
	seed = Math.random()
): DrawnPromptCard {
	const active = (prompts ?? []).filter((p) => p.is_active !== false && (p.content || p.name));
	if (active.length > 0) {
		const pool = active.length > 1 && excludeId ? active.filter((p) => p.id !== excludeId) : active;
		const picked = pool[Math.floor(Math.abs(seed) * pool.length) % pool.length] ?? pool[0];
		return {
			id: picked.id,
			name: (picked.name || picked.command || '未命名指令').trim(),
			command: (picked.command || '').trim(),
			content: String(picked.content || '').trim(),
			vars: extractPromptVars(picked.content),
			isStarter: false
		};
	}
	const pool =
		STARTER_CARDS.length > 1 && excludeId
			? STARTER_CARDS.filter((c) => c.id !== excludeId)
			: STARTER_CARDS;
	return pool[Math.floor(Math.abs(seed) * pool.length) % pool.length] ?? STARTER_CARDS[0];
}

export function claimDeckReward(s: OrbitSave, drawKey: string): number {
	if (!drawKey) return 0;
	const fresh = !marked(s, 'deck', drawKey);
	const paid = takePerk(s, 'deck', drawKey, DECK_COINS);
	if (fresh) {
		add(s, 'deck.draws', 1);
	}
	return paid;
}

export function deckStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.deck'),
		draws: num(s, 'deck.draws')
	};
}

export function deckMasteryOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.deck'),
		draws: num(s, 'deck.draws'),
		cast: num(s, 'deck.cast')
	};
}

/** Deal a 3-card pack (pick 1 of 3) from active user prompts, topping up with starter cards if needed. */
export function drawPromptPack(
	prompts: readonly PromptCardLike[],
	count = 3,
	seed = 1
): DrawnPromptCard[] {
	const active: DrawnPromptCard[] = (prompts ?? [])
		.filter((p) => p.is_active !== false && (p.content || p.name))
		.map((picked) => ({
			id: picked.id,
			name: (picked.name || picked.command || '未命名指令').trim(),
			command: (picked.command || '').trim(),
			content: String(picked.content || '').trim(),
			vars: extractPromptVars(picked.content),
			isStarter: false
		}));
	const pool = active.length >= count ? active : [...active, ...STARTER_CARDS];
	return shuffle(pool, seeded(hash(`pdpack.${seed}`))).slice(0, Math.min(count, pool.length));
}
