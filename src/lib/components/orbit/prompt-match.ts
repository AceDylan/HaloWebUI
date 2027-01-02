/**
 * 图词连连看 (Prompt Match): short-round gallery game playable while waiting for new images in
 * the darkroom or anytime inside 图库寻宝 (Treasure.svelte). Uses only existing local gallery
 * items and thumbnails — zero extra model calls.
 *
 * Includes a template-aware clue extractor so long boilerplate prompts (e.g. hand-drawn
 * infographic or poster templates that share identical prefixes) still produce concise, distinct,
 * human-readable clues.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import type { GalleryImage } from '$lib/utils/image-studio-storage';
import { marked, PMATCH_COINS, takePerk } from './perk';
import { hash, seeded, shuffle } from './rand';
import { add, addToday, earn, num, today } from './save';

export type MatchMode = 'pair' | 'cloze' | 'crop';

export interface ClueCard {
	id: string;
	image: GalleryImage;
	clue: string;
	/** Highlighted core token for cloze mode */
	keyword: string;
	/** Cloze sentence with keyword blanked out */
	maskedClue: string;
	/** Crop focal point (percent) for crop mode */
	cropPos: { x: number; y: number };
}

export interface MatchRound {
	id: string;
	mode: MatchMode;
	cards: ClueCard[];
	/** Shuffled clue indices for pair mode */
	clueOrder: number[];
	/** Target card index (0..cards.length-1) for cloze & crop modes */
	targetIdx: number;
	/** Three candidate keyword choices for cloze mode */
	clozeOptions: string[];
}

const BOILERPLATE_PREFIXES: RegExp[] = [
	/^Create a new image from scratch\.?\s*/i,
	/^\[System\s*\/\s*Prompt\][\s\S]{0,600}?(?=\n\n(?:内容|主题|Subject|Topic|Prompt|Scene)[:：]?\s*)/i,
	/^请把下面的内容画成一张[\s\S]*?(?=\n\n?(?:内容|主题|标题)[:：]\s*)/,
	/^请把附上的照片重新排版成一张[^。\n]{0,40}。?\s*/,
	/^请基于我上传的摄影作品[，,]?制作一张[^。\n]{0,40}。?\s*/,
	/^请把上传的照片创作成一张[^。\n]{0,40}。?\s*/,
	/^请根据以?下?面的?描述画一张?[^。\n]{0,30}。?\s*/,
	/^请根据以下要求[，,]?创作一幅[^。\n]{0,40}。?\s*/,
	/^请把下面这句话做成一张[^。\n]{0,30}。?\s*/
];

const ANCHOR_PATTERNS: RegExp[] = [
	/(?:^|\n)\s*(?:内容|主题|画面主题|标题|副标题|核心内容|Topic|Subject|Scene)\s*[:：]?\s*\n?([^\n]{4,140}(?:\n[^\n]{2,100})?)/i,
	/「([^」]{2,24})」/
];

