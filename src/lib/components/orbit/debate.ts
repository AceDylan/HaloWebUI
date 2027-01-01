/** 先选边 of a 正反辩论: where one stands before it and after it. The answers reach no model. */
import type { DiscussAsk, DiscussSideNote } from '$lib/apis/discussions';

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
