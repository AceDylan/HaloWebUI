/**
 * 指令卡组工坊 (PromptDeck — Batch 8 / #389):
 * Audits the user's prompt library in `/workspace/prompts` (variable slots, preset dispatch,
 * active ratio) and adds a "手气抽一卡" draw bench to preview & copy a prompt for quick use
 * (with 4 curated starter cards when the deck is sparse — copy-only, zero DB auto-writes).
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { DECK_COINS, marked, takePerk } from './perk';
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
}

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
			? '还没有自建提示词，可以先点「手气抽一卡」复制精选模板去新建。'
			: withVarsCount === 0
				? '试试在提示词里写 {{主题}} 变量槽位，复用时就能自动弹窗填空。'
				: `已装备 ${withVarsCount} 张变量卡、${withDispatchCount} 张预设配装卡，随时可抽卡试跑。`;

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

export const deckRewarded = (s: OrbitSave, drawKey: string) => marked(s, 'deck', drawKey);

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
