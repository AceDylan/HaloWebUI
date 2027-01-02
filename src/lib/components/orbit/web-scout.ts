/**
 * 联网信源雷达 (WebSearchScout — Batch 7):
 * Classifies regular chat web-search URLs into credibility tiers (official/docs, code/tech,
 * media/wiki, general web), says what they consist of, and lets the user mark trusted or
 * questionable links to ask back about them and claim daily coins.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, SOURCE_COINS, takePerk } from './perk';
import { add, num } from './save';

export type SourceTier = 'official' | 'code' | 'media' | 'web';
export type ScoutVerdict = 'trust' | 'doubt';

export interface ClassifiedSource {
	url: string;
	host: string;
	tier: SourceTier;
	tierLabel: string;
}

export interface SearchSourceAnalysis {
	items: ClassifiedSource[];
	uniqueHosts: number;
	counts: Record<SourceTier, number>;
	/** what kind of sites they are. Not how good: nobody read them. */
	note: string;
}

export const TIER_META: Record<SourceTier, { label: string; short: string }> = {
	official: { label: '官方 / 权威一手', short: '官方站' },
	code: { label: '代码 / 技术社区', short: '技术社区' },
	media: { label: '媒体 / 百科讨论', short: '媒体百科' },
	web: { label: '综合网页站点', short: '其它网站' }
};

const OFFICIAL_HOSTS = new Set([
	'developer.mozilla.org',
	'learn.microsoft.com',
	'docs.python.org',
	'docs.github.com',
	'docs.docker.com',
	'cloud.google.com',
	'ai.google.dev',
	'deepmind.google',
	'openai.com',
	'platform.openai.com',
	'anthropic.com',
	'docs.anthropic.com',
	'aws.amazon.com',
	'kubernetes.io',
	'svelte.dev',
	'typescriptlang.org',
	'nodejs.org',
	'rust-lang.org',
	'go.dev',
	'python.org',
	'fastapi.tiangolo.com',
	'postgresql.org',
	'sqlite.org',
	'w3.org',
	'rfc-editor.org',
	'arxiv.org',
	'nature.com',
	'science.org',
	'ietf.org',
	'docker.com',
	'nginx.org',
	'kernel.org',
	'apple.com',
	'developer.apple.com',
	'developer.android.com'
]);

const CODE_HOSTS = new Set([
	'github.com',
	'gitlab.com',
	'stackoverflow.com',
	'stackexchange.com',
	'npmjs.com',
	'pypi.org',
	'huggingface.co',
	'crates.io',
	'news.ycombinator.com',
	'lobste.rs',
	'v2ex.com',
	'juejin.cn',
	'segmentfault.com',
	'cnblogs.com',
	'csdn.net',
	'gitee.com',
	'dev.to'
]);

const MEDIA_HOSTS = new Set([
	'wikipedia.org',
	'zh.wikipedia.org',
	'en.wikipedia.org',
	'zhihu.com',
	'zhuanlan.zhihu.com',
	'reuters.com',
	'apnews.com',
	'bbc.com',
	'bloomberg.com',
	'nytimes.com',
	'theverge.com',
	'arstechnica.com',
	'techcrunch.com',
	'36kr.com',
	'ithome.com',
	'infoq.cn',
	'sspai.com',
	'mp.weixin.qq.com',
	'bilibili.com',
	'youtube.com',
	'x.com',
	'twitter.com',
	'reddit.com'
]);

function hostMatches(host: string, set: Set<string>): boolean {
	if (set.has(host)) return true;
	for (const candidate of set) {
		if (host.endsWith(`.${candidate}`)) return true;
	}
	return false;
}

