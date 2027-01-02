/** Builds real-time probe beacons for web search (ThinkingIndicator) and AnswerDesk research
 * (DeepPanel / AnswerRun). Strictly driven by real queries, fetched URLs, and deep questions —
 * never fabricates sources or fake progress percentages. */
import { hash } from './rand';

export type BeaconState = 'searching' | 'lit' | 'dim' | 'error';

export interface BeaconNode {
	id: string;
	kind: 'query' | 'source' | 'question';
	label: string;
	domain: string;
	url: string;
	planetIdx: number;
	state: BeaconState;
	detail: string;
}

export interface StatusEntryLike {
	done?: boolean;
	action?: string;
	description?: string;
	hidden?: boolean;
	error?: boolean;
	warning?: boolean;
	urls?: string[];
	query?: string;
	count?: number;
	web_search_state?: string;
	query_details?: {
		query: string;
		providers?: string[];
		elapsed_ms?: number | null;
		count?: number;
		error?: string;
	}[];
}

export interface AnswerRunBeaconSource {
	status?: string;
	research?: {
		status?: string;
		queries?: string[];
		sources?: { n?: number; title?: string; url?: string; snippet?: string }[];
		candidates?: { title?: string; url?: string; snippet?: string }[];
	} | null;
	deep?: {
		researched?: boolean;
		questions?: {
			id: string;
			title?: string;
			text?: string;
			status?: string;
			sources?: number[];
			missing?: string[];
		}[];
		rounds?: {
			status?: string;
			queries?: { q?: string; text?: string; status?: string }[];
		}[];
	} | null;
}

const MAX_BEACONS = 12;

export function hostOfUrl(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./i, '');
	} catch {
		return '';
	}
}

