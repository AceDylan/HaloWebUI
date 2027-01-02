/** 灵感炼金: cards of six kinds, and what comes of putting them together. All of it is local. */
import type { OrbitSave } from '$lib/apis/hermes';
import { dayKey, hash, pick, seeded, shuffle } from './rand';
import { docOf, num } from './save';

export type Kind = 'who' | 'place' | 'style' | 'light' | 'color' | 'magic';
export const kinds: Array<{ id: Kind; name: string; lead: string }> = [
	{ id: 'who', name: '人物', lead: '主角' },
	{ id: 'place', name: '场景', lead: '场景' },
	{ id: 'style', name: '画风', lead: '画风' },
	{ id: 'light', name: '光影', lead: '光影' },
	{ id: 'color', name: '色彩', lead: '配色' },
	{ id: 'magic', name: '特效', lead: '点缀' }
];
export type Tag = '古风' | '未来' | '梦幻' | '自然' | '夜晚' | '甜美' | '水域' | '冒险' | '寒冷' | '复古';
export const tags: Tag[] = ['古风', '未来', '梦幻', '自然', '夜晚', '甜美', '水域', '冒险', '寒冷', '复古'];
export interface Card {
	/** `who-3`; its picture is static/port/card-who-3.webp */
	id: string;
	kind: Kind;
	name: string;
	/** two or three characters, for the name of a recipe */
	short: string;
	/** what the picture model is told */
	text: string;
	tags: Tag[];
	/** 0 普通, 1 稀有, 2 传说 */
	rare: 0 | 1 | 2;
}
export const rareNames = ['普通', '稀有', '传说'];

