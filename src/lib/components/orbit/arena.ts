/** 真题擂台: a question one really asked, two models, their names covered until one answer is picked.
 * The pick counts with all the other blind ones (blind.ts), and once more by the kind of question. */
import type { OrbitSave } from '$lib/apis/hermes';
import { countPick, rememberNames, tasteList, tasteOf, type TasteOf } from './blind';
import { marked, QUIZ_COINS, takePerk } from './perk';
import { add, num } from './save';

export type Kind = 'code' | 'write' | 'ask';
export const KIND_NAME: Record<Kind, string> = { code: '写代码的题', write: '写东西的题', ask: '问事情的题' };
const CODE = /```|代码|报错|函数|接口|脚本|正则|编译|部署|数据库|命令行|\b(bug|error|python|js|ts|javascript|typescript|java|rust|go|sql|css|html|svelte|react|vue|docker|nginx|git|linux|bash|shell|api|json|regex)\b/i;
const WRITE = /翻译|润色|改写|重写|扩写|缩写|仿写|续写|文案|邮件|标题|周报|总结成|写一(篇|段|封|个|首|份)|起个?名/;
export const kindOf = (question: string): Kind => (CODE.test(question) ? 'code' : WRITE.test(question) ? 'write' : 'ask');

export interface Bout {
	id: string;
	question: string;
	kind: Kind;
	/** in the order they stand on the page */
	sides: { model: string; label: string; text: string }[];
}

/** What a model said, without its thinking. */
export const spoken = (response: unknown): string => {
	const content = (response as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
	return (typeof content === 'string' ? content : '')
		.replace(/<details[\s\S]*?<\/details>/gi, '')
		.replace(/<think>[\s\S]*?<\/think>/gi, '')
		.trim();
};

const tasteKey = (kind: Kind): TasteOf => `q.${kind}`;
/** To be used inside `change`: a bout counts once; what it brought. `won`: none for a draw. */
export function settleBout(s: OrbitSave, bout: Bout, won?: string): number {
	if (marked(s, 'quiz', bout.id)) return 0;
	rememberNames(
		s,
		new Map(bout.sides.map((side) => [side.model, side.label]))
	);
	countPick(s, tasteKey(bout.kind), bout.sides.map((side) => side.model), won);
	add(s, `quiz.${bout.kind}`);
	return takePerk(s, 'quiz', bout.id, QUIZ_COINS);
}

/** Enough bouts of a kind, and one picked clearly more often than the next. */
export const ENOUGH = { bouts: 4, won: 3 };
export function verdictOf(s: OrbitSave, kind: Kind): { key: string; name: string; won: number; bouts: number } | null {
	const bouts = num(s, `quiz.${kind}`);
	const rows = tasteList(s, tasteKey(kind)).sort((a, b) => b.won - a.won);
	const [first, second] = rows;
	if (bouts < ENOUGH.bouts || !first || first.won < ENOUGH.won || first.won <= (second?.won ?? 0)) return null;
	return { key: first.key, name: first.name, won: first.won, bouts };
}

export const KINDS: readonly Kind[] = ['code', 'write', 'ask'];

export interface ArenaKindBoard {
	kind: Kind;
	label: string;
	bouts: number;
	top: { name: string; won: number; shown: number; rate: number } | null;
}

/** Per-category blind-bout leaderboard built from real user picks. */
export function arenaBoardOf(s: OrbitSave): ArenaKindBoard[] {
	return KINDS.map((kind) => {
		const bouts = num(s, `quiz.${kind}`);
		const rows = tasteList(s, tasteKey(kind)).sort((a, b) => b.won / Math.max(1, b.shown) - a.won / Math.max(1, a.shown) || b.won - a.won);
		const first = rows[0];
		return {
			kind,
			label: KIND_NAME[kind],
			bouts,
			top: first
				? {
						name: first.name,
						won: first.won,
						shown: first.shown,
						rate: Math.round((first.won / Math.max(1, first.shown)) * 100)
					}
				: null
		};
	});
}

/** Pick two models most informative to pit against each other for `kind` (least-tested or closest rivals). */
export function smartPairFor(
	s: OrbitSave,
	kind: Kind,
	seats: ReadonlyArray<{ id: string; name: string }>
): [string, string] | null {
	if (seats.length < 2) return null;
	const ranked = seats.map((seat) => {
		const { shown, won } = tasteOf(s, tasteKey(kind), seat.id);
		return { id: seat.id, shown, rate: shown ? won / shown : 0.5 };
	});
	const sortedByFewest = [...ranked].sort((a, b) => a.shown - b.shown);
	if (sortedByFewest[0].shown === 0) {
		const leader = [...ranked].sort((a, b) => b.rate - a.rate || b.shown - a.shown).find((r) => r.id !== sortedByFewest[0].id);
		return [leader?.id ?? sortedByFewest[1].id, sortedByFewest[0].id];
	}
	// All tested: pick the top two closest contenders
	const byRate = [...ranked].sort((a, b) => b.rate - a.rate || b.shown - a.shown);
	return [byRate[0].id, byRate[1].id];
}
