/** 抽查出处: three sentences of an answer that cite a page, each put beside what that page says.
 * All by the program: no model is asked, and the same answer always gives the same three. */
import type { ResearchSource } from '$lib/apis/discussions';
import { hash } from '$lib/components/orbit/rand';

export const PICKS = 3;
export type Verdict = 'yes' | 'no' | 'unsure';
export type CheckItem = {
	text: string;
	/** the numbers it cites, in order */
	cites: number[];
	sources: ResearchSource[];
	/** cited numbers that no page has */
	missing: number[];
};

const CITE = /\[(\d{1,3}(?:\s*[,，、]\s*\d{1,3})*)\](?![(:\]])/g;
const citesIn = (text: string) => [...new Set([...text.matchAll(CITE)].flatMap((m) => m[1].split(/[,，、]/).map(Number)))];

/** Its words alone: no marks, no link targets. */
const plain = (text: string) =>
	text
		.replace(CITE, '')
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/(\*\*|__|~~|`)/g, '')
		.replace(/(^|[\s（(])[*_]([^*_]+)[*_]/g, '$1$2')
		.replace(/\s+/g, ' ')
		.replace(/\s+([。，；！？,.;!?])/g, '$1')
		.trim();

/** Every sentence of the prose that cites something: not headings, tables or code. */
export function citedSentences(markdown: string): { text: string; cites: number[] }[] {
	const out: { text: string; cites: number[] }[] = [];
	const seen = new Set<string>();
	const prose = markdown.replace(/(^|\n)(```|~~~)[\s\S]*?(\n\2[^\n]*|$)/g, '\n');
	for (const raw of prose.split('\n')) {
		const line = raw.trim();
		if (!line || /^#{1,6}\s/.test(line) || line.startsWith('|') || /^[-:| ]+$/.test(line) || /^\[\d+\]:/.test(line)) continue;
		const words = line.replace(/^>+\s*/, '').replace(/^([-*+]|\d+[.)、])\s+/, '');
		// a mark may stand before the full stop or after it: 「……37%[1]。」「……37%。[1]」
		for (const piece of words.match(/[^。！？!?]*?(?:[。！？!?]+|\.(?=\s|$|\[)|$)(?:["”』」）)]*)(?:\s*\[\d{1,3}(?:\s*[,，、]\s*\d{1,3})*\](?![(:\]]))*/g) ?? []) {
			const cites = citesIn(piece);
			const text = plain(piece);
			if (!cites.length || text.length < 8 || seen.has(text)) continue;
			seen.add(text);
			out.push({ text, cites });
		}
	}
	return out;
}

/** The three: with a figure, a date or an amount first, from different pages where there are enough. */
export function pickChecks(markdown: string, sources: ResearchSource[], key: string): CheckItem[] {
	const all = citedSentences(markdown);
	if (all.length < PICKS || !sources.length) return [];
	const byN = new Map(sources.map((s) => [s.n, s]));
	const rest = all.map((one, at) => ({ ...one, at, figures: figuresIn(one.text).length > 0, lot: hash(`${key}|${one.text}`) }));
	const used = new Set<number>();
	const picked: typeof rest = [];
	while (picked.length < PICKS) {
		const rank = (one: (typeof rest)[number]) => (one.figures ? 0 : 2) + (one.cites.every((n) => used.has(n)) ? 1 : 0);
		const next = rest.reduce((best, one) => (rank(one) - rank(best) || one.lot - best.lot) < 0 ? one : best);
		rest.splice(rest.indexOf(next), 1);
		next.cites.forEach((n) => used.add(n));
		picked.push(next);
	}
	return picked
		.sort((a, b) => a.at - b.at)
		.map(({ text, cites }) => ({
			text,
			cites,
			sources: cites.flatMap((n) => byN.get(n) ?? []),
			missing: cites.filter((n) => !byN.has(n))
		}));
}

// ---- the figures --------------------------------------------------------------------------------

const TIMES: Record<string, number> = {
	千: 1e3, 万: 1e4, 百万: 1e6, 千万: 1e7, 亿: 1e8, 万亿: 1e12,
	k: 1e3, thousand: 1e3, million: 1e6, mn: 1e6, billion: 1e9, bn: 1e9, trillion: 1e12, m: 1e6, b: 1e9
};
const FIGURE =
	/(?<![A-Za-z\d.\-–_/])(\d{1,3}(?:[,，]\d{3})+|\d+)(\.\d+)?(?!\d|\.\d)\s*(%|％|个百分点|percent(?![a-z])|万亿|千万|百万|亿|万|千(?![瓦克米伏赫卡])|trillion|billion|million|thousand|bn(?![a-z])|mn(?![a-z])|[kKmMbB](?![A-Za-z]))?/g;
const CHINESE = /[零〇一二两三四五六七八九十百千]+/g;
const DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function fromChinese(text: string): number {
	if (!/[十百千]/.test(text)) return Number([...text].map((c) => DIGIT[c]).join(''));
	let total = 0;
	let digit = 0;
	for (const c of text) {
		if (c in DIGIT) digit = DIGIT[c];
		else {
			total += (digit || 1) * { 十: 10, 百: 100, 千: 1000 }[c as '十' | '百' | '千'];
			digit = 0;
		}
	}
	return total + digit;
}

type Figure = { shown: string; value: number; /** half of its last written digit: how far it may be rounded */ give: number; percent: boolean };
const normal = (text: string) => text.normalize('NFKC');

/** The figures worth holding against a page. A lone small count (「3 个原因」) or a day of the month
 * is written too many ways to say anything about. */
export function figuresIn(text: string, all = false): Figure[] {
	const out: Figure[] = [];
	const words = normal(text);
	for (const m of words.matchAll(FIGURE)) {
		const unit = (m[3] ?? '').toLowerCase();
		const times = TIMES[unit] ?? 1;
		const base = Number(m[1].replace(/[,，]/g, '') + (m[2] ?? ''));
		const percent = unit === '%' || unit === '个百分点' || unit === 'percent';
		const after = words.slice((m.index ?? 0) + m[0].length).trimStart();
		const day = !unit && !m[2] && /^(月|日|号)/.test(after);
		if (!all && (day || (!unit && !m[2] && base < 10))) continue;
		// written out to the last unit it is exact; 「1.2 亿」 may stand for anything that rounds to it
		const give = m[2] ? (10 ** -(m[2].length - 1) / 2) * times : times > 1 ? times / 2 : 0;
		out.push({ shown: m[0].trim(), value: base * times, give, percent });
	}
	return out;
}

/** What the pages' excerpts do not have, as written in the sentence. Never more than a reason to look:
 * an excerpt is not the whole page. */
export function missingFigures(text: string, excerpts: string[]): string[] {
	const joined = normal(excerpts.join('\n'));
	const there = figuresIn(joined, true);
	for (const m of joined.matchAll(CHINESE)) {
		const value = fromChinese(m[0]);
		const times = TIMES[/^(万亿|百万|千万|亿|万)/.exec(joined.slice((m.index ?? 0) + m[0].length))?.[0] ?? ''] ?? 1;
		if (Number.isFinite(value)) there.push({ shown: m[0], value: value * times, give: 0, percent: false });
	}
	const near = (a: Figure, b: Figure) => Math.abs(a.value - b.value) <= Math.max(a.give, b.give) * 1.0001 + 1e-9;
	const found = (one: Figure) =>
		there.some((other) => near(one, other)) ||
		// 37% is 0.37 in a table, and 1.2 亿 may be a bare 1.2 in one headed 「单位：亿」
		(one.percent && there.some((other) => Math.abs(one.value / 100 - other.value) <= 1e-6)) ||
		there.some((other) => other.value === Number(one.shown.replace(/[^\d.]/g, '')) && !other.percent && one.give > 0);
	return [...new Set(figuresIn(text).filter((one) => !found(one)).map((one) => one.shown))];
}

export type FigureGap = CheckItem & { figures: string[] };
/** Every cited sentence with a figure in it, held against the excerpts of the pages it cites. A
 * sentence none of whose pages left an excerpt is not counted: nothing can be said about it.
 * `more`: fuller excerpts by source number. */
export function figureGaps(markdown: string, sources: ResearchSource[], more: Record<string, string> = {}): { held: number; gaps: FigureGap[] } {
	const byN = new Map(sources.map((s) => [s.n, s]));
	const gaps: FigureGap[] = [];
	let held = 0;
	for (const { text, cites } of citedSentences(markdown)) {
		if (!figuresIn(text).length) continue;
		const pages = cites.flatMap((n) => byN.get(n) ?? []);
		const excerpts = pages.map((page) => more[page.n] || page.excerpt || '').filter((one) => one.trim());
		if (!excerpts.length) continue;
		held++;
		// a year or a count often stands in the page's title alone
		const figures = missingFigures(text, [...excerpts, ...pages.map((page) => page.title)]);
		if (figures.length) gaps.push({ text, cites, sources: pages, missing: cites.filter((n) => !byN.has(n)), figures });
	}
	return { held, gaps };
}

// ---- what the two have in common ----------------------------------------------------------------

const DULL = new Set('的是 了的 和的 一个 我们 可以 以及 因为 所以 但是 如果 这个 那个 这些 进行 通过 对于 需要 没有 不是 就是 也是 其中 目前 同时 成为 以上 以下 the and for that with from this are was were has have not but its can will into than which'.split(' '));

/** An excerpt as one reads it: the page reader leaves Markdown marks and HTML tags in. A tag that is
 * none of HTML's own stays, it may be what the page writes about (`git show <id>`). */
export const plainExcerpt = (excerpt: string): string =>
	excerpt
		.replace(/<\/?(?:a|b|i|u|p|br|em|div|img|span|strong|small|sub|sup|ul|ol|li|h[1-6]|table|thead|tbody|tr|td|th)(?:\s+[a-z-]+=[^<>]*)?\s*\/?>/gi, '')
		.replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
		.replace(/(^|\s)#{1,6}\s+/g, '$1')
		// not the power in 2**10
		.replace(/(^|[^a-z\d])\*\*|\*\*(?![a-z\d])/gi, '$1');

/** The excerpt in pieces, the words it shares with the sentence marked. */
export function markShared(excerpt: string, sentence: string): { text: string; on: boolean }[] {
	const low = excerpt.toLowerCase();
	const on = new Uint8Array(excerpt.length);
	// lower case may be longer than what it came from (İ): nothing is marked then
	if (low.length === excerpt.length) {
		const words = new Set<string>();
		for (const m of sentence.toLowerCase().matchAll(/[a-z][a-z'-]{2,}|\d[\d,.]*\d%?|\d%?/g)) if (!DULL.has(m[0])) words.add(m[0]);
		for (const run of sentence.match(/[\u3400-\u9fff]{2,}/g) ?? []) {
			for (let i = 0; i < run.length - 1; ) {
				let end = i + 2;
				if (!low.includes(run.slice(i, end))) {
					i++;
					continue;
				}
				while (end < run.length && low.includes(run.slice(i, end + 1))) end++;
				const word = run.slice(i, end);
				if (word.length > 2 || !DULL.has(word)) words.add(word);
				i = Math.max(i + 1, end - (word.length > 2 ? 0 : 1));
			}
		}
		for (const word of words) {
			const whole = /^[a-z\d]/.test(word);
			for (let at = low.indexOf(word); at >= 0; at = low.indexOf(word, at + word.length)) {
				if (whole && (/[a-z\d]/.test(low[at - 1] ?? '') || /[a-z\d]/.test(low[at + word.length] ?? ''))) continue;
				on.fill(1, at, at + word.length);
			}
		}
	}
	const out: { text: string; on: boolean }[] = [];
	for (let i = 0; i < excerpt.length; ) {
		let end = i + 1;
		while (end < excerpt.length && on[end] === on[i]) end++;
		out.push({ text: excerpt.slice(i, end), on: on[i] === 1 });
		i = end;
	}
	return out;
}
/** The piece to scroll to: where the most is marked within a few lines. */
export function thickest(pieces: { text: string; on: boolean }[], within = 160): number {
	let best = -1;
	let most = 0;
	pieces.forEach((piece, i) => {
		if (!piece.on) return;
		let length = 0;
		let marked = 0;
		for (let j = i; j < pieces.length && length < within; length += pieces[j++].text.length) if (pieces[j].on) marked += pieces[j].text.length;
		if (marked > most) [most, best] = [marked, i];
	});
	return best;
}

// ---- what was said ------------------------------------------------------------------------------

/** What goes into the chat's composer for the sentences that did not hold. Nothing is sent. */
export function fixRequest(items: CheckItem[]): string {
	const lines = items.map(({ text, sources, missing }, i) => {
		const from = [...sources.map((s) => `[${s.n}] ${s.title || s.url}`), ...missing.map((n) => `[${n}]，这个编号没有对应的网页`)].join('；');
		return `${i + 1}. 「${text}」（出处 ${from}）`;
	});
	return `我抽查了你标的出处，这${items.length > 1 ? '几' : '一'}句和网页对不上，请重新核对，该改的改、该删的删，并说明依据：\n${lines.join('\n')}`;
}

/** …and for the ones whose figures no excerpt has. */
export function figureRequest(gaps: FigureGap[]): string {
	const lines = gaps.map(
		({ text, sources, figures }, i) => `${i + 1}. 「${text}」没找到的数字：${figures.join('、')}（出处 ${sources.map((s) => `[${s.n}] ${s.title || s.url}`).join('；')}）`
	);
	return `这${gaps.length > 1 ? '几' : '一'}句里的数字，在你标的网页摘录里没找到。请重新核对：是自己算出来的，写明怎么算；网页里有的，引出原句；找不到依据的，改掉或删掉。\n${lines.join('\n')}`;
}

const KEY = 'halo.answer.check.v1';
const readAll = (): Record<string, Verdict[]> => {
	try {
		const all = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
	} catch {
		return {};
	}
};
export const verdictsOf = (key: string): Verdict[] => (Array.isArray(readAll()[key]) ? readAll()[key].slice(0, PICKS) : []);
export function keepVerdicts(key: string, verdicts: Verdict[]) {
	try {
		const rest = Object.entries(readAll()).filter(([k]) => k !== key);
		localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...rest.slice(-39), [key, verdicts]])));
	} catch {
		/* storage is full or off: it counts for this visit */
	}
}
