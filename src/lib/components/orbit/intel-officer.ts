/**
 * 精答情报官 (Answer Intel Officer): lets the user tag up to 3 retrieved web sources during
 * search/answering (官方资料 / 重点研究 / 存疑), reveals citation matches and
 * multi-source corroboration once the answer finishes, lets the user draft a follow-up question
 * for suspect or uncited key sources, and builds a persistent "情报官档案" in orbit_state.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { INTEL_COINS, marked, recent, takePerk } from './perk';
import { add, num } from './save';

export type IntelTag = 'official' | 'focus' | 'suspect';

export interface IntelTagMeta {
	key: IntelTag;
	label: string;
}

export const INTEL_TAGS: IntelTagMeta[] = [
	{ key: 'official', label: '官方资料' },
	{ key: 'focus', label: '重点研究' },
	{ key: 'suspect', label: '可能有问题' }
];

export const MAX_INTEL_PICKS = 3;

export interface IntelSourceLike {
	n?: number;
	url?: string;
	title?: string;
}

export interface IntelPick {
	url: string;
	title: string;
	tag: IntelTag;
}

export interface IntelEvaluation {
	picks: Array<IntelPick & { cited: boolean; citationCount: number; sourceNumber: number | null }>;
	citedPickCount: number;
	missedImportant: Array<IntelPick & { sourceNumber: number | null }>;
	suspectPicks: Array<IntelPick & { cited: boolean; sourceNumber: number | null }>;
	/** Sentences/lines backed by >= 2 distinct cited sources */
	multiSourceClaims: number;
	totalCitedSources: number;
}

export interface IntelProfile {
	runs: number;
	picks: number;
	hits: number;
	hitRate: number;
	tags: Record<IntelTag, number>;
	favoriteTag: IntelTag | null;
}

const STORAGE_KEY = 'halo.orbit.intel.v1';

interface StoredPicks {
	picks: IntelPick[];
	updatedAt: number;
}

function readStore(): Record<string, StoredPicks> {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
			? (parsed as Record<string, StoredPicks>)
			: {};
	} catch {
		return {};
	}
}

function writeStore(map: Record<string, StoredPicks>) {
	try {
		const kept = Object.entries(map)
			.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0))
			.slice(0, 24);
		localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
	} catch {
		// Ignore private mode / quota errors.
	}
}

export function loadIntelPicks(runKey: string): IntelPick[] {
	return runKey ? [...(readStore()[runKey]?.picks ?? [])] : [];
}

/** Whether these were marked lately: the save forgets after two weeks that they were counted, and an
 * old answer opened again must not count once more. */
export const intelFresh = (runKey: string) => recent((readStore()[runKey]?.updatedAt ?? 0) / 1000);

export function saveIntelPicks(runKey: string, picks: IntelPick[]) {
	if (!runKey) return;
	const map = readStore();
	map[runKey] = { picks: picks.slice(0, MAX_INTEL_PICKS), updatedAt: Date.now() };
	writeStore(map);
}

/** Toggle/set one intel tag on a source URL (capped at MAX_INTEL_PICKS). */
export function toggleIntelPick(
	picks: readonly IntelPick[],
	source: { url: string; title?: string },
	tag: IntelTag
): IntelPick[] {
	const url = String(source.url ?? '').trim();
	if (!url) return [...picks];
	const existingIdx = picks.findIndex((p) => p.url === url);
	if (existingIdx >= 0) {
		if (picks[existingIdx].tag === tag) {
			return picks.filter((_, i) => i !== existingIdx);
		}
		return picks.map((p, i) => (i === existingIdx ? { ...p, tag } : p));
	}
	if (picks.length >= MAX_INTEL_PICKS) return [...picks];
	return [...picks, { url, title: (source.title || url).trim().slice(0, 80), tag }];
}

const CODE_FENCE_RE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const CITE_RE = /\[(\d{1,3}(?:\s*[,，、]\s*\d{1,3})*)\](?![(:\]])/g;