type Row = [name: string, short: string, text: string, tags: Tag[], rare?: 1 | 2];
const rows: Record<Kind, Row[]> = {
	who: [
		['白狐少女', '白狐', '一位长着白色狐耳和蓬松狐尾的少女，神情灵动', ['古风', '梦幻'], 1],
		['武士猫', '猫武士', '一只穿着武士铠甲、腰佩小太刀的橘猫，威风又可爱', ['古风', '冒险']],
		['小宇航员', '宇航员', '一个穿白色宇航服、戴圆形透明头盔的小宇航员，眼睛里映着星光', ['未来', '冒险']],
		['人鱼公主', '人鱼', '一位鱼尾闪着珠光的人鱼公主，长发在水中散开', ['水域', '梦幻'], 1],
		['蒸汽朋克发明家', '发明家', '一位戴黄铜护目镜、背着齿轮机关包的发明家', ['复古', '未来']],
		['幼龙', '幼龙', '一条圆滚滚的幼龙，小翅膀半张着，鼻孔冒出一点火星', ['梦幻', '冒险'], 2],
		['大帽女巫', '女巫', '一位戴着宽檐尖帽、披着深色斗篷的年轻女巫', ['夜晚', '梦幻']],
		['机器人管家', '机器管家', '一位系着领结、端着银托盘的复古机器人管家', ['未来', '复古']],
		['冰雪女王', '雪女王', '一位戴冰晶王冠、身披雪白长裙的冰雪女王，气质清冷', ['寒冷', '梦幻'], 2],
		['熊猫厨师', '熊猫', '一只戴着厨师帽、端着热气腾腾蒸笼的熊猫厨师', ['甜美', '自然']],
		['忍者', '忍者', '一位蒙面忍者，围巾在风里扬起，身姿轻盈', ['夜晚', '冒险']],
		['花仙', '花仙', '一位背生花瓣翅膀的小花仙，裙摆像盛开的花朵', ['自然', '甜美'], 1]
	],
	place: [
		['雨夜霓虹街', '雨巷', '下着雨的霓虹街道，积水倒映着各色灯牌', ['夜晚', '未来'], 1],
		['浮空岛', '浮岛', '云海之上的浮空岛，瀑布从岛边落进云里', ['梦幻', '冒险'], 2],
		['古老图书馆', '书阁', '高得看不见顶的古老图书馆，木梯和书架层层叠叠', ['复古', '夜晚']],
		['海底珊瑚宫', '珊瑚宫', '海底的珊瑚宫殿，鱼群从拱门间游过', ['水域', '梦幻'], 1],
		['竹林神社', '竹社', '竹林深处的小神社，石阶上落着竹叶', ['古风', '自然']],
		['沙漠遗迹', '遗迹', '半埋在沙丘里的古代遗迹，巨大的石像只露出一半', ['冒险', '复古']],
		['雪山村', '雪村', '雪山脚下的小村庄，窗户透出暖黄灯光，屋顶积着厚雪', ['寒冷', '自然']],
		['空间站舷窗', '舷窗', '空间站的巨大舷窗前，窗外是一颗蓝色行星', ['未来', '冒险']],
		['花田风车', '花田', '开满鲜花的田野，远处立着一座白色风车', ['自然', '甜美']],
		['糖果城堡', '糖堡', '用糖果、饼干和奶油搭成的城堡', ['甜美', '梦幻']],
		['废弃游乐园', '乐园', '长满藤蔓的废弃游乐园，摩天轮静静立着', ['复古', '夜晚']],
		['黄昏小站', '小站', '黄昏时分的乡间小车站，铁轨伸向海边', ['复古', '水域']]
	],
	style: [
		['水墨', '水墨', '中国水墨画，浓淡相宜，留白讲究，笔触洒脱', ['古风', '自然'], 1],
		['水彩', '水彩', '透明水彩，颜色自然晕开，能看见纸纹', ['自然', '甜美']],
		['像素', '像素', '精致的像素画，十六位游戏机质感', ['复古', '未来']],
		['3D 黏土', '黏土', '三维黏土风格，手捏的圆润质感，柔和棚拍光', ['甜美']],
		['电影感', '电影', '电影剧照质感，浅景深，宽银幕构图，细节真实', ['未来', '夜晚']],
		['油画', '油画', '古典油画，厚涂笔触清晰，色彩层次丰富', ['复古']],
		['剪纸', '剪纸', '多层剪纸艺术，层与层之间有柔和的投影', ['古风', '甜美']],
		['漫画', '漫画', '日式漫画封面，线条利落，动感强烈', ['冒险']],
		['浮世绘', '浮世', '浮世绘木版画，平涂色块，流畅的墨线', ['古风', '水域'], 1],
		['彩窗', '彩窗', '教堂彩色玻璃窗，黑色铅条勾边，光从背后透出', ['梦幻', '复古'], 2],
		['低多边形', '折面', '低多边形三维风格，棱角分明的几何块面', ['未来', '寒冷']],
		['蜡笔', '蜡笔', '儿童绘本蜡笔画，笔触粗糙，天真温暖', ['甜美', '自然']]
	],
	light: [
		['霓虹', '霓虹', '粉蓝两色的霓虹灯从两侧打来', ['夜晚', '未来']],
		['落日', '落日', '落日时分的金色侧逆光，影子拉得很长', ['自然', '复古']],
		['月光', '月下', '清冷的月光洒下，轮廓镶着银边', ['夜晚', '古风']],
		['烛光', '烛影', '摇曳的烛光，暖色照亮脸庞，四周沉入暗处', ['复古', '夜晚']],
		['云隙光', '天光', '阳光从云缝里一束束落下', ['自然', '梦幻']],
		['极光', '极光', '绿色和紫色的极光在天幕上流动', ['寒冷', '梦幻'], 2],
		['萤火', '萤火', '无数萤火虫的点点微光漂浮在四周', ['自然', '夜晚'], 1],
		['聚光灯', '追光', '舞台聚光灯从头顶打下，背景全暗', ['复古', '冒险']],
		['闪电', '惊雷', '闪电劈开乌云，瞬间照亮整个画面', ['冒险', '夜晚']],
		['水下光', '粼光', '水面折射下来的粼粼波光', ['水域', '梦幻']],
		['灯笼', '灯火', '一串串暖红灯笼照亮夜色', ['古风', '夜晚']],
		['星河', '星河', '横贯天空的璀璨银河照亮大地', ['夜晚', '未来'], 1]
	],
	color: [
		['橙青', '橙青', '橙色与青色的强烈对比', ['未来', '冒险']],
		['粉薄荷', '粉荷', '粉红与薄荷绿的清新搭配', ['甜美', '梦幻']],
		['黑金', '黑金', '黑色为底，金色勾勒细节', ['复古', '夜晚'], 1],
		['青花蓝白', '青花', '青花瓷般的蓝与白', ['古风', '寒冷'], 1],
		['紫青', '紫青', '紫色到青色的渐变', ['未来', '梦幻']],
		['红白', '红白', '朱红与雪白的鲜明对比', ['古风', '甜美']],
		['森绿', '森绿', '深浅不一的森林绿', ['自然']],
		['彩虹粉彩', '虹彩', '柔和的彩虹粉彩色', ['甜美', '梦幻'], 2],
		['咖啡棕', '焦糖', '咖啡棕与焦糖色的暖调', ['复古', '自然']],
		['银灰', '银灰', '银灰色的冷静单色调', ['未来', '寒冷']],
		['柠檬黄', '柠黄', '明亮的柠檬黄为主色', ['甜美', '自然']],
		['深蓝', '深蓝', '深邃的海蓝色调', ['水域', '夜晚']]
	],
	magic: [
		['樱花瓣', '落樱', '漫天飘落的樱花花瓣', ['古风', '甜美']],
		['发光蝶', '流蝶', '一群发着微光的蝴蝶环绕飞舞', ['梦幻', '自然'], 1],
		['泡泡', '泡影', '大大小小的透明泡泡，表面有彩虹反光', ['甜美', '水域']],
		['雪花', '飞雪', '轻轻飘落的大片雪花', ['寒冷', '自然']],
		['星尘', '星尘', '闪烁的星尘在空中流动', ['未来', '梦幻']],
		['烟花', '烟花', '夜空中绽放的烟花', ['夜晚', '甜美']],
		['纸鹤', '纸鹤', '成群的纸鹤飞过', ['古风', '梦幻']],
		['融化的钟', '流钟', '超现实的融化时钟悬在半空', ['复古', '梦幻']],
		['水中月', '水月', '脚下是平静如镜的水面，倒映着一轮巨大的月亮', ['水域', '夜晚'], 1],
		['瓶中世界', '瓶中', '整个场景都装在一只玻璃瓶里', ['梦幻', '冒险']],
		['云中鲸', '云鲸', '一头巨大的鲸鱼从云层中缓缓游过', ['水域', '梦幻'], 2],
		['齿轮', '齿轮', '漂浮转动的黄铜齿轮', ['复古', '未来']]
	]
};
export const cards: Card[] = kinds.flatMap(({ id }) => rows[id].map(([name, short, text, tags_, rare = 0], i): Card => ({ id: `${id}-${i}`, kind: id, name, short, text, tags: tags_, rare: rare as Card['rare'] })));
export const cardOf = (id: string) => cards.find((c) => c.id === id);
export const ownedOf = (save: OrbitSave) => cards.filter((c) => num(save, `card.${c.id}`) > 0);