const trimLabel = (text: string, max = 20) => {
	const clean = text.replace(/\s+/g, ' ').trim();
	return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

const SEARCH_ACTIONS = new Set(['web_search', 'queries_generated', 'sources_retrieved']);

/** Extract real probe beacons from a chat message's statusHistory while searching/loading. */
export function beaconsFromStatusHistory(statuses: readonly StatusEntryLike[] | null | undefined): BeaconNode[] {
	const list = (statuses ?? []).filter((s) => s && !s.hidden && SEARCH_ACTIONS.has(String(s.action ?? '')));
	if (!list.length) return [];

	// If the latest web_search explicitly decided search was unnecessary, do not show a radar.
	const lastWeb = [...list].reverse().find((s) => s.action === 'web_search');
	if (
		lastWeb &&
		(lastWeb.web_search_state === 'skipped' ||
			String(lastWeb.description ?? '').includes('无需联网'))
	) {
		return [];
	}

	const out: BeaconNode[] = [];
	const seen = new Set<string>();

	const push = (node: BeaconNode) => {
		if (seen.has(node.id) || out.length >= MAX_BEACONS) return;
		seen.add(node.id);
		out.push(node);
	};

	for (const s of list) {
		// 1. Concrete retrieved URLs become lit source beacons.
		for (const rawUrl of s.urls ?? []) {
			const url = String(rawUrl ?? '').trim();
			if (!url) continue;
			const domain = hostOfUrl(url) || trimLabel(url, 18);
			push({
				id: `url:${url}`,
				kind: 'source',
				label: domain,
				domain,
				url,
				planetIdx: hash(url) % 12,
				state: 'lit',
				detail: url
			});
		}

		// 2. Per-query details (count / error / in-flight).
		for (const qd of s.query_details ?? []) {
			const q = String(qd?.query ?? '').trim();
			if (!q) continue;
			const state: BeaconState = qd.error
				? 'error'
				: (qd.count ?? 0) > 0
					? 'lit'
					: s.done === false
						? 'searching'
						: 'dim';
			push({
				id: `q:${q.toLowerCase()}`,
				kind: 'query',
				label: trimLabel(q, 16),
				domain: qd.providers?.join(' · ') ?? '',
				url: '',
				planetIdx: hash(q) % 12,
				state,
				detail: qd.error
					? `搜索词「${q}」未命中（${qd.error}）`
					: (qd.count ?? 0) > 0
						? `搜索词「${q}」找到 ${qd.count} 条线索`
						: `正在检索「${q}」`
			});
		}

		// 3. Single query string on status.
		const singleQuery = String(s.query ?? '').trim();
		if (singleQuery) {
			const state: BeaconState = s.error
				? 'error'
				: s.done === false
					? 'searching'
					: (s.count ?? 0) > 0
						? 'lit'
						: 'dim';
			push({
				id: `q:${singleQuery.toLowerCase()}`,
				kind: 'query',
				label: trimLabel(singleQuery, 16),
				domain: '',
				url: '',
				planetIdx: hash(singleQuery) % 12,
				state,
				detail: `搜索词「${singleQuery}」`
			});
		}
	}

	// If web search is actively running before any query/url arrived, emit one scanning beacon.
	if (!out.length && lastWeb && lastWeb.done === false) {
		push({
			id: 'probe:init',
			kind: 'query',
			label: '扫描星域…',
			domain: '',
			url: '',
			planetIdx: 3,
			state: 'searching',
			detail: String(lastWeb.description || '正在生成检索词并探测外部网页')
		});
	}

	return out;
}

/** Extract real probe beacons from an AnswerDesk / DeepResearch run while it is searching. */
export function beaconsFromAnswerRun(
	run: AnswerRunBeaconSource | null | undefined,
	live: boolean
): BeaconNode[] {
	if (!run) return [];
	const out: BeaconNode[] = [];
	const seen = new Set<string>();
	const push = (node: BeaconNode) => {
		if (seen.has(node.id) || out.length >= MAX_BEACONS) return;
		seen.add(node.id);
		out.push(node);
	};

	const sources = run.research?.sources ?? [];
	const byN = new Map(sources.filter((s) => typeof s?.n === 'number').map((s) => [s.n as number, s]));

	// 1. Deep research questions first.
	if (run.deep?.questions?.length) {
		const activeQueries = (run.deep.rounds ?? [])
			.flatMap((r) => r.queries ?? [])
			.filter((q) => q.status === 'running' || q.status === 'waiting');
		for (const q of run.deep.questions) {
			const label = trimLabel(q.title || q.text || '子问题', 16);
			const firstSrc = (q.sources ?? []).map((n) => byN.get(n)).find((s) => s?.url);
			const busy = live && (q.status === 'searching' || q.status === 'reading');
			const state: BeaconState = busy
				? 'searching'
				: q.status === 'done'
					? 'lit'
					: q.status === 'thin'
						? 'dim'
						: 'dim';
			const qWords = activeQueries.filter((aq) => aq.q === q.id && aq.text).map((aq) => aq.text);
			const srcCount = q.sources?.length ?? 0;
			push({
				id: `dq:${q.id}`,
				kind: 'question',
				label,
				domain: firstSrc?.url ? hostOfUrl(firstSrc.url) : srcCount ? `${srcCount} 篇` : '',
				url: firstSrc?.url ?? '',
				planetIdx: hash(q.id) % 12,
				state,
				detail: qWords.length
					? `正在搜：${qWords.join(' · ')}`
					: firstSrc?.title
						? `${q.title || q.text} · 已读 ${srcCount} 篇（如：${firstSrc.title}）`
						: q.text || label
			});
		}
	}

	// 2. Retrieved web sources (or live search candidates before finalization) light up as clickable beacons.
	const liveSources = sources.length ? sources : (run.research?.candidates ?? []);
	for (const src of liveSources) {
		const url = String(src?.url ?? '').trim();
		if (!url) continue;
		const domain = hostOfUrl(url) || trimLabel(src.title || url, 16);
		push({
			id: `src:${url}`,
			kind: 'source',
			label: domain,
			domain,
			url,
			planetIdx: hash(url) % 12,
			state: 'lit',
			detail: src.title ? `${src.title}${src.snippet ? ` — ${trimLabel(src.snippet, 80)}` : ''}` : url
		});
	}

	// 3. Pending research queries when no sources arrived yet.
	for (const q of run.research?.queries ?? []) {
		const clean = String(q ?? '').trim();
		if (!clean) continue;
		push({
			id: `rq:${clean.toLowerCase()}`,
			kind: 'query',
			label: trimLabel(clean, 16),
			domain: '',
			url: '',
			planetIdx: hash(clean) % 12,
			state: live ? 'searching' : 'dim',
			detail: `检索词「${clean}」`
		});
	}

	if (!out.length && live && (run.status === 'researching' || run.research?.status === 'running')) {
		push({
			id: 'probe:answer',
			kind: 'query',
			label: '探测资料…',
			domain: '',
			url: '',
			planetIdx: 7,
			state: 'searching',
			detail: '正在拆解检索词并抓取参考网页'
		});
	}

	return out;
}

export type BeaconFilter = 'all' | 'lit' | 'tagged' | 'untagged';

export interface BeaconRadarStats {
	total: number;
	lit: number;
	searching: number;
	dim: number;
	error: number;
	sources: number;
	distinctDomains: number;
	domains: string[];
	tagged: number;
	untaggedSources: number;
}

/** Summarise beacon states, site diversity, and intel tagging progress without fabricating data. */
export function beaconRadarStats(
	beacons: readonly BeaconNode[],
	taggedUrls: ReadonlySet<string> = new Set()
): BeaconRadarStats {
	let lit = 0;
	let searching = 0;
	let dim = 0;
	let error = 0;
	let sources = 0;
	let tagged = 0;
	let untaggedSources = 0;
	const domainSet = new Set<string>();

	for (const b of beacons) {
		if (b.state === 'lit') lit++;
		else if (b.state === 'searching') searching++;
		else if (b.state === 'error') error++;
		else dim++;

		if (b.kind === 'source') {
			sources++;
			const d = (b.domain || (b.url ? hostOfUrl(b.url) : '')).trim().toLowerCase();
			if (d) domainSet.add(d);
		}
		if (b.url) {
			if (taggedUrls.has(b.url)) tagged++;
			else if (b.kind === 'source') untaggedSources++;
		}
	}

	const domains = [...domainSet];
	return {
		total: beacons.length,
		lit,
		searching,
		dim,
		error,
		sources,
		distinctDomains: domains.length,
		domains,
		tagged,
		untaggedSources
	};
}

/** Filter beacons cleanly for dense search/research sessions. */
export function filterBeacons(
	beacons: readonly BeaconNode[],
	filter: BeaconFilter,
	taggedUrls: ReadonlySet<string> = new Set()
): BeaconNode[] {
	if (filter === 'all') return [...beacons];
	if (filter === 'lit') return beacons.filter((b) => b.state === 'lit');
	if (filter === 'tagged') return beacons.filter((b) => Boolean(b.url && taggedUrls.has(b.url)));
	return beacons.filter((b) => Boolean(b.url && !taggedUrls.has(b.url)));
}

/** Pick the next untagged source beacon (cycling past `afterId` when provided) for 1-tap scanning. */
export function nextUntaggedBeacon(
	beacons: readonly BeaconNode[],
	taggedUrls: ReadonlySet<string>,
	afterId?: string | null
): BeaconNode | null {
	const candidates = beacons.filter((b) => b.kind === 'source' && Boolean(b.url) && !taggedUrls.has(b.url));
	if (!candidates.length) return null;
	if (!afterId) return candidates[0];
	const idx = candidates.findIndex((b) => b.id === afterId);
	if (idx === -1) return candidates[0];
	return candidates[(idx + 1) % candidates.length];
}
