/**
 * 灵感炼金：实时锅内共鸣预演、6 大炼金大师流派，以及 HaloWebUI 今日真活灵感火种。
 * 纯函数模块（无 DOM），不改动 `brew()` 原有结构，保证配方本和 `pictureOf()` 完全兼容。
 */
import type { TodayCounts } from '$lib/apis/hermes';
import { brew, brewable, cardOf, tags, type Brew, type Card, type Tag } from './alchemy-data';

export type AlchemySchoolId = 'guofeng' | 'cyber' | 'dream' | 'cozy' | 'retro' | 'frost';

export interface AlchemySchool {
	id: AlchemySchoolId;
	name: string;
	tags: Tag[];
	coins: number;
	dust: number;
	flavor: string;
	color: string;
}

export const ALCHEMY_SCHOOLS: readonly AlchemySchool[] = [
	{
		id: 'guofeng',
		name: '国风绘卷',
		tags: ['古风'],
		coins: 45,
		dust: 8,
		flavor: '留白气韵与宣纸肌理相得益彰，极具东方画意',
		color: '#ff9b73'
	},
	{
		id: 'cyber',
		name: '赛博夜行',
		tags: ['未来', '夜晚'],
		coins: 45,
		dust: 8,
		flavor: '冷暖霓虹层次锐利，空气中浮着细碎光晕与景深氛围',
		color: '#55bdff'
	},
	{
		id: 'dream',
		name: '幻梦星海',
		tags: ['梦幻', '水域'],
		coins: 45,
		dust: 8,
		flavor: '梦境般的通透光感与柔焦边沿，细节如童话插画般细腻',
		color: '#a46bff'
	},
	{
		id: 'cozy',
		name: '治愈绘本',
		tags: ['自然', '甜美'],
		coins: 45,
		dust: 8,
		flavor: '温暖柔和的自然光线，构图舒展治愈，质感细腻讨喜',
		color: '#46d39a'
	},
	{
		id: 'retro',
		name: '古典油彩',
		tags: ['复古'],
		coins: 45,
		dust: 8,
		flavor: '胶片与古典画布般的沉静色调，光影过渡克制高级',
		color: '#e5a95c'
	},
	{
		id: 'frost',
		name: '冰镜奇境',
		tags: ['寒冷', '冒险'],
		coins: 45,
		dust: 8,
		flavor: '凛冽清澈的冷调空气感，前景与远景层次拉开极具史诗张力',
		color: '#7ab8ff'
	}
];

export const SCHOOL_NEED = 3;

/** Determine the dominant master school when at least 3 cards in the brew share a signature tag. */
export function alchemySchoolOf(b: Brew): AlchemySchool | null {
	for (const shared of b.shared) {
		if (shared.n < SCHOOL_NEED) continue;
		const school = ALCHEMY_SCHOOLS.find((s) => s.tags.includes(shared.tag));
		if (school) return school;
	}
	return null;
}

const TAIL = '。主体清晰，构图完整，画面里没有文字和水印。';

/**
 * Append the master school's aesthetic flavor while preserving the exact core prefix so
 * `alchemy-data.ts` `pictureOf(b, pictures)` still recognizes artworks generated from it.
 */
export function enrichedPromptOf(b: Brew, school: AlchemySchool | null): string {
	if (!school) return b.prompt;
	if (b.prompt.endsWith(TAIL)) {
		return `${b.prompt.slice(0, -TAIL.length)}。${school.flavor}${TAIL}`;
	}
	return `${b.prompt} ${school.flavor}。`;
}

export interface PotPreview {
	count: number;
	ready: boolean;
	score: number;
	stars: number;
	shared: Array<{ tag: Tag; n: number }>;
	school: AlchemySchool | null;
	nearSchoolTag: Tag | null;
	nextStarGap: number;
}

const STAR_THRESHOLDS = [0, 32, 46, 62, 80];

export function previewPot(ids: readonly string[], sparkArmed = false): PotPreview {
	const list = ids.map(cardOf).filter((c): c is Card => Boolean(c));
	const shared = tags
		.map((tag) => ({ tag, n: list.filter((c) => c.tags.includes(tag)).length }))
		.filter((t) => t.n >= 2)
		.sort((a, b) => b.n - a.n);
	const ready = brewable([...ids]);
	if (!ready) {
		const nearSchoolTag = shared.find((t) => t.n === SCHOOL_NEED - 1)?.tag ?? null;
		return {
			count: list.length,
			ready: false,
			score: 0,
			stars: 0,
			shared,
			school: null,
			nearSchoolTag,
			nextStarGap: 0
		};
	}
	const b = brew([...ids]);
	const score = Math.min(100, b.score + (sparkArmed ? SPARK_SCORE_BONUS : 0));
	const stars = score >= 80 ? 5 : score >= 62 ? 4 : score >= 46 ? 3 : score >= 32 ? 2 : 1;
	const school = alchemySchoolOf(b);
	const nearSchoolTag = !school ? (shared.find((t) => t.n === SCHOOL_NEED - 1)?.tag ?? null) : null;
	const nextThreshold = STAR_THRESHOLDS[stars] ?? 0;
	const nextStarGap = stars < 5 && nextThreshold > score ? nextThreshold - score : 0;
	return {
		count: list.length,
		ready: true,
		score,
		stars,
		shared: b.shared,
		school,
		nearSchoolTag,
		nextStarGap
	};
}

// ---- HaloWebUI 今日真活灵感火种 ----
export const SPARK_SCORE_BONUS = 10;
export const SPARK_COINS = 50;
export const SPARK_DUST = 15;
export const SPARK_KEY = 'alc.spark';

export interface WorkSpark {
	available: boolean;
	used: boolean;
	source: string;
}

export function workSparkOf(
	todayCounts: Partial<TodayCounts> | null | undefined,
	usedToday: boolean
): WorkSpark {
	const t = todayCounts ?? {};
	const sources: string[] = [];
	if ((t.draw ?? 0) + (t.redraw ?? 0) > 0) sources.push('生图');
	if ((t.ask ?? 0) > 0) sources.push('精答');
	if ((t.discuss ?? 0) > 0) sources.push('讨论台');
	if ((t.task ?? 0) > 0) sources.push('后台任务');
	if ((t.paper ?? 0) + (t.old ?? 0) > 0) sources.push('读文档');
	return {
		available: sources.length > 0 && !usedToday,
		used: usedToday,
		source: sources.slice(0, 2).join(' + ')
	};
}