/** What everybody starts with: a card or two of each kind. */
export const STARTERS = ['who-2', 'who-9', 'place-4', 'place-8', 'style-1', 'style-7', 'light-1', 'light-2', 'color-5', 'color-6', 'magic-0', 'magic-3'];

// ---- packs ----
export const PACK_COINS = 120;
export const PACK_CARDS = 5;
export const FREE_PULLS = 3;
/** dust for a card already in the book, by rarity; and what a missing one costs to make */
export const dustFor = [5, 12, 40];
export const dustCost = [30, 80, 240];

/** `sure`: at least a rare one. */
export function draw(rand: () => number, sure = false): Card {
	const r = rand();
	const rare = r < 0.05 ? 2 : r < 0.28 || sure ? 1 : 0;
	return pick(
		cards.filter((c) => c.rare === rare),
		rand
	);
}

// ---- the cauldron ----
export interface Secret {
	id: string;
	name: string;
	need: string[];
	hint: string;
	/** goes into the prompt */
	text: string;
}
export const secrets: Secret[] = [
	{ id: 'cosmos', name: '第一步', need: ['who-2', 'place-7'], hint: '穿白色太空服的孩子，找到了自己的窗。', text: '手掌贴着舷窗，像在和星球打招呼' },
	{ id: 'foxrain', name: '狐狸嫁女', need: ['who-0', 'place-4', 'light-10'], hint: '尾巴很白，竹子很绿，灯很红。', text: '远处有一队提灯的狐狸在雾里走过' },
	{ id: 'catmoon', name: '月下一刀', need: ['who-1', 'light-2'], hint: '它平时在晒太阳，今晚不是。', text: '刀光与月光连成一道弧线' },
	{ id: 'mermaid', name: '海的来信', need: ['who-3', 'place-11'], hint: '她不坐船，她等火车。', text: '车站一半浸在海水里，她坐在站台边沿' },
	{ id: 'clock', name: '时间修理铺', need: ['who-4', 'magic-7'], hint: '有人造齿轮，有人让钟软下来。', text: '他正踮脚去接一只快要滴落的钟' },
	{ id: 'egg', name: '云上初飞', need: ['who-5', 'place-1'], hint: '翅膀还小，岛却在天上。', text: '它第一次从岛边跳下去，云被撞出一个洞' },
	{ id: 'witch', name: '借书不还', need: ['who-6', 'place-2'], hint: '戴尖帽的人，总在闭馆后来。', text: '书本自己飞起来，在她身边翻页' },
	{ id: 'butler', name: '主人未归', need: ['who-7', 'place-10'], hint: '银托盘上的茶还热着，摩天轮早停了。', text: '它每天擦亮一匹旋转木马，等人回来' },
	{ id: 'queen', name: '极夜加冕', need: ['who-8', 'light-5'], hint: '最冷的人，配天上最软的光。', text: '极光像披风一样从她肩上垂下' },
	{ id: 'panda', name: '甜食革命', need: ['who-9', 'place-9'], hint: '他会蒸包子，也想试试奶油。', text: '他把整座塔楼当成蛋糕来裱花' },
	{ id: 'shadow', name: '无声', need: ['who-10', 'light-8'], hint: '只有天亮一瞬，才看得见他。', text: '闪电亮起时，屋顶上多了七个影子' },
	{ id: 'bloom', name: '春天的邮差', need: ['who-11', 'place-6'], hint: '把花送去最不开花的地方。', text: '她走过的雪地上开出一串小花' },
	{ id: 'whale', name: '鲸落星河', need: ['magic-10', 'light-11'], hint: '两样都很大，都在天上。', text: '鲸鱼的背上驮着一整片星星' },
	{ id: 'bottle', name: '口袋海洋', need: ['magic-9', 'place-3'], hint: '把一座宫殿带回家。', text: '瓶口塞着一枚软木塞，瓶外是书桌和台灯' },
	{ id: 'inkwhale', name: '北冥有鱼', need: ['magic-10', 'style-0'], hint: '最古老的大鱼，要用最古老的笔。', text: '其大不知几千里，水气化作云气' },
	{ id: 'wave', name: '神奈川之外', need: ['style-8', 'color-3'], hint: '木版、蓝墨，还有一个很大的东西正要落下。', text: '巨浪的尖端碎成一只只小爪' },
	{ id: 'window', name: '光的教堂', need: ['style-9', 'light-4'], hint: '有铅条的窗，等一束从云里来的光。', text: '彩色的光斑落在地面上' },
	{ id: 'arcade', name: '再投一枚币', need: ['style-2', 'light-0'], hint: '小方块，两种颜色的灯。', text: '画面一角写着小小的像素心形血条' },
	{ id: 'silver', name: '寂静模式', need: ['color-9', 'style-10'], hint: '没有颜色，只有棱角。', text: '一切都静止，像刚被折好的纸' },
	{ id: 'crane', name: '一千个愿望', need: ['magic-6', 'light-10'], hint: '折一千只，挂一串灯。', text: '每只纸鹤的翅膀上都写着一行小字的痕迹' },
	{ id: 'goldclock', name: '午夜舞会', need: ['color-2', 'light-7'], hint: '黑与金，只照亮一个人。', text: '一只水晶鞋留在台阶上' },
	{ id: 'rainbow', name: '打翻的颜料盒', need: ['color-7', 'style-11'], hint: '七种颜色，一只小孩的手。', text: '画纸边上有几个彩色的小手印' },
	{ id: 'mirror', name: '捞月亮', need: ['magic-8', 'who-1'], hint: '它以为水里那个是鱼。', text: '它伸出爪子，小心地碰了一下水里的月亮' },
	{ id: 'fire', name: '夏夜捉迷藏', need: ['light-6', 'place-8'], hint: '小小的光，开满花的地。', text: '草丛里藏着一双偷看的眼睛' }
];

