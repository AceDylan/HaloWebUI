/** 灵感炼金 ↔ 图库作品联动: extract matching alchemy cards from a user's real gallery artwork so
 * they can remix it in the cauldron and take the refined prompt back to Image Studio, plus compute
 * a bounded daily resonance bonus from real gallery albums / drawings today. Pure (no DOM). */
import type { TodayCounts } from '$lib/apis/hermes';
import type { AlbumId } from '$lib/apis/image-studio';
import type { GalleryImage } from '$lib/utils/image-studio-storage';
import { ALBUM_LABELS } from './album-data';
import { brewable, cards, kinds, type Brew, type Card, type Kind, type Tag } from './alchemy-data';

export const ALBUM_TAGS: Record<AlbumId, Tag[]> = {
	sword: ['古风', '冒险'],
	pets: ['甜美', '自然'],
	people: ['复古', '梦幻'],
	land: ['自然', '水域', '寒冷'],
	mecha: ['未来', '夜晚', '冒险'],
	food: ['甜美', '复古'],
	art: ['梦幻', '夜晚'],
	info: ['复古', '未来']
};

/** Lightweight cue table mapping Chinese/English prompt vocabulary to specific alchemy cards. */
const CARD_CUES: Record<string, RegExp> = {
	'who-0': /狐|白狐|fox|仙子|国风少女/i,
	'who-1': /猫|橘猫|黑猫|武士|cat|kitten/i,
	'who-2': /宇航|太空|航天|astronaut|space/i,
	'who-3': /人鱼|海洋|mermaid|海边少女/i,
	'who-4': /蒸汽|齿轮|发明|steampunk|修表/i,
	'who-5': /龙|幼龙|dragon/i,
	'who-6': /女巫|魔法|斗篷|witch|wizard/i,
	'who-7': /机器|机甲|管家|robot|mecha|cyborg/i,
	'who-8': /冰雪|女王|雪|ice|snow queen|清冷/i,
	'who-9': /熊猫|厨师|美食|拉面|panda|chef/i,
	'who-10': /忍者|刺客|剑客|侠客|ninja|sword/i,
	'who-11': /花仙|花|精灵|fairy|flower/i,
	'place-0': /霓虹|赛博|雨夜|街道|城市|cyber|neon|city/i,
	'place-1': /浮空|云海|天空|岛|floating|cloud/i,
	'place-2': /图书|书架|藏经|书店|library|book/i,
	'place-3': /海底|珊瑚|水下|海洋|underwater|coral|ocean/i,
	'place-4': /竹林|神社|古寺|山门|bamboo|shrine|temple/i,
	'place-5': /沙漠|遗迹|废墟|荒原|desert|ruin/i,
	'place-6': /雪山|雪|冰|冬|snow|mountain|winter/i,
	'place-7': /空间站|星球|太空|宇宙|orbit|station|planet/i,
	'place-8': /花田|风车|草原|田野|meadow|field/i,
	'place-9': /糖果|甜点|蛋糕|城堡|candy|cake|dessert/i,
	'place-10': /游乐园|摩天轮|废弃|carnival|ferris/i,
	'place-11': /车站|铁道|地铁|渡口|海边|station|train/i,
	'style-0': /水墨|国风|墨|ink|wash|calligraphy/i,
	'style-1': /水彩|手绘|淡彩|watercolor/i,
	'style-2': /像素|pixel|8-?bit|16-?bit|街机/i,
	'style-3': /黏土|粘土|3d|立体|盲盒|clay|figurine/i,
	'style-4': /电影|胶片|剧照|摄影|cinematic|film|photo/i,
	'style-5': /油画|厚涂|古典|oil painting|impasto/i,
	'style-6': /剪纸|折纸|纸艺|paper ?cut|origami/i,
	'style-7': /漫画|动漫|卡通|二次元|anime|manga|comic/i,
	'style-8': /浮世绘|木版|ukiyo/i,
	'style-9': /彩窗|玻璃|教堂|stained glass/i,
	'style-10': /低多边形|几何|信息图|图表|low ?poly|infographic|vector/i,
	'style-11': /蜡笔|绘本|插画|儿童|crayon|storybook|illustration/i,
	'light-0': /霓虹|赛博|荧光|neon/i,
	'light-1': /落日|黄昏|日落|逆光|夕阳|sunset|golden hour/i,
	'light-2': /月光|月夜|月亮|moon/i,
	'light-3': /烛光|台灯|昏黄|暖光|candle|warm light/i,
	'light-4': /云隙|光柱|晨光|阳光|日出|sunbeam|morning/i,
	'light-5': /极光|aurora/i,
	'light-6': /萤火|微光|firefly/i,
	'light-7': /聚光|舞台|伦勃朗|spotlight/i,
	'light-8': /闪电|雷暴|风暴|lightning|storm/i,
	'light-9': /水下|波光|倒影|water|reflection/i,
	'light-10': /灯笼|灯火|lantern/i,
	'light-11': /星河|银河|星空|galaxy|starry/i,
	'color-0': /橙青|赛博|电影色调|teal|orange/i,
	'color-1': /粉|薄荷|马卡龙|清新|pastel|mint/i,
	'color-2': /黑金|暗黑|深色背景|gold|black/i,
	'color-3': /青花|蓝白|青衫|porcelain|blue and white/i,
	'color-4': /紫青|紫蓝|星云|purple|violet/i,
	'color-5': /红白|朱红|红衣|crimson|red/i,
	'color-6': /绿|森林|竹|草|green|forest/i,
	'color-7': /彩虹|彩色|多彩|rainbow|colorful/i,
	'color-8': /复古|怀旧|咖啡|焦糖|棕色|vintage|sepia/i,
	'color-9': /黑白|银灰|单色|极简|monochrome|silver|minimal/i,
	'color-10': /黄|柠檬|暖黄|明快|yellow|bright/i,
	'color-11': /深蓝|海蓝|夜空|deep blue|navy/i,
	'magic-0': /樱花|花瓣|落花|sakura|petal/i,
	'magic-1': /蝶|蝴蝶|butterfly/i,
	'magic-2': /泡泡|气泡|bubble/i,
	'magic-3': /雪花|飘雪|snow/i,
	'magic-4': /星尘|星光|光斑|尘埃|stardust|sparkle/i,
	'magic-5': /烟花|火星|焊花|firework|spark/i,
	'magic-6': /纸鹤|白鹤|飞鸟|crane|bird/i,
	'magic-7': /时钟|怀表|钟楼|clock|watch|time/i,
	'magic-8': /水月|水面|湖面|倒映|mirror|lake/i,
	'magic-9': /玻璃瓶|微缩|瓶|bottle|miniature/i,
	'magic-10': /鲸|鲸鱼|whale/i,
	'magic-11': /齿轮|机械|电路|芯片|gear|circuit/i
};

