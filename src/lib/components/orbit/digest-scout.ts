/**
 * 链接要点 · 情报拆包雷达与精选收获卡 (DigestScout):
 * Turns passive waiting in `/workspace/links` (`LinkDigest.svelte`) into a 4-stage live signal
 * decoder, and once the digest finishes, extracts 3-6 crisp takeaway cards so the user can stamp
 * the 1-3 points that actually matter and either copy them or hand them straight into chat for
 * targeted follow-up (never auto-sends).
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, SCOUT_COINS, takePerk } from './perk';
import { add, num } from './save';

export interface DigestJobLike {
	id: string;
	status: string;
	step?: string;
	title?: string;
	source?: string;
	url?: string;
	repo?: string | null;
	text?: string;
}

export interface DigestSourceKind {
	kind: 'repo' | 'video' | 'article' | 'text';
	label: string;
	icon: string;
}

export interface DigestPoint {
	id: string;
	text: string;
}

export const DIGEST_STAGES = [
	{ key: 'connect', label: '接入信源' },
	{ key: 'decode', label: '破译正文' },
	{ key: 'distill', label: '提炼骨架' },
	{ key: 'ready', label: '情报就绪' }
] as const;

export const MAX_SCOUT_PICKS = 3;

export function classifyDigestSource(job: DigestJobLike): DigestSourceKind {
	const src = `${job.source || ''} ${job.url || ''}`.toLowerCase();
	if (job.repo || /github\.com\//.test(src)) {
		return { kind: 'repo', label: 'GitHub 仓库情报', icon: 'icon-blueprint' };
	}
	if (/视频|youtube|youtu\.be|douyin|bilibili|\.mp4|\.mov|\.webm/.test(src)) {
		return { kind: 'video', label: '视频转写情报', icon: 'feat-film' };
	}
	if (job.url || /^https?:\/\//.test(src)) {
		return { kind: 'article', label: '网页文章情报', icon: 'icon-paper' };
	}
	return { kind: 'text', label: '长文拆包情报', icon: 'icon-book' };
}

export function digestStageIndex(step: string | undefined, status: string): number {
	if (status === 'done') return 3;
	const s = (step || '').toLowerCase();
	if (/总结|提炼|要点|生成|整理|归纳|write|summar/.test(s)) return 2;
	if (/转写|解析|抽取|读取正文|字幕|仓库|分析|parse|transcrib/.test(s)) return 1;
	return 0;
}

/** Extract 3-6 concise, distinct takeaway points from the digest markdown text. */
export function extractDigestPoints(markdown: string, maxPoints = 6): DigestPoint[] {
	const raw = (markdown || '').replace(/```[\s\S]*?```/g, '');
	const lines = raw.split('\n');
	const collected: string[] = [];
	const seen = new Set<string>();

	const cleanLine = (line: string) =>
		line
			.replace(/^\s*[-*+•]\s+/, '')
			.replace(/^\s*\d+[.)、]\s+/, '')
			.replace(/^#{1,6}\s+/, '')
			.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
			.replace(/\*\*|__|`/g, '')
			.replace(/\s+/g, ' ')
			.trim();

	// Pass 1: bullet or numbered items
	for (const line of lines) {
		if (!/^\s*(?:[-*+•]|\d+[.)、])\s+/.test(line)) continue;
		const text = cleanLine(line);
		if (text.length < 10) continue;
		const clipped = text.length > 92 ? `${text.slice(0, 91)}…` : text;
		const key = clipped.slice(0, 24);
		if (seen.has(key)) continue;
		seen.add(key);
		collected.push(clipped);
		if (collected.length >= maxPoints) break;
	}

	// Pass 2: fallback to substantive sentences when digest has no bullet list
	if (collected.length < 2) {
		const sentences = raw
			.split(/[\n。！？!?]+/)
			.map(cleanLine)
			.filter((s) => s.length >= 14);
		for (const s of sentences) {
			const clipped = s.length > 92 ? `${s.slice(0, 91)}…` : s;
			const key = clipped.slice(0, 24);
			if (seen.has(key)) continue;
			seen.add(key);
			collected.push(clipped);
			if (collected.length >= maxPoints) break;
		}
	}

	return collected.map((text, idx) => ({ id: `pt-${idx}`, text }));
}

export function buildScoutFollowup(
	heading: string,
	url: string | undefined,
	picked: DigestPoint[]
): string {
	if (!picked.length) return '';
	const title = heading.trim() || '这份资料';
	const lines = picked.map((p, i) => `${i + 1}. ${p.text}`);
	return `围绕「${title}」${url ? `（${url}）` : ''} 里我挑出的这 ${picked.length} 条关键情报，帮我展开分析可落地的细节或潜在坑点：\n${lines.join('\n')}`;
}

export function buildScoutCardCopy(
	heading: string,
	url: string | undefined,
	picked: DigestPoint[]
): string {
	if (!picked.length) return '';
	const lines = picked.map((p) => `- ${p.text}`);
	return [`【情报精选】${heading.trim() || '链接要点'}`, url ? `来源：${url}` : '', ...lines]
		.filter(Boolean)
		.join('\n');
}

export const scoutRewarded = (s: OrbitSave, jobId: string) => marked(s, 'scout', jobId);

/** Claim takeaway-picking perk once per finished digest (call inside `change`). */
export function claimScoutReward(s: OrbitSave, jobId: string, pickedCount: number): number {
	if (!jobId || pickedCount <= 0) return 0;
	const fresh = !marked(s, 'scout', jobId);
	const paid = takePerk(s, 'scout', jobId, SCOUT_COINS);
	if (fresh) {
		add(s, 'scout.picks', pickedCount);
	}
	return paid;
}

export function scoutStatsOf(s: OrbitSave) {
	return {
		runs: num(s, 'perk.scout'),
		picks: num(s, 'scout.picks')
	};
}
