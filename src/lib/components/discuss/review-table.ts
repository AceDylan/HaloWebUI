/** 独立评审, round 2: every reviewer saw the other answers under letters of its own (backend
 * utils/discussion_room.py review_letters). Who they stand for, and the scores in one place. */
import type { DiscussAsk, DiscussSeat } from '$lib/apis/discussions';

const answered = (ask: DiscussAsk, seatId: string) => ask.turns.some((turn) => turn.round === 1 && turn.seat === seatId && turn.status === 'done');

/** What 「回答 A」 means in this reviewer's words; none for a turn that had no letters before it. */
export function aliasesOf(ask: DiscussAsk, turn: { round: number; seat: string }): { letter: string; label: string }[] {
	if (ask.mode !== 'review' || turn.round < 2) return [];
	return ask.seats
		.filter((seat) => seat.id !== turn.seat)
		.map((seat, i) => ({ letter: String.fromCharCode(65 + i), label: seat.label, id: seat.id }))
		.filter((one) => answered(ask, one.id))
		.map(({ letter, label }) => ({ letter, label }));
}
export const aliasLine = (aliases: { letter: string; label: string }[]) =>
	aliases.length ? `这里的 ${aliases.map(({ letter, label }) => `${letter} 是 ${label}`).join('，')}` : '';

export type ScoreRow = { seat: DiscussSeat; average: number; by: { label: string; score: number }[] };
/** The answers by the score they got, best first. Nothing when no reviewer wrote a score line. */
export function scoreRows(ask: DiscussAsk): ScoreRow[] {
	if (ask.mode !== 'review') return [];
	const rows = ask.seats.map((seat) => {
		const by = ask.turns.flatMap((turn) => {
			const score = turn.status === 'done' ? turn.scores?.[seat.id] : undefined;
			return typeof score === 'number' ? [{ label: ask.seats.find((one) => one.id === turn.seat)?.label ?? turn.seat, score }] : [];
		});
		return { seat, by, average: by.length ? by.reduce((sum, one) => sum + one.score, 0) / by.length : 0 };
	});
	return rows.filter((row) => row.by.length).sort((a, b) => b.average - a.average || b.by.length - a.by.length);
}
export const shownScore = (score: number) => String(Math.round(score * 10) / 10);
