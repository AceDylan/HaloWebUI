/** 蒙眼挑 in 各自回答 and 独立评审: the answers stand as 甲、乙、丙 until one is picked. The page is given
 * a copy of the question without a name in it, so nothing below can let one slip. */
import type { DiscussAsk } from '$lib/apis/discussions';
import { blindOrder } from '$lib/components/orbit/blind';

const LETTERS = ['甲', '乙', '丙', '丁', '戊', '己'];
export const BLIND_MODES = ['compare', 'review'];

/** The first round's answers that were written: what one picks from. */
export const answersOf = (ask: DiscussAsk) => ask.turns.filter((turn) => turn.round === 1 && turn.status === 'done' && turn.content);
const settledRound = (ask: DiscussAsk) =>
	ask.turns.filter((turn) => turn.round === 1).length >= ask.seats.length &&
	ask.turns.every((turn) => turn.round !== 1 || !['waiting', 'streaming'].includes(turn.status));
const live = (ask: DiscussAsk) => ask.status === 'running' || ask.status === 'concluding';

/** Whether the names stay covered: not once picked, nor when fewer than two answers will ever come. */
export const isCovered = (ask: DiscussAsk, picked: boolean) => !!ask.blind && !picked && (live(ask) || answersOf(ask).length >= 2);
export const canPick = (ask: DiscussAsk) => answersOf(ask).length >= 2 && (!live(ask) || settledRound(ask));

/** Each seat's letter: in an order of its own, since the user knows the one they set. */
export function lettersOf(ask: DiscussAsk): Map<string, string> {
	return new Map(blindOrder(ask.id, ask.seats.length).map((at, i) => [ask.seats[at].id, LETTERS[i] ?? String(i + 1)]));
}

/** The question as it may be shown meanwhile: no names, no times, no later round, no conclusion. */
export function coverAsk(ask: DiscussAsk): DiscussAsk {
	const letters = lettersOf(ask);
	const order = [...letters.keys()];
	const host = { ...ask.moderator, model: '', name: '主持人' };
	const turns = ask.turns
		.filter((turn) => turn.round === 1)
		.map((turn) => ({
			...turn,
			usage: undefined,
			startedAt: null,
			endedAt: null,
			imagesDropped: undefined,
			lookup: null,
			error: turn.error ? '没说完' : turn.error,
			retry: turn.retry ? { ...turn.retry, error: '' } : turn.retry
		}));
	return {
		...ask,
		seats: order.map((id) => ({ id, model: '', name: letters.get(id)!, label: letters.get(id)!, role: '' })),
		moderator: host,
		turns,
		swaps: undefined,
		planning: null,
		matching: null,
		signoff: null,
		previousConclusions: [],
		usage: {},
		error: ask.error ? '没有写完' : ask.error,
		illustration: null,
		card: null,
		conclusion: { ...ask.conclusion, model: '', name: '主持人', content: '', usage: undefined, standIn: null, startedAt: null, endedAt: null, error: null, retry: null }
	};
}