export interface ExtractedRecipe {
	pot: Partial<Record<Kind, string>>;
	ids: string[];
	matchedKinds: Kind[];
	albumName: string;
}

/**
 * Extract up to 4 matching owned alchemy cards from a real gallery artwork's prompt/title/album.
 * Guarantees at least 3 owned cards (including who or place) when the user owns enough cards so
 * the cauldron is immediately brewable and remixable.
 */
export function extractCardsFromArtwork(
	image: Pick<GalleryImage, 'prompt' | 'title' | 'album'>,
	ownedCards: readonly Card[]
): ExtractedRecipe {
	const text = `${image.title ?? ''} ${image.prompt ?? ''}`.trim();
	const albumId = image.album && image.album in ALBUM_LABELS ? (image.album as AlbumId) : null;
	const albumTags = albumId ? ALBUM_TAGS[albumId] : [];
	const pool = ownedCards.length ? ownedCards : cards;

	const scoreCard = (card: Card): number => {
		let score = 0;
		const cue = CARD_CUES[card.id];
		if (text && cue && cue.test(text)) score += 6;
		if (text && (text.includes(card.name) || text.includes(card.short))) score += 5;
		for (const tag of card.tags) {
			if (albumTags.includes(tag)) score += 2;
			if (text && text.includes(tag)) score += 2;
		}
		return score;
	};

	const bestByKind = kinds.map((k) => {
		const list = pool
			.filter((c) => c.kind === k.id)
			.map((card) => ({ card, score: scoreCard(card) }))
			.sort((a, b) => b.score - a.score || b.card.rare - a.card.rare);
		return { kind: k.id, top: list[0] ?? null };
	});

	const pot: Partial<Record<Kind, string>> = {};
	const matchedKinds: Kind[] = [];

	// First take strong matches (score >= 4), capped at 4 slots so the user still has room to remix.
	for (const row of [...bestByKind].sort((a, b) => (b.top?.score ?? -1) - (a.top?.score ?? -1))) {
		if (!row.top || row.top.score < 4) continue;
		if (Object.keys(pot).length >= 4) break;
		pot[row.kind] = row.top.card.id;
		matchedKinds.push(row.kind);
	}

	// Ensure at least one subject (who or place) for brewability.
	if (!pot.who && !pot.place) {
		const subject = [bestByKind.find((r) => r.kind === 'who'), bestByKind.find((r) => r.kind === 'place')]
			.filter((r): r is { kind: Kind; top: { card: Card; score: number } } => Boolean(r?.top))
			.sort((a, b) => b.top.score - a.top.score)[0];
		if (subject) pot[subject.kind] = subject.top.card.id;
	}

	// Fill up to 3 cards so the extracted cauldron can be brewed immediately if desired.
	for (const row of [...bestByKind].sort((a, b) => (b.top?.score ?? -1) - (a.top?.score ?? -1))) {
		if (Object.keys(pot).length >= 3) break;
		if (!row.top || pot[row.kind]) continue;
		pot[row.kind] = row.top.card.id;
	}

	const ids = kinds.map((k) => pot[k.id]).filter((id): id is string => Boolean(id));
	return {
		pot,
		ids: brewable(ids) ? ids : [],
		matchedKinds,
		albumName: albumId ? ALBUM_LABELS[albumId] : ''
	};
}

