/** 举牌: one press under a turn says 「没说服我」 or 「要出处」 to whoever speaks next, and to the
 * moderator. What it sends is an ordinary interjection that also names the turn. */
import type { DiscussAsk, DiscussCard, DiscussInterjection, DiscussTurn } from '$lib/apis/discussions';

export const CARDS: { card: DiscussCard; label: string }[] = [
	{ card: 'doubt', label: '没说服我' },
	{ card: 'source', label: '要出处' }
];
/** Shared with what is typed (MAX_INTERJECTIONS in discussion_room.py). */
export const MAX_NOTES = 8;
/** Enough of it written to judge. */
const SOME = 60;

/** Only where somebody answers somebody: not 各自回答, 独立评审, 头脑风暴 or 挑毛病. */
export const cardsOpen = (ask: DiscussAsk) =>
	ask.status === 'running' && (ask.mode === 'roundtable' || ask.mode === 'debate') && !ask.critique;
export const cardable = (turn: DiscussTurn) =>
	turn.status === 'done' ? !!turn.content : turn.status === 'streaming' && turn.content.length >= SOME;

export const raisedAt = (ask: DiscussAsk, turnId: string) => (ask.interjections ?? []).filter((note) => note.card && note.turnId === turnId);
/** Who answers it: nobody speaks after the last round but the moderator. */
export const answeredBy = (ask: DiscussAsk, afterRound: number): 'next' | 'moderator' => (afterRound < ask.rounds ? 'next' : 'moderator');

export function cardText(ask: DiscussAsk, turn: DiscussTurn, card: DiscussCard): string {
	const who = ask.seats.find((seat) => seat.id === turn.seat)?.label ?? turn.seat;
	const last = answeredBy(ask, ask.round || turn.round) === 'moderator';
	if (ask.lang === 'en') {
		const about = `About ${who} in round ${turn.round}: `;
		if (card === 'doubt')
			return about + (last ? 'not convinced. Say in the conclusion whether this holds, and why.' : 'not convinced. Answer this first in the next round: give your grounds, or change your position.');
		return about + (last ? 'where does this come from? Say in the conclusion what it rests on.' : 'where does this come from? In the next round, first give the source of the key claims, or say plainly that it is a guess.');
	}
	const about = `对 ${who} 第 ${turn.round} 轮的发言：`;
	if (card === 'doubt') return about + (last ? '没说服我。请在结论里说清这一点站不站得住，依据是什么。' : '没说服我。请在下一轮先回应这一点，给出依据，或者改口。');
	return about + (last ? '要出处。请在结论里说清关键说法有没有来源。' : '要出处。请在下一轮先给出关键说法的来源，给不出就直说是推测。');
}

/** What was raised, beside what its speaker said next. `reply` is missing when it was the last round
 * (the conclusion answers) or nothing more was said. */
export type CardPair = { key: string; note: DiscussInterjection; turn: DiscussTurn; who: string; reply: DiscussTurn | null; last: boolean };
export const cardPairs = (ask: DiscussAsk): CardPair[] =>
	(ask.interjections ?? []).flatMap((note) => {
		const turn = note.card && ask.turns.find((t) => t.id === note.turnId);
		if (!turn) return [];
		const reply = ask.turns
			.filter((t) => t.seat === turn.seat && t.round > note.afterRound && t.content)
			.sort((a, b) => a.round - b.round)[0];
		const who = ask.seats.find((seat) => seat.id === turn.seat)?.label ?? turn.seat;
		return [{ key: `${turn.id}.${note.card}`, note, turn, who, reply: reply ?? null, last: answeredBy(ask, note.afterRound) === 'moderator' }];
	});

const KEY = 'halo.discuss.cards.v1';
export type Verdict = 'yes' | 'no';
const readAll = (): Record<string, Verdict> => {
	try {
		const all = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
	} catch {
		return {};
	}
};
/** What one thought of the answers, kept on this device. */
export const verdictsOf = (askId: string): Record<string, Verdict> =>
	Object.fromEntries(Object.entries(readAll()).flatMap(([key, v]) => (key.startsWith(`${askId}|`) ? [[key.slice(askId.length + 1), v]] : [])));
export function judge(askId: string, key: string, verdict: Verdict) {
	try {
		const rest = Object.entries(readAll()).filter(([k]) => k !== `${askId}|${key}`);
		localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...rest.slice(-199), [`${askId}|${key}`, verdict]])));
	} catch {
		/* storage is full or off: it counts for this visit */
	}
}
