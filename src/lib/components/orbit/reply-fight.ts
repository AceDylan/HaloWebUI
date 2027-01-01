/** What an answer being written does, as a fight (WorkScene.svelte): each tool it used, each search,
 * and every stretch of thinking or writing is one blow, and eight of them beat a foe. Read off the
 * message alone; nothing happens in the scene that did not happen in the answer. */
import { extractToolCallTokens } from '$lib/utils/run-activity';
import { getToolCallOutcome, getToolCallPreview, getToolLabel } from '$lib/utils/tool-call-preview';
import { type BeatKind, type Blow, BLOWS, FAILED_COLOR, type FightView, foeAt, skyOf } from './battle';
import { hash } from './rand';

/** blows to a foe */
export const RALLY = 8;
const THOUGHT_CHARS = 200;
const BODY_CHARS = 120;
/** news that came all at once is not told one by one */
const AT_ONCE = 3;

export interface Hit {
	tag: string;
	kind: BeatKind;
	failed?: boolean;
}

/** The scene after as many hits as there are colours. */
export function rallyView(seed: string, colors: readonly string[], left = '', name = ''): FightView {
	const level = Math.floor(colors.length / RALLY);
	const foe = foeAt(seed, level);
	return {
		key: `${seed}:${level}`,
		foe,
		sky: skyOf(foe, level),
		planet: (hash(seed) + level * 5) % 12,
		life: Array.from({ length: RALLY }, (_, i) => colors[level * RALLY + i] ?? null),
		title: `第 ${level + 1} 关 · ${name || foe.name}`,
		left
	};
}
export const colorOf = (hit: Hit) => (hit.failed ? FAILED_COLOR : BLOWS[hit.kind].color);
export function rallyBlows(seed: string, colors: readonly string[], hits: readonly Hit[], left = ''): Blow[] {
	let now = [...colors];
	return hits.map((hit) => {
		const before = rallyView(seed, now, left);
		const color = colorOf(hit);
		now = [...now, color];
		const level = now.length / RALLY;
		return {
			tag: hit.tag,
			kind: hit.kind,
			icon: BLOWS[hit.kind].icon,
			color,
			failed: hit.failed === true,
			before,
			view: rallyView(seed, now, left),
			fell: Number.isInteger(level) ? `第 ${level} 关 打赢了` : undefined
		};
	});
}

const KINDS: Array<[RegExp, BeatKind]> = [
	[/web|browser|fetch|http|url/, 'web'],
	[/image|video|deploy|push|send|publish|cron|schedule/, 'ship'],
	[/terminal|bash|shell|exec|process|code|test/, 'test'],
	[/write|edit|patch|create|update|save/, 'forge'],
	[/read|search|find|list|view|grep|memor|skill|session|note|knowledge/, 'scout']
];
export const toolKind = (name: string): BeatKind => KINDS.find(([re]) => re.test(name.toLowerCase()))?.[1] ?? 'other';

export interface ReplyFacts {
	tools: Hit[];
	/** searches it was given before it began */
	searches: number;
	/** characters thought and written */
	thought: number;
	body: number;
	/** what it is doing now */
	doing: string;
}
export type Status = { action?: string; done?: boolean; hidden?: boolean; description?: string; query?: string; web_search_state?: string };
/** nothing was looked up: whether to is still being thought over, it was left out, or it is the model's own affair */
const NO_SEARCH = ['deciding', 'skipped', 'native_pending'];
const DETAILS = /<details\b([^>]*)>([\s\S]*?)(?:<\/details>|$)/g;
const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function replyFacts(content: string, statuses: readonly Status[] = []): ReplyFacts {
	const text = content ?? '';
	const calls = extractToolCallTokens(text).map(({ attributes: a }) => a);
	const open = calls.find((call) => call.done === 'false');
	let thought = 0;
	let thinking = false;
	const body = text
		.replace(DETAILS, (whole: string, attributes: string, inside: string) => {
			if (attributes.includes('"reasoning"')) {
				thought += inside.replace(/<summary>[\s\S]*?<\/summary>/, '').trim().length;
				thinking = attributes.includes('done="false"') || !whole.endsWith('</details>');
			}
			return '';
		})
		.trim().length;
	// a status is put behind the ones before it, which stay as they were: the last one is how it stands
	const web = statuses.filter((s) => s?.action === 'web_search' && !s.hidden);
	const searched = web.filter((s) => !NO_SEARCH.includes(s.web_search_state ?? ''));
	const searching = web.length > 0 && searched.at(-1) === web.at(-1) && web.at(-1)?.done === false;
	const label = (call: Record<string, string>) => {
		const what = getToolCallPreview(call.arguments, 40);
		return `${getToolLabel(call.name)}${what && !/^[[{]/.test(what) ? `「${what}」` : ''}`;
	};
	return {
		tools: calls
			.filter((call) => call.done !== 'false')
			.map((call) => ({
				tag: short(label(call), 16),
				kind: toolKind(call.name ?? ''),
				failed: getToolCallOutcome(call.result).status === 'error'
			})),
		searches: searched.filter((s) => s.done === true).length,
		thought,
		body,
		doing: open
			? `在用${label(open)}`
			: searching
				? '在网上找资料'
				: thinking
					? `在想，已经想了 ${thought} 字`
					: body
						? `在写，已经写了 ${body} 字`
						: thought
							? '想好了，准备开口'
							: '在读你的问题'
	};
}

export const EMPTY_FACTS: ReplyFacts = { tools: [], searches: 0, thought: 0, body: 0, doing: '' };
const units = (f: ReplyFacts) => ({ thought: Math.floor(f.thought / THOUGHT_CHARS), body: Math.floor(f.body / BODY_CHARS) });

/** What is new between two looks. A text that got shorter (rewritten, folded up) is no news. */
export function replyHits(before: ReplyFacts, after: ReplyFacts): Hit[] {
	const [was, is] = [units(before), units(after)];
	const searches = Math.max(0, after.searches - before.searches);
	return [
		...Array.from({ length: searches }, () => ({ tag: '上网查', kind: 'web' as const })),
		...Array.from({ length: Math.max(0, is.thought - was.thought) }, (_, i) => ({ tag: `想了 ${(was.thought + i + 1) * THOUGHT_CHARS} 字`, kind: 'scout' as const })),
		...after.tools.slice(before.tools.length),
		...Array.from({ length: Math.max(0, is.body - was.body) }, (_, i) => ({ tag: (was.body + i + 1) % 5 ? '' : `写了 ${(was.body + i + 1) * BODY_CHARS} 字`, kind: 'forge' as const }))
	];
}
/** The latest few of them one by one; the rest have landed already. */
export const told = (hits: readonly Hit[]): [landed: Hit[], shown: Hit[]] => [hits.slice(0, -AT_ONCE), hits.slice(-AT_ONCE)];

/** More than one look's worth: the larger of each, so that nothing is counted twice. */
export const furthest = (a: ReplyFacts, b: ReplyFacts): ReplyFacts => ({
	tools: b.tools.length >= a.tools.length ? b.tools : a.tools,
	searches: Math.max(a.searches, b.searches),
	thought: Math.max(a.thought, b.thought),
	body: Math.max(a.body, b.body),
	doing: b.doing
});
export const replyTally = (f: ReplyFacts) =>
	[f.tools.length ? `${f.tools.length} 个工具` : '', f.thought ? `想 ${f.thought} 字` : '', f.body ? `写 ${f.body} 字` : ''].filter(Boolean).join(' · ');