export interface NearSecret {
	secret: Secret;
	missingId: string;
	missingKind: Kind;
	missingOwned: boolean;
}

/** Find an undiscovered hidden combination that is exactly 1 card away from what is already in the pot. */
export function nearSecretOf(
	potIds: readonly string[],
	ownedIds: ReadonlySet<string>,
	foundOwn: readonly string[]
): NearSecret | null {
	if (!potIds.length) return null;
	const inPot = new Set(potIds);
	let fallback: NearSecret | null = null;
	for (const s of secrets) {
		if (foundOwn.includes(`secret.${s.id}`)) continue;
		const missing = s.need.filter((id) => !inPot.has(id));
		if (missing.length !== 1) continue;
		const missCard = cardOf(missing[0]);
		if (!missCard) continue;
		const candidate: NearSecret = {
			secret: s,
			missingId: missCard.id,
			missingKind: missCard.kind,
			missingOwned: ownedIds.has(missCard.id)
		};
		if (candidate.missingOwned) return candidate;
		if (!fallback) fallback = candidate;
	}
	return fallback;
}

export interface Brew {
	ids: string[];
	name: string;
	score: number;
	/** 1 … 5 */
	stars: number;
	/** tags held by two cards or more */
	shared: Array<{ tag: Tag; n: number }>;
	found: Secret[];
	prompt: string;
}
/** At least three cards, one of them a person or a place, at most one of a kind. */
export function brewable(ids: string[]): boolean {
	const list = ids.map(cardOf).filter((c): c is Card => !!c);
	return list.length >= 3 && new Set(list.map((c) => c.kind)).size === list.length && list.some((c) => c.kind === 'who' || c.kind === 'place');
}
export function brew(ids: string[]): Brew {
	const by = kinds.map((k) => ids.map(cardOf).find((c) => c?.kind === k.id));
	const list = by.filter((c): c is Card => !!c);
	const shared = tags.map((tag) => ({ tag, n: list.filter((c) => c.tags.includes(tag)).length })).filter((t) => t.n >= 2).sort((a, b) => b.n - a.n);
	const found = secrets.filter((s) => s.need.every((id) => ids.includes(id)));
	const score = Math.min(100, Math.round(list.length * 5 + list.reduce((n, c) => n + [1, 4, 8][c.rare], 0) + shared.reduce((n, t) => n + (t.n - 1) * 7, 0) + found.length * 18));
	const [who, place, style, light, color, magic] = by;
	const head = (style ?? light ?? color)?.short ?? '';
	const tail = who ? who.short : place!.short;
	const mid = (magic ?? (who ? place : null) ?? (style ? light ?? color : null))?.short ?? '';
	const subject = who && place ? `${who.text}，身处${place.text}` : who ? who.text : place!.text;
	const rest = [
		found.length ? found.map((s) => s.text).join('；') : '',
		magic ? `点缀：${magic.text}` : '',
		light ? `光影：${light.text}` : '',
		color ? `配色：${color.text}` : '',
		style ? `画风：${style.text}` : ''
	].filter(Boolean);
	return {
		ids: list.map((c) => c.id),
		name: found[0]?.name ?? [head, mid + tail].filter(Boolean).join('·'),
		score,
		stars: score >= 80 ? 5 : score >= 62 ? 4 : score >= 46 ? 3 : score >= 32 ? 2 : 1,
		shared,
		found,
		prompt: `${[subject, ...rest].join('。')}。主体清晰，构图完整，画面里没有文字和水印。`
	};
}