/** Extract citation counts per source number [n] and count sentences with >= 2 distinct sources. */
export function analyzeAnswerCitations(content: string): {
	counts: Map<number, number>;
	multiSourceClaims: number;
} {
	const prose = String(content ?? '').replace(CODE_FENCE_RE, ' ');
	const counts = new Map<number, number>();
	for (const match of prose.matchAll(CITE_RE)) {
		for (const numMatch of match[1].matchAll(/\d+/g)) {
			const n = Number(numMatch[0]);
			counts.set(n, (counts.get(n) ?? 0) + 1);
		}
	}

	let multiSourceClaims = 0;
	for (const clause of prose.split(/[。！？!?\n]+/)) {
		const citedHere = new Set<number>();
		for (const match of clause.matchAll(CITE_RE)) {
			for (const numMatch of match[1].matchAll(/\d+/g)) {
				citedHere.add(Number(numMatch[0]));
			}
		}
		if (citedHere.size >= 2) multiSourceClaims += 1;
	}

	return { counts, multiSourceClaims };
}

/** Compare user's tagged intel picks against the finished answer's real citations. */
export function evaluateIntel(
	picks: readonly IntelPick[],
	sources: readonly IntelSourceLike[],
	answerContent: string
): IntelEvaluation {
	const { counts, multiSourceClaims } = analyzeAnswerCitations(answerContent);
	const byUrl = new Map<string, IntelSourceLike>();
	for (const src of sources) {
		const u = String(src?.url ?? '').trim();
		if (u && !byUrl.has(u)) byUrl.set(u, src);
	}

	const evaluated = picks.map((p) => {
		const matchedSrc = byUrl.get(p.url);
		const n = typeof matchedSrc?.n === 'number' ? matchedSrc.n : null;
		const citationCount = n !== null ? (counts.get(n) ?? 0) : 0;
		return {
			...p,
			sourceNumber: n,
			citationCount,
			cited: citationCount > 0
		};
	});

	const citedPickCount = evaluated.filter((p) => p.cited).length;
	const missedImportant = evaluated.filter((p) => !p.cited && (p.tag === 'official' || p.tag === 'focus'));
	const suspectPicks = evaluated.filter((p) => p.tag === 'suspect');

	return {
		picks: evaluated,
		citedPickCount,
		missedImportant,
		suspectPicks,
		multiSourceClaims,
		totalCitedSources: counts.size
	};
}

/** Build a follow-up question from suspect or missed key sources (user confirms before sending). */
export function buildIntelFollowup(evalResult: IntelEvaluation): string {
	const lines: string[] = [];
	for (const s of evalResult.suspectPicks) {
		const ref = s.sourceNumber ? `[${s.sourceNumber}] ` : '';
		lines.push(`- 核实可能有问题的来源 ${ref}「${s.title}」（${s.url}），确认其中说法是否可靠或存在过时/冲突`);
	}
	for (const m of evalResult.missedImportant) {
		const ref = m.sourceNumber ? `[${m.sourceNumber}] ` : '';
		lines.push(`- 补充参考未在回答中引用的重点资料 ${ref}「${m.title}」（${m.url}），看它是否补充了关键细节`);
	}
	if (!lines.length) return '';
	return `针对这次查到的几份资料，请再帮我进一步核实和补充：\n${lines.join('\n')}`;
}

/** Record intel officer settlement inside `change((s) => ...)`. */
export function claimIntelReward(s: OrbitSave, runKey: string, evalResult: IntelEvaluation): number {
	if (!runKey || !evalResult.picks.length) return 0;
	const already = marked(s, 'intel', runKey);
	const paid = takePerk(s, 'intel', runKey, INTEL_COINS);
	if (!already) {
		add(s, 'intel.runs');
		add(s, 'intel.picks', evalResult.picks.length);
		if (evalResult.citedPickCount) add(s, 'intel.hits', evalResult.citedPickCount);
		for (const p of evalResult.picks) {
			add(s, `intel.tag.${p.tag}`);
		}
	}
	return paid;
}

/** Summarize the user's persistent 情报官档案 for 我的眼光 (Taste.svelte). */
export function intelProfileOf(s: OrbitSave): IntelProfile {
	const runs = num(s, 'intel.runs');
	const picks = num(s, 'intel.picks');
	const hits = num(s, 'intel.hits');
	const tags: Record<IntelTag, number> = {
		official: num(s, 'intel.tag.official'),
		focus: num(s, 'intel.tag.focus'),
		suspect: num(s, 'intel.tag.suspect')
	};
	const sorted = (Object.entries(tags) as Array<[IntelTag, number]>).sort((a, b) => b[1] - a[1]);
	return {
		runs,
		picks,
		hits,
		hitRate: picks > 0 ? Math.round((hits / picks) * 100) : 0,
		tags,
		favoriteTag: sorted[0]?.[1] > 0 ? sorted[0][0] : null
	};
}
