/** 先选边 of a 正反辩论: where one stands before it and after it. The answers reach no model. */
import type { DiscussAsk, DiscussSideNote } from '$lib/apis/discussions';
import type { OrbitSave } from '$lib/apis/hermes';
import { num } from './save';

export const SIDES = [
	{ id: 'pro', label: '偏正方' },
	{ id: 'con', label: '偏反方' },
	{ id: 'unsure', label: '说不准' }
] as const;
export type Side = (typeof SIDES)[number]['id'];
export const sideLabel = (side: Side) => SIDES.find((one) => one.id === side)?.label ?? '';

/** Roles can be renamed: without a 正方 and a 反方 there are no sides to take. */
export const hasSides = (ask: DiscussAsk) =>
	ask.mode === 'debate' && ['正方', '反方'].every((side) => ask.seats.some((seat) => seat.role?.startsWith(side)));

export type SideStep = 'before' | 'wait' | 'after' | 'who' | 'done';
/** What is asked now; null: nothing (the debate was over before one said anything). */
export function sideStep(ask: DiscussAsk, note: DiscussSideNote | undefined): SideStep | null {
	if (!hasSides(ask)) return null;
	const over = ask.conclusion?.status === 'done';
	if (!note?.before) return over || !['running', 'concluding'].includes(ask.status) ? null : 'before';
	if (!over) return 'wait';
	if (!note.after) return 'after';
	return note.after !== note.before && !note.by ? 'who' : 'done';
}

export function sideWords(ask: DiscussAsk, note: DiscussSideNote): string {
	if (!note.before || !note.after) return '';
	if (note.before === note.after) return note.after === 'unsure' ? '听完还是说不准' : `你没改主意，还是${sideLabel(note.after)}`;
	const seat = ask.seats.find((one) => one.id === note.by);
	return `你从「${sideLabel(note.before)}」变成「${sideLabel(note.after)}」${seat ? `，是 ${seat.label} 说动的` : ''}`;
}

export interface DebateStanceStats {
	total: number;
	moved: number;
	swayRate: number;
	persona: string;
}

/** Summarise personal debate stance tendency from existing `side.n` & `side.moved` counters. */
export function debateStanceStatsOf(s: OrbitSave): DebateStanceStats {
	const total = num(s, 'side.n');
	const moved = num(s, 'side.moved');
	const swayRate = total ? Math.round((moved / total) * 100) : 0;
	const persona =
		total < 2
			? '初入辩论场'
			: swayRate >= 55
				? '从善如流派'
				: swayRate >= 25
					? '兼听则明派'
					: '立场坚定派';
	return { total, moved, swayRate, persona };
}

/** Compare user's final stance against the moderator's verdict. */
export function agreeWithJudgeOf(ask: DiscussAsk, note: DiscussSideNote | undefined): string {
	const winner = ask.conclusion?.winner;
	if (!winner || !note?.after || note.after === 'unsure') return '';
	if (winner === note.after) return '与主持人英雄所见略同';
	if (winner === 'pro' || winner === 'con') return '你坚持了自己的独立判断';
	return '';
}
