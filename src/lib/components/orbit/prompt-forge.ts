/**
 * 暗房预热配方手牌 & 灵感盲盒 (PromptForge):
 * 1. While a chat-inline image (`ImageGenerationRun.svelte`) is rendering, detects which visual
 *    dimensions (光线 / 视角 / 质感 / 氛围) the current prompt hasn't specified yet and deals 3
 *    tappable modifier cards to assemble a ready-to-copy upgraded prompt for follow-up tweaks
 *    (never auto-regenerates or spends quota).
 * 2. Inside `InspirationLibrary.svelte`, deals a local 3-card blind box from already-loaded items
 *    (zero extra network requests) so picking inspiration feels like opening a surprise pack.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { FORGE_COINS, marked, takePerk } from './perk';
import { hash, seeded, shuffle } from './rand';
import { add, num } from './save';

export type ForgeDim = 'light' | 'angle' | 'style' | 'mood';

export interface ForgeCard {
	id: string;
	dim: ForgeDim;
	dimLabel: string;
	label: string;
	snippet: string;
}

export const FORGE_DECK: ForgeCard[] = [
	{ id: 'l-golden', dim: 'light', dimLabel: '光线', label: '黄金时刻逆光', snippet: '温暖的日落逆光与柔和轮廓光' },
	{ id: 'l-neon', dim: 'light', dimLabel: '光线', label: '赛博雨夜霓虹', snippet: '雨夜湿润地面反射冷暖霓虹光影' },
	{ id: 'l-studio', dim: 'light', dimLabel: '光线', label: '棚拍柔光质感', snippet: '干净柔和的影棚主光与细腻高光过渡' },
	{ id: 'a-wide', dim: 'angle', dimLabel: '构图', label: '电影宽幅远景', snippet: '电影级宽幅构图，富有纵深感的前景与背景层次' },
	{ id: 'a-macro', dim: 'angle', dimLabel: '构图', label: '浅景深特写', snippet: '主体居中微距特写，浅景深虚化背景' },
	{ id: 'a-iso', dim: 'angle', dimLabel: '构图', label: '等距微缩俯视', snippet: '精致的 45 度等距微缩模型俯视角' },
	{ id: 's-cel', dim: 'style', dimLabel: '画风', label: '日系赛璐璐', snippet: '清透赛璐璐动画上色，干净线条与糖果色点缀' },
	{ id: 's-film', dim: 'style', dimLabel: '画风', label: '35mm 胶片颗粒', snippet: '35mm 胶片摄影质感，自然胶片颗粒与柔和暗部' },
	{ id: 's-ink', dim: 'style', dimLabel: '画风', label: '新中式工笔', snippet: '细腻的新中式工笔水墨融合现代光影留白' },
	{ id: 'm-cozy', dim: 'mood', dimLabel: '氛围', label: '治愈暖调', snippet: '温暖治愈的空气感与轻柔漂浮光尘' },
	{ id: 'm-epic', dim: 'mood', dimLabel: '氛围', label: '宏大史诗感', snippet: '大气磅礴的云层尺度与戏剧化明暗反差' },
	{ id: 'm-clean', dim: 'mood', dimLabel: '氛围', label: '极简克制留白', snippet: '克制干净的色彩搭配与高级留白节奏' }
];

const DIM_DETECT: Record<ForgeDim, RegExp> = {
	light: /光|逆光|霓虹|黄昏|日落|影棚|月光|lighting|neon|sunset|golden hour|backlight/i,
	angle: /俯视|仰拍|特写|远景|微距|广角|构图|等距|close-up|wide shot|isometric|macro|angle/i,
	style: /水墨|胶片|赛璐璐|油画|像素|水彩|写实|3d|anime|film|oil painting|watercolor|cel/i,
	mood: /治愈|史诗|赛博|极简|梦幻|悬疑|温馨|安静|cozy|epic|minimal|dreamy|mood/i
};

/** Deal 3 complementary cards prioritizing dimensions missing from the current prompt. */
export function dealForgeCards(prompt: string, seedOffset = 0): ForgeCard[] {
	const text = (prompt || '').trim();
	const dims: ForgeDim[] = ['light', 'angle', 'style', 'mood'];
	const rng = seeded(hash(`${text}|${seedOffset}`) || 17);
	const chosen: ForgeCard[] = [];
	// what the prompt says nothing about comes first
	const shuffledDims = [
		...shuffle(dims.filter((dim) => !DIM_DETECT[dim].test(text)), rng),
		...shuffle(dims.filter((dim) => DIM_DETECT[dim].test(text)), rng)
	];
	for (const dim of shuffledDims) {
		if (chosen.length >= 3) break;
		const pool = FORGE_DECK.filter((c) => c.dim === dim);
		const picked = shuffle(pool, rng)[0];
		if (picked) chosen.push(picked);
	}
	return chosen;
}

export function buildUpgradedPrompt(basePrompt: string, cards: ForgeCard[]): string {
	const base = (basePrompt || '').trim().replace(/[，,。.\s]+$/, '');
	if (!cards.length) return base;
	const extras = cards.map((c) => c.snippet).join('，');
	return base ? `${base}，${extras}` : extras;
}

export function pickBlindBoxItems<T extends { id: string }>(
	items: T[],
	seed: number,
	count = 3
): T[] {
	if (items.length <= count) return [...items];
	return shuffle(items, seeded(seed || 1)).slice(0, count);
}

/**
 * Re-roll a blind box: a locked card of `held` keeps its very place, the other places get cards that
 * were not on the table, as long as there are enough of them.
 */
export function rerollBlindBoxItems<T extends { id: string }>(
	items: readonly T[],
	seed: number,
	lockedIds: ReadonlySet<string>,
	held: readonly T[] = [],
	count = 3
): T[] {
	const here = new Set(items.map((item) => item.id));
	const keeps = (item: T | undefined): item is T => !!item && lockedIds.has(item.id) && here.has(item.id);
	const shown = new Set(held.map((item) => item.id));
	const rest = items.filter((item) => !held.some((one) => one.id === item.id && keeps(one)));
	const unseen = rest.filter((item) => !shown.has(item.id));
	const need = count - held.slice(0, count).filter(keeps).length;
	const fresh = shuffle(unseen.length >= need ? unseen : rest, seeded(seed || 1));
	return Array.from({ length: count }, (_, i) => (keeps(held[i]) ? held[i] : fresh.shift())).filter((item): item is T => !!item);
}

export function blindBoxCategoriesOf<T extends { category?: string }>(
	items: readonly T[]
): Array<{ name: string; count: number }> {
	const counts = new Map<string, number>();
	for (const item of items) {
		const cat = (item.category ?? '').trim();
		if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
	}
	return [...counts.entries()]
		.map(([name, count]) => ({ name, count }))
		.filter((row) => row.count >= 3)
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export const forgeRewarded = (s: OrbitSave, key: string) => marked(s, 'forge', key);

/** Claim a prompt-forge / blind-box perk (call inside `change`). */
export function claimForgeReward(s: OrbitSave, key: string): number {
	if (!key) return 0;
	const fresh = !marked(s, 'forge', key);
	const paid = takePerk(s, 'forge', key, FORGE_COINS);
	if (fresh) {
		add(s, 'forge.mixes');
	}
	return paid;
}

export function forgeStatsOf(s: OrbitSave) {
	return {
		mixes: num(s, 'forge.mixes') || num(s, 'perk.forge')
	};
}
