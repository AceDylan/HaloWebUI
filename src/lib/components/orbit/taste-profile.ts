/**
 * 我的眼光：基于 HaloWebUI 真实嵌入式玩法记录生成指挥官 5 维风格画像与今日顺手可玩推荐。
 * 纯函数模块（无 DOM）。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { leftToday } from './perk';
import type { PlayOf } from './plays';
import { num } from './save';

export type PersonaDimId = 'blind' | 'review' | 'intel' | 'dispatch' | 'craft';

export interface PersonaDim {
	id: PersonaDimId;
	label: string;
	title: string;
	count: number;
	pct: number;
	color: string;
}

export interface CommanderPersona {
	title: string;
	summary: string;
	total: number;
	dims: PersonaDim[];
}

const DIM_META: ReadonlyArray<{ id: PersonaDimId; label: string; title: string; color: string; keys: string[] }> = [
	{
		id: 'blind',
		label: '眼力盲测',
		title: '盲测裁判长',
		color: '#a46bff',
		keys: ['blind.i', 'blind.c', 'blind.d', 'perk.quiz', 'perk.card', 'perk.side']
	},
	{
		id: 'review',
		label: '审校挑刺',
		title: '铁面质检官',
		color: '#ff7d5c',
		keys: ['perk.xrev', 'perk.hunt', 'perk.inspect', 'perk.audit', 'perk.bingo']
	},
	{
		id: 'intel',
		label: '搜证考据',
		title: '星际考据家',
		color: '#55bdff',
		keys: ['perk.check', 'perk.dig', 'perk.intel', 'perk.drill', 'perk.source', 'perk.verify', 'perk.scout']
	},
	{
		id: 'dispatch',
		label: '整理调度',
		title: '秩序调度长',
		color: '#46d39a',
		keys: ['perk.tower', 'perk.fleet', 'perk.sort', 'perk.sweep', 'perk.cargo', 'perk.vault', 'perk.memory', 'perk.errand', 'perk.medic', 'perk.mend', 'perk.logbook', 'perk.bet']
	},
	{
		id: 'craft',
		label: '创意工坊',
		title: '灵感大工匠',
		color: '#ffc83d',
		keys: ['perk.pmatch', 'perk.forge', 'perk.prep', 'perk.craft', 'perk.deck', 'perk.chain', 'perk.radio', 'perk.daylog']
	}
];

export function commanderPersonaOf(s: OrbitSave): CommanderPersona {
	const raw = DIM_META.map((m) => ({
		...m,
		count: m.keys.reduce((sum, k) => sum + num(s, k), 0)
	}));
	const total = raw.reduce((sum, r) => sum + r.count, 0);
	const peak = Math.max(1, ...raw.map((r) => r.count));
	const dims: PersonaDim[] = raw.map((r) => ({
		id: r.id,
		label: r.label,
		title: r.title,
		count: r.count,
		pct: r.count ? Math.max(12, Math.round((r.count / peak) * 100)) : 0,
		color: r.color
	}));
	if (total === 0) {
		return {
			title: '见习指挥官',
			summary: '平时在 HaloWebUI 干活时顺手点几次盲测、抽查、复核或工坊玩法，这里会绘出你的专属风格画像。',
			total: 0,
			dims
		};
	}
	const top = [...dims].sort((a, b) => b.count - a.count)[0];
	const activeDims = dims.filter((d) => d.count > 0).length;
	return {
		title: activeDims >= 4 && total >= 25 ? `全能 · ${top.title}` : top.title,
		summary: `已在 HaloWebUI 真实干活中触发 ${total} 次互动玩法，涉猎 ${activeDims} / 5 大维度，最擅长「${top.label}」。`,
		total,
		dims
	};
}

/** Pick up to `limit` enabled, directly reachable embedded plays that still pay coins today. */
export function dailyPlayPicksOf(s: OrbitSave, openPlays: readonly PlayOf[], limit = 3): PlayOf[] {
	return openPlays
		.filter((p) => Boolean(p.href || p.open) && leftToday(s, p.kind) > 0)
		.sort((a, b) => {
			// Prefer plays the user hasn't discovered yet, or plays with remaining daily quota
			const seenA = a.told(s) ? 1 : 0;
			const seenB = b.told(s) ? 1 : 0;
			return seenA - seenB || a.id.localeCompare(b.id);
		})
		.slice(0, limit);
}