// ---- the theme of the day ----
export interface Theme {
	text: string;
	tag: Tag;
	need: number;
	/** a kind that has to be in it */
	kind: Kind;
}
const themeTexts: Record<Tag, string> = {
	古风: '一张能挂在茶馆里的画',
	未来: '一百年后的早晨',
	梦幻: '醒来就会忘掉的梦',
	自然: '给植物园画一张海报',
	夜晚: '睡不着的人看见的东西',
	甜美: '一盒点心的包装',
	水域: '潮水退下去以后',
	冒险: '一本冒险小说的封面',
	寒冷: '最冷那天的明信片',
	复古: '阁楼里翻出来的老照片'
};
export function themeOf(day = dayKey()): Theme {
	const rand = seeded(hash(`alchemy.${day}`));
	// 寒冷 is scarce: two cards of it are enough
	const tag = pick(tags, rand);
	return { text: themeTexts[tag], tag, need: tag === '寒冷' ? 2 : 3, kind: shuffle(kinds.map((k) => k.id), rand)[0] };
}
export const meets = (b: Brew, t: Theme) => b.ids.filter((id) => cardOf(id)?.tags.includes(t.tag)).length >= t.need && b.ids.some((id) => id.startsWith(`${t.kind}-`));
export const THEME_COINS = 160;
export const SECRET_COINS = 150;
/** this many brews a day are paid */
export const PAID_BREWS = 5;