const cleanText = (s: string) =>
	s
		.replace(/```[\s\S]*?```/g, ' ')
		.replace(/^#+\s*/gm, '')
		.replace(/^[-*•]\s*/gm, '')
		.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
		.replace(/\s+/g, ' ')
		.trim();

/**
 * Extract a concise, human-readable clue (8..56 chars) from a gallery item, stripping long
 * reusable prompt templates so infographic/poster entries stay distinguishable.
 */
export function extractPromptClue(image: Pick<GalleryImage, 'prompt' | 'title'>): string {
	const title = cleanText(String(image.title ?? ''));
	const rawPrompt = String(image.prompt ?? '').replace(/\r\n/g, '\n').trim();

	// 1. If a clean, distinct user title exists and isn't a bare timestamp/id, prefer it with a snippet.
	const usableTitle =
		title.length >= 2 && title.length <= 36 && !/^(img|image|photo|pic|20\d{2}[-_/])/i.test(title)
			? title
			: '';

	if (!rawPrompt) return usableTitle;

	// 2. Look for explicit topic/content anchors (e.g., infographic template's `内容：\n# ...`).
	let extracted = '';
	const contentIdx = rawPrompt.search(/(?:^|\n)\s*(?:内容|主题|画面主题|核心内容|Subject|Topic)\s*[:：]?\s*\n?/i);
	if (contentIdx >= 0) {
		const tail = rawPrompt
			.slice(contentIdx)
			.replace(/^\s*(?:内容|主题|画面主题|核心内容|Subject|Topic)\s*[:：]?\s*/i, '')
			.trim();
		const lines = tail
			.split('\n')
			.map((l) => cleanText(l))
			.filter((l) => l.length >= 2 && !/^(画幅|风格|禁止|版式|结构|要求|整体)/.test(l));
		if (lines.length) {
			extracted = lines.slice(0, 2).join(' · ');
		}
	}

	// 3. Otherwise strip known boilerplate intros and pick the most descriptive sentence.
	if (!extracted) {
		let stripped = rawPrompt;
		for (const re of BOILERPLATE_PREFIXES) {
			stripped = stripped.replace(re, '').trim();
		}
		// If still very long (>180 chars), look for quoted style/title + trailing concrete lines.
		if (stripped.length > 180) {
			const quoted = ANCHOR_PATTERNS[1].exec(rawPrompt)?.[1];
			const tailLines = stripped
				.split('\n')
				.map((l) => cleanText(l))
				.filter((l) => l.length >= 4 && !/^(Follow all rules|You are an|画幅|构图|禁止|画布|上半部分|下半部分)/i.test(l));
			const picked = tailLines.find((l) => l.length <= 80) ?? tailLines[tailLines.length - 1] ?? stripped.slice(0, 60);
			extracted = quoted && !picked.includes(quoted) ? `「${quoted}」${picked}` : picked;
		} else {
			extracted = cleanText(stripped);
		}
	}

	const combined = usableTitle && !extracted.includes(usableTitle) ? `${usableTitle} · ${extracted}` : extracted || usableTitle;
	return combined.length > 54 ? `${combined.slice(0, 52)}…` : combined;
}

/** Pick one meaningful keyword inside a clue for cloze mode. */
export function pickKeyword(clue: string, rand: () => number): string {
	const zhChunks = [...clue.matchAll(/[\u4e00-\u9fff]{2,6}/g)]
		.map((m) => m[0])
		.filter((w) => !/^(一张|风格|画面|内容|设计|生成|图片|照片|作品|海报|手绘)$/.test(w));
	const enChunks = [...clue.matchAll(/[A-Za-z][A-Za-z0-9-]{3,14}/g)]
		.map((m) => m[0])
		.filter((w) => !/^(with|from|that|this|style|image|photo|high|clean)$/i.test(w));
	const pool = [...zhChunks, ...enChunks];
	if (!pool.length) return clue.slice(0, Math.min(4, clue.length));
	return pool[Math.floor(rand() * pool.length)];
}

/** Strip shared long prefix across a dealt triplet so all 3 clues stay visually distinct. */
function trimSharedPrefix(clues: string[]): string[] {
	if (clues.length < 2) return clues;
	let prefixLen = 0;
	const minLen = Math.min(...clues.map((c) => c.length));
	while (prefixLen < minLen && clues.every((c) => c[prefixLen] === clues[0][prefixLen])) {
		prefixLen++;
	}
	if (prefixLen >= 8 && minLen - prefixLen >= 6) {
		return clues.map((c) => `…${c.slice(prefixLen).replace(/^[\s，,。：:·-]+/, '')}`);
	}
	return clues;
}

/** Check how many distinct usable cards exist in the gallery. */
export function usableMatchImages(images: readonly GalleryImage[]): Array<{ image: GalleryImage; clue: string }> {
	const out: Array<{ image: GalleryImage; clue: string }> = [];
	const seenClue = new Set<string>();
	for (const img of images) {
		if (!img?.url) continue;
		const clue = extractPromptClue(img);
		if (clue.length < 2) continue;
		const key = clue.toLowerCase();
		if (seenClue.has(key)) continue;
		seenClue.add(key);
		out.push({ image: img, clue });
	}
	return out;
}

/** Deal a 3-card round for 图词连连看 (`pair`, `cloze`, or `crop`). Returns null if < 3 distinct images. */
export function dealMatchRound(
	images: readonly GalleryImage[],
	mode: MatchMode = 'pair',
	seed = Date.now()
): MatchRound | null {
	const pool = usableMatchImages(images);
	if (pool.length < 3) return null;

	const rand = seeded(hash(`pmatch.${seed}.${mode}`));
	const shuffled = shuffle(pool, rand);
	// Prefer 3 items from different albums when possible for stronger visual contrast.
	const picked: Array<{ image: GalleryImage; clue: string }> = [];
	const seenAlbums = new Set<string>();
	for (const entry of shuffled) {
		const album = String((entry.image as GalleryImage & { album?: string }).album ?? '');
		if (album && !seenAlbums.has(album)) {
			seenAlbums.add(album);
			picked.push(entry);
			if (picked.length === 3) break;
		}
	}
	for (const entry of shuffled) {
		if (picked.length === 3) break;
		if (!picked.includes(entry)) picked.push(entry);
	}

	const trimmedClues = trimSharedPrefix(picked.map((p) => p.clue));
	const cards: ClueCard[] = picked.map((entry, idx) => {
		const clue = trimmedClues[idx];
		const keyword = pickKeyword(clue, rand);
		const maskedClue = keyword && clue.includes(keyword) ? clue.replace(keyword, '【 ？ 】') : clue;
		return {
			id: entry.image.id || `img-${idx}`,
			image: entry.image,
			clue,
			keyword,
			maskedClue,
			cropPos: {
				x: 24 + Math.floor(rand() * 52),
				y: 24 + Math.floor(rand() * 52)
			}
		};
	});

	let clueOrder = shuffle([0, 1, 2], rand);
	// Avoid trivial identity order when possible
	if (clueOrder[0] === 0 && clueOrder[1] === 1 && clueOrder[2] === 2) {
		clueOrder = [1, 2, 0];
	}
	const targetIdx = Math.floor(rand() * 3);

	// Cloze options: target keyword + 2 distinct distractors from other cards / pool
	const distractors: string[] = [];
	for (const other of [...cards.filter((_, i) => i !== targetIdx).map((c) => c.keyword), ...shuffled.slice(3, 12).map((p) => pickKeyword(p.clue, rand))]) {
		if (other && other !== cards[targetIdx].keyword && !distractors.includes(other)) {
			distractors.push(other);
			if (distractors.length === 2) break;
		}
	}
	while (distractors.length < 2) {
		distractors.push(distractors.length === 0 ? '极简构图' : '赛博霓虹');
	}
	const clozeOptions = shuffle([cards[targetIdx].keyword, ...distractors], rand);

	return {
		id: `pm-${seed}-${mode}`,
		mode,
		cards,
		clueOrder,
		targetIdx,
		clozeOptions
	};
}

/** Claim round reward inside `change((s) => ...)`. */
export function claimPromptMatchReward(s: OrbitSave, roundId: string, won: boolean): number {
	if (!roundId) return 0;
	const already = marked(s, 'pmatch', roundId);
	if (!already) {
		add(s, 'pmatch.rounds');
		if (won) add(s, 'pmatch.wins');
	}
	return won ? takePerk(s, 'pmatch', roundId, PMATCH_COINS) : 0;
}

export const PMATCH_STREAK_TARGET = 3;
export const PMATCH_STREAK_KEY = 'pm.streak3';
export const PMATCH_STREAK_COINS = 60;
export const PMATCH_STREAK_SHARDS = 2;

export const bestStreakOf = (s: OrbitSave): number => num(s, 'pm.best');
export const streakChallengeDone = (s: OrbitSave): boolean => today(s, PMATCH_STREAK_KEY) > 0;

/**
 * To be called inside `change`. Persists high-water mark of clean win streaks
 * and pays a daily once 3-streak challenge reward (+60 coins, +2 shards).
 */
export function recordMatchStreak(
	s: OrbitSave,
	streak: number
): { newBest: boolean; bonusCoins: number; bonusShards: number } {
	const curBest = bestStreakOf(s);
	const newBest = streak > curBest;
	if (newBest) add(s, 'pm.best', streak - curBest);

	if (streak >= PMATCH_STREAK_TARGET && !streakChallengeDone(s)) {
		addToday(s, PMATCH_STREAK_KEY);
		earn(s, PMATCH_STREAK_COINS);
		add(s, 'shard.in', PMATCH_STREAK_SHARDS);
		return { newBest, bonusCoins: PMATCH_STREAK_COINS, bonusShards: PMATCH_STREAK_SHARDS };
	}
	return { newBest, bonusCoins: 0, bonusShards: 0 };
}