/** Extract matching owned alchemy cards directly from free-form text or a saved Workspace Prompt. */
export function extractCardsFromText(text: string, ownedCards: readonly Card[]): ExtractedRecipe {
	return extractCardsFromArtwork({ prompt: text, title: '', album: undefined }, ownedCards);
}

export interface GalleryResonance {
	albumId: AlbumId;
	albumName: string;
	tags: Tag[];
	count: number;
	drewToday: boolean;
	bonusCoins: number;
	bonusDust: number;
}

export const RESONANCE_COINS = 80;
export const RESONANCE_DUST = 12;

/**
 * Derive a daily gallery resonance theme from the user's real artworks and today's drawing count.
 * Returns null if the gallery has no categorized pictures yet.
 */
export function galleryResonanceOf(
	images: readonly GalleryImage[],
	todayCounts: TodayCounts | null | undefined = null
): GalleryResonance | null {
	const counts = new Map<AlbumId, number>();
	let latestAlbum: AlbumId | null = null;
	let latestAt = -1;
	for (const img of images) {
		if (!img.album || !(img.album in ALBUM_LABELS)) continue;
		const id = img.album as AlbumId;
		counts.set(id, (counts.get(id) ?? 0) + 1);
		if ((img.createdAt ?? 0) > latestAt) {
			latestAt = img.createdAt ?? 0;
			latestAlbum = id;
		}
	}
	if (!counts.size) return null;
	const drewToday = ((todayCounts?.draw ?? 0) + (todayCounts?.redraw ?? 0)) > 0;
	const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
	const picked = drewToday && latestAlbum ? latestAlbum : top[0];
	return {
		albumId: picked,
		albumName: ALBUM_LABELS[picked],
		tags: ALBUM_TAGS[picked],
		count: counts.get(picked) ?? 0,
		drewToday,
		bonusCoins: RESONANCE_COINS,
		bonusDust: RESONANCE_DUST
	};
}

/** Whether a brewed recipe matches the current gallery resonance (at least 2 cards share a resonant tag). */
export function hitsResonance(b: Brew, resonance: GalleryResonance | null): boolean {
	if (!resonance) return false;
	const matched = b.ids.filter((id) => {
		const card = cards.find((c) => c.id === id);
		return card?.tags.some((t) => resonance.tags.includes(t));
	}).length;
	return matched >= 2;
}