// ---- the recipe book: `doc.recipes`, newest first ----
export const BOOK_MOST = 40;
export function bookOf(save: OrbitSave): string[][] {
	return docOf(save, 'recipes')
		.split('|')
		.map((row) => row.split(',').filter((id) => cardOf(id)))
		.filter((ids) => brewable(ids));
}
/** How the picture of a recipe turned out: `+` or `-`, at the end of its row. */
export type Verdict = '+' | '-';
export const rowKey = (ids: readonly string[]) => ids.join(',');
export const verdictsOf = (save: OrbitSave) =>
	new Map(
		docOf(save, 'recipes')
			.split('|')
			.flatMap((row): [string, Verdict][] => {
				const ids = row.split(',');
				const last = ids.pop();
				return last === '+' || last === '-' ? [[rowKey(ids.filter((id) => cardOf(id))), last]] : [];
			})
	);
export const bookText = (book: string[][], verdicts?: ReadonlyMap<string, Verdict>) =>
	book.slice(0, BOOK_MOST).map((ids) => [...ids, ...(verdicts?.has(rowKey(ids)) ? [verdicts.get(rowKey(ids))] : [])].join(',')).join('|');

const plain = (text = '') => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
/** The newest picture drawn from a recipe's own words; words of one's own may stand around them. */
export function pictureOf<T extends { prompt: string; createdAt: number }>(b: Brew, pictures: readonly T[]): T | null {
	const core = plain(b.prompt.replace(/。主体清晰，构图完整，画面里没有文字和水印。$/, ''));
	return pictures.filter((one) => plain(one.prompt).includes(core)).sort((x, y) => y.createdAt - x.createdAt)[0] ?? null;
}