export function classifySourceUrl(rawUrl: string): ClassifiedSource | null {
	if (typeof rawUrl !== 'string') return null;
	const trimmed = rawUrl.trim();
	if (!/^https?:\/\//i.test(trimmed)) return null;
	let host = '';
	try {
		host = new URL(trimmed).hostname.toLowerCase().replace(/^www\./, '');
	} catch {
		return null;
	}
	if (!host) return null;

	let tier: SourceTier = 'web';
	if (
		hostMatches(host, OFFICIAL_HOSTS) ||
		/\.(gov|edu|mil)(\.[a-z]{2})?$/i.test(host) ||
		/^docs\./i.test(host) ||
		/^developer\./i.test(host)
	) {
		tier = 'official';
	} else if (hostMatches(host, CODE_HOSTS)) {
		tier = 'code';
	} else if (hostMatches(host, MEDIA_HOSTS) || host.endsWith('.wikipedia.org')) {
		tier = 'media';
	}

	return {
		url: trimmed,
		host,
		tier,
		tierLabel: TIER_META[tier].label
	};
}

export function analyzeSearchSources(urls: readonly string[]): SearchSourceAnalysis {
	const seen = new Set<string>();
	const items: ClassifiedSource[] = [];
	const counts: Record<SourceTier, number> = { official: 0, code: 0, media: 0, web: 0 };

	for (const raw of urls ?? []) {
		const item = classifySourceUrl(raw);
		if (!item || seen.has(item.url)) continue;
		seen.add(item.url);
		items.push(item);
		counts[item.tier] += 1;
	}

	const uniqueHosts = new Set(items.map((i) => i.host)).size;
	const note = !items.length
		? ''
		: counts.official
			? `其中 ${counts.official} 条来自官方站`
			: uniqueHosts === 1
				? '都来自同一个网站，最好再找一处对照'
				: '没有官方站，关键的话最好再核实';
	return { items, uniqueHosts, counts, note };
}

export function sourceRunKey(query: string, urls: readonly string[]): string {
	const cleanUrls = [...new Set((urls ?? []).map((u) => String(u || '').trim()).filter(Boolean))].sort();
	return `${(query || '').trim().toLowerCase()}|${cleanUrls.slice(0, 8).join('|')}`;
}

export function buildSourceFollowup(
	query: string,
	items: readonly ClassifiedSource[],
	verdicts: Record<string, ScoutVerdict>
): string {
	const trusted = items.filter((i) => verdicts[i.url] === 'trust');
	const doubted = items.filter((i) => verdicts[i.url] === 'doubt');
	if (!trusted.length && !doubted.length) return '';

	const lines: string[] = [];
	lines.push(query ? `关于刚才「${query}」的联网检索，请按以下信源筛选重新梳理：` : '关于刚才的联网检索，请按以下信源筛选重新梳理：');
	if (trusted.length) {
		lines.push('【优先采信这些来源】');
		for (const item of trusted.slice(0, 5)) {
			lines.push(`- ${item.host} (${item.tierLabel}): ${item.url}`);
		}
	}
	if (doubted.length) {
		lines.push('【以下来源存疑，请单独核对或剔除】');
		for (const item of doubted.slice(0, 5)) {
			lines.push(`- ${item.host}: ${item.url}`);
		}
	}
	lines.push('请注明关键结论各自对应哪条可信来源，并指出原回答里与可信来源不一致的地方。');
	return lines.join('\n');
}

export const sourceScoutRewarded = (s: OrbitSave, runKey: string) => marked(s, 'source', runKey);

export function claimSourceScoutReward(
	s: OrbitSave,
	runKey: string,
	trustedCount: number,
	doubtedCount: number
): number {
	if (!runKey) return 0;
	const fresh = !marked(s, 'source', runKey);
	const paid = takePerk(s, 'source', runKey, SOURCE_COINS);
	if (fresh) {
		if (trustedCount > 0) add(s, 'source.trusted', trustedCount);
		if (doubtedCount > 0) add(s, 'source.doubted', doubtedCount);
	}
	return paid;
}

export function sourceStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.source'),
		trusted: num(s, 'source.trusted'),
		doubted: num(s, 'source.doubted')
	};
}

export type SourceFilter = 'all' | SourceTier;

export function filterSearchSources(
	items: readonly ClassifiedSource[],
	filter: SourceFilter
): ClassifiedSource[] {
	if (filter === 'all') return [...items];
	return items.filter((item) => item.tier === filter);
}

export interface SourceRank {
	runs: number;
	trusted: number;
	doubted: number;
	tier: number;
	title: string;
}

export function sourceRankOf(s: OrbitSave): SourceRank {
	const { runs, trusted, doubted } = sourceStatsOf(s);
	const tier = runs >= 8 ? 3 : runs >= 3 ? 2 : runs >= 1 ? 1 : 0;
	const titles = ['信源观测员', '情报核查员', '资深质检官', '首席真相雷达'];
	return { runs, trusted, doubted, tier, title: titles[tier] };
}
