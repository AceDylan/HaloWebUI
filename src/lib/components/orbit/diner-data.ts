/** 星海餐厅: dishes, guests, staff and what they cost. */
import type { OrbitSave } from '$lib/apis/hermes';
import { levelOf } from './base-data';
import { rarities, species, speciesOf } from './fishing-data';
import { portArt } from './heroes';
import { masterBonus } from './mastery';
import { hash, pick, seeded, shuffle } from './rand';
import { atLeast, docOf, earn, num } from './save';

export type Stove = 0 | 1 | 2 | 3;
/** Pictures: static/port/kit-<art>.webp */
export const stoves = [
	{ name: '热锅', art: 'fry', burns: true },
	{ name: '烤炉', art: 'grill', burns: true },
	{ name: '砧板', art: 'cut', burns: false },
	{ name: '吧台', art: 'bar', burns: false }
];

export interface Dish {
	id: string;
	name: string;
	stove: Stove;
	/** the catch that teaches it; '' for what everybody can make */
	fish: string;
	seconds: number;
	price: number;
}
/** Pictures: static/port/dish-<id>.webp */
export const dishes: Dish[] = [
	{ id: 'ramen', name: '星港拉面', stove: 0, fish: '', seconds: 4.5, price: 14 },
	{ id: 'cocktail', name: '日落特调', stove: 3, fish: '', seconds: 3, price: 10 },
	{ id: 'milktea', name: '珍珠奶茶', stove: 3, fish: '', seconds: 2.5, price: 9 },
	{ id: 'sashimi', name: '深空刺身', stove: 2, fish: 'bluefin', seconds: 3.5, price: 15 },
	{ id: 'tempura', name: '流星炸虾', stove: 0, fish: 'cometshrimp', seconds: 4, price: 16 },
	{ id: 'sunfish', name: '日光烤鲷', stove: 1, fish: 'sunbream', seconds: 5, price: 18 },
	{ id: 'fries', name: '椒盐小沙丁', stove: 0, fish: 'leafsardine', seconds: 3, price: 12 },
	{ id: 'jelly', name: '幽光果冻', stove: 3, fish: 'jelly', seconds: 3.5, price: 16 },
	{ id: 'squid', name: '银河铁板烧', stove: 1, fish: 'nebulasquid', seconds: 5.5, price: 26 },
	{ id: 'takoyaki', name: '礼帽章鱼烧', stove: 0, fish: 'hatoctopus', seconds: 5, price: 24 },
	{ id: 'gratin', name: '城堡焗贝', stove: 1, fish: 'castlenautilus', seconds: 6, price: 30 },
	{ id: 'paella', name: '珍珠海鲜饭', stove: 1, fish: 'crownclam', seconds: 7, price: 34 },
	{ id: 'sushi', name: '彩虹寿司卷', stove: 2, fish: 'halokoi', seconds: 4.5, price: 32 },
	{ id: 'platter', name: '皇家拼盘', stove: 2, fish: 'manta', seconds: 6.5, price: 42 },
	{ id: 'sundae', name: '月光圣代', stove: 3, fish: 'moonwhale', seconds: 4.5, price: 38 },
	{ id: 'hole', name: '黑洞巧克力', stove: 3, fish: 'holeshark', seconds: 6, price: 52 },
	{ id: 'chipcrisps', name: '芯片脆饼', stove: 0, fish: 'chipcrab', seconds: 3.2, price: 34 },
	{ id: 'neonhotpot', name: '霓虹火锅', stove: 0, fish: 'neoncarp', seconds: 6, price: 48 },
	{ id: 'lanternbun', name: '灯笼流沙包', stove: 1, fish: 'lanternkoi', seconds: 5, price: 46 },
	{ id: 'mooncakes', name: '团圆月饼', stove: 1, fish: 'mooncake', seconds: 6, price: 56 },
	{ id: 'inknoodles', name: '草书墨鱼面', stove: 0, fish: 'inkloach', seconds: 5, price: 52 },
	{ id: 'fireskewer', name: '狐火烤串', stove: 1, fish: 'foxfireeel', seconds: 6.5, price: 70 },
	{ id: 'donuttower', name: '甜甜圈高塔', stove: 3, fish: 'donutray', seconds: 5, price: 54 },
	{ id: 'sodafloat', name: '汽水漂浮', stove: 3, fish: 'sodashark', seconds: 4, price: 60 },
	{ id: 'berrytart', name: '莓果挞', stove: 2, fish: 'berrysquid', seconds: 5, price: 64 },
	{ id: 'birthday', name: '鲸鱼生日蛋糕', stove: 3, fish: 'cakewhale', seconds: 7, price: 92 },
	{ id: 'fossilsoup', name: '化石浓汤', stove: 0, fish: 'trilobite', seconds: 6, price: 62 },
	{ id: 'clockpizza', name: '时钟披萨', stove: 1, fish: 'gearfish', seconds: 6.5, price: 78 }
];
export const dishOf = (id: string) => dishes.find((d) => d.id === id)!;
export const knows = (save: OrbitSave, d: Dish) => !d.fish || num(save, `fish.${d.fish}`) > 0;
/** A dish cooked often is cooked well: +5% a level up to 10, +3% from there to 30. */
export const MASTER_MAX = 30;
export const skillOf = (level: number) => Math.min(level, 10) * 0.05 + Math.max(0, level - 10) * 0.03;
export const masteryOf = (served: number) => Math.min(MASTER_MAX, Math.floor(Math.sqrt(served / 3)));

export const MENU_MOST = 6;
export function menuOf(save: OrbitSave): string[] {
	const known = dishes.filter((d) => knows(save, d)).map((d) => d.id);
	const mine = docOf(save, 'diner.menu').split(' ').filter((id) => known.includes(id));
	return (mine.length ? [...new Set(mine)] : known).slice(0, MENU_MOST);
}

export interface Guest {
	name: string;
	/** the stove whose dishes it pays more for */
	likes: Stove;
	patience: number;
	/** the dish that brings it; never seen without */
	needs?: string;
	tip: number;
	word: string;
}
/** Pictures: static/port/guest-<n>.webp */
export const guests: Guest[] = [
	{ name: '三眼布丁', likes: 3, patience: 30, tip: 1, word: '三只眼睛都在看菜单。' },
	{ name: '月兔小姐', likes: 3, patience: 26, tip: 1.1, word: '耳朵会跟着上菜铃动。' },
	{ name: '冰棱少年', likes: 2, patience: 28, tip: 1.1, word: '热汤要放凉了才敢喝。' },
	{ name: '宇航狐', likes: 1, patience: 25, tip: 1.2, word: '说是路过，已经路过九次了。' },
	{ name: '苔石爷爷', likes: 0, patience: 42, tip: 0.9, word: '等一百年也不急。' },
	{ name: '蘑菇夫人', likes: 0, patience: 27, tip: 1.2, word: '伞从不收起来，在屋里也是。' },
	{ name: '黄罐头', likes: 1, patience: 34, tip: 1, word: '喝的是机油味特调。' },
	{ name: '呱老板', likes: 2, patience: 23, tip: 1.5, word: '开过十二家店，都倒了，懂行。' },
	{ name: '白猫女王', likes: 2, patience: 22, tip: 2.6, needs: 'platter', word: '驾到。拼盘要摆成王冠的样子。' },
	{ name: '礼帽影子', likes: 3, patience: 24, tip: 2.8, needs: 'hole', word: '只有黑洞蛋糕照不出它的影子。' },
	{ name: '小火龙', likes: 1, patience: 20, tip: 2.2, needs: 'paella', word: '自带炉火，偶尔烤糊桌布。' },
	{ name: '云朵诗人', likes: 3, patience: 36, tip: 2.2, needs: 'sundae', word: '拿一首诗抵小费，另外也给钱。' },
	{ name: '打碟机器人', likes: 3, patience: 22, tip: 2.4, needs: 'sodafloat', word: '点单也要对上拍子。' },
	{ name: '年兽崽', likes: 0, patience: 24, tip: 2.6, needs: 'neonhotpot', word: '鞭炮响的时候躲到桌子底下，菜上了又出来。' },
	{ name: '姜饼女孩', likes: 3, patience: 27, tip: 2.2, needs: 'donuttower', word: '怕下雨，怕牛奶，什么甜的都不怕。' },
	{ name: '小紫恐龙', likes: 0, patience: 21, tip: 2.5, needs: 'fossilsoup', word: '说汤里有外婆的味道。' },
	{ name: '图书馆的幽灵', likes: 2, patience: 38, tip: 1.3, word: '边吃边看书，翻页没有声音。' },
	{ name: '北极熊宇航员', likes: 2, patience: 29, tip: 1.3, word: '来这里是为了凉快。' },
	{ name: '蜂后', likes: 2, patience: 19, tip: 3.2, needs: 'berrytart', word: '要快，要甜，要先行礼。' },
	{ name: '发条老龟', likes: 1, patience: 46, tip: 2, needs: 'clockpizza', word: '吃到一半要自己上一次发条。' }
];
/** guests from 100 on are the partners (heroes.ts): the crew come to eat on a day they finished real
 * tasks, the others when they are about in the port */
export const CREW_GUEST = 100;
export const guestArt = (g: number) => (g >= CREW_GUEST ? portArt(g - CREW_GUEST) : `guest-${g}`);

export const planets = ['冰环星', '熔岩镇', '苔藓星', '糖果湾', '沙漏城', '夜光港'];
/** The day's crowd: where from, and which stove's dishes sell half as well again. */
export function crowdOf(day: string): { planet: string; stove: Stove } {
	const rand = seeded(hash(`crowd.${day}`));
	return { planet: pick(planets, rand), stove: Math.floor(rand() * 4) as Stove };
}

export interface Upgrade {
	id: string;
	name: string;
	art: string;
	max: number;
	cost: number;
	note: (level: number) => string;
}
/** What a level is worth: full up to five, then a third each. */
export const worthOf = (level: number) => Math.min(level, 5) + Math.max(0, level - 5) / 3;
export const chefSeconds = (level: number) => (level <= 5 ? 6.5 - level : 1.5 * Math.pow(0.93, level - 5));
export const waiterSeconds = (level: number) => (level <= 5 ? 4.2 - level * 0.7 : 0.7 * Math.pow(0.9, level - 5));
export const upgrades: Upgrade[] = [
	{ id: 'chef', name: '机器人厨师', art: 'kit-chef', max: 15, cost: 420, note: (n) => (n ? `每 ${chefSeconds(n).toFixed(1)} 秒自己开火一道` : '会自己看单开火，还能挂机营业') },
	{ id: 'waiter', name: '机器人服务员', art: 'kit-waiter', max: 15, cost: 380, note: (n) => (n ? `菜好了 ${waiterSeconds(n).toFixed(1)} 秒内送走` : '菜好了会自己端过去') },
	{ id: 'seat', name: '加桌子', art: 'guest-4', max: 4, cost: 500, note: (n) => `能坐 ${4 + n} 位` },
	{ id: 'st0', name: '加一口热锅', art: 'kit-fry', max: 3, cost: 260, note: (n) => `能同时做 ${1 + n} 份` },
	{ id: 'st1', name: '加一格烤炉', art: 'kit-grill', max: 3, cost: 280, note: (n) => `能同时烤 ${1 + n} 份` },
	{ id: 'st2', name: '加一块砧板', art: 'kit-cut', max: 3, cost: 280, note: (n) => `能同时切 ${1 + n} 份` },
	{ id: 'st3', name: '加长吧台', art: 'kit-bar', max: 3, cost: 240, note: (n) => `能同时调 ${1 + n} 份` },
	{ id: 'fire', name: '好火力', art: 'icon-comet', max: 15, cost: 300, note: (n) => `出菜快 ${Math.round(worthOf(n) * 8)}%` },
	{ id: 'music', name: '点唱机', art: 'icon-music', max: 15, cost: 260, note: (n) => `客人多等 ${Math.round(worthOf(n) * 8)}%` },
	{ id: 'sign', name: '门口的灯牌', art: 'icon-star', max: 20, cost: 600, note: (n) => `菜价 +${n * 2}%` },
	{ id: 'vip', name: '贵宾厅', art: 'icon-ticket', max: 10, cost: 900, note: (n) => `只为一道菜来的贵客多 ${n * 12}%` }
];
/** Steep at first, as it always was; from the sixth level on a third more each. Another table or
 * stove beyond the second is a matter of building, and costs like it. */
export const upgradeCost = (u: Upgrade, level: number) => {
	if (u.max < 5) return Math.round(u.cost * (level < 2 ? Math.pow(1.75, level) : 12 * Math.pow(3, level - 2)));
	return Math.round(u.cost * Math.pow(1.75, Math.min(level, 4)) * Math.pow(1.33, Math.max(0, level - 4)));
};

// ---- how the evening goes ----
export interface Night {
	id: string;
	name: string;
	about: string;
	art: string;
	/** factors: 1 is plain */
	pay: number;
	pace: number;
	patience: number;
	fire: number;
	/** seconds a run of plates holds, and what each plate of it adds */
	combo?: number;
	run?: number;
	stove?: Stove;
}
export const nights: Night[] = [
	{ id: 'plain', name: '平常的一晚', about: '没什么特别，稳稳地做', art: 'kit-bar', pay: 1, pace: 1, patience: 1, fire: 1 },
	{ id: 'critic', name: '美食评论家来了', about: '客人更没耐心，菜价 +60%', art: 'guest-7', pay: 1.6, pace: 1, patience: 0.72, fire: 1 },
	{ id: 'dark', name: '停电', about: '火力少三成，菜价 +55%', art: 'icon-bolt', pay: 1.55, pace: 1, patience: 1.05, fire: 0.7 },
	{ id: 'rain', name: '外面下雨', about: '来得慢、坐得久，菜价 +15%', art: 'icon-anchor', pay: 1.15, pace: 0.72, patience: 1.45, fire: 1 },
	{ id: 'bus', name: '旅行团到站', about: '客人一拨接一拨，菜价不变', art: 'icon-rocket', pay: 1, pace: 1.6, patience: 0.95, fire: 1 },
	{ id: 'party', name: '生日会', about: '连着上菜越多越赚，断了就没了', art: 'dish-birthday', pay: 0.85, pace: 1.15, patience: 1, fire: 1.1, combo: 3.4, run: 0.11 },
	{ id: 'noodle', name: '面食节', about: '热锅的菜价翻倍，别的少两成', art: 'kit-fry', pay: 0.8, pace: 1.1, patience: 1, fire: 1, stove: 0 },
	{ id: 'bbq', name: '烧烤夜', about: '烤炉的菜价翻倍，别的少两成', art: 'kit-grill', pay: 0.8, pace: 1.1, patience: 1, fire: 1, stove: 1 },
	{ id: 'knife', name: '刀工大赛', about: '砧板的菜价翻倍，别的少两成', art: 'kit-cut', pay: 0.8, pace: 1.1, patience: 1, fire: 1, stove: 2 },
	{ id: 'sweet', name: '甜品夜', about: '吧台的菜价翻倍，别的少两成', art: 'dish-donuttower', pay: 0.8, pace: 1.1, patience: 1, fire: 1, stove: 3 }
];
export const NIGHT_PICKS = 3;
/** Three to choose from, others after every evening. */
export const nightsOf = (day: string, evenings: number) => shuffle(nights, seeded(hash(`night.${day}.${evenings}`))).slice(0, NIGHT_PICKS);

export interface WorkNightInput {
	tasksToday?: number;
	runningTasks?: number;
	drawsToday?: number;
	talksToday?: number;
}
/** Real HaloWebUI work today unlocks a themed bonus night option in 星海餐厅 without removing the 3 base picks. */
export function workNightOf(input: WorkNightInput): Night | null {
	if ((input.runningTasks ?? 0) > 0 || (input.tasksToday ?? 0) > 0) {
		return {
			id: 'work-ship',
			name: '交单庆功夜',
			about: '真活限定 · 菜价 +35%、耐心 +20%，连击上菜越快越赚',
			art: 'icon-rocket',
			pay: 1.35,
			pace: 1.15,
			patience: 1.2,
			fire: 1.1,
			combo: 3.6,
			run: 0.12
		};
	}
	if ((input.drawsToday ?? 0) > 0) {
		return {
			id: 'work-art',
			name: '画室夜宵局',
			about: '真活限定 · 今天画过图，全员菜价 +25%、出菜快 15%',
			art: 'icon-cauldron',
			pay: 1.25,
			pace: 1.1,
			patience: 1.1,
			fire: 1.15
		};
	}
	if ((input.talksToday ?? 0) > 0) {
		return {
			id: 'work-talk',
			name: '圆桌夜谈会',
			about: '真活限定 · 今天开过精答或讨论，菜价 +30%、客人更有耐心',
			art: 'icon-orb',
			pay: 1.3,
			pace: 1,
			patience: 1.35,
			fire: 1.05
		};
	}
	return null;
}

/** 夜市等级: more guests, less patience, dearer plates. Two stars at one open the next. */
export const RUSH_MAX = 20;
export const rushOpen = (save: OrbitSave) => Math.min(RUSH_MAX, num(save, 'dn.rush'));
export const rushOf = (level: number) => ({ pay: 1 + level * 0.18, pace: 1 + level * 0.13, patience: Math.pow(0.95, level) });

/** The look of the place: a tint over the room, and nicer tips. */
export const looks = [
	{ id: 'retro', name: '复古餐车', coins: 0, tip: 0, wash: 'transparent' },
	{ id: 'sakura', name: '樱花茶屋', coins: 800, tip: 6, wash: 'rgba(255,150,190,0.3)' },
	{ id: 'deep', name: '深海酒吧', coins: 1600, tip: 12, wash: 'rgba(30,110,220,0.36)' },
	{ id: 'forest', name: '萤火温室', coins: 2800, tip: 18, wash: 'rgba(60,180,110,0.3)' },
	{ id: 'gold', name: '金色歌剧院', coins: 5000, tip: 26, wash: 'rgba(255,190,50,0.32)' },
	{ id: 'neon', name: '霓虹夜店', coins: 15000, tip: 34, wash: 'rgba(120,60,255,0.34)' },
	{ id: 'snow', name: '雪国列车', coins: 40000, tip: 42, wash: 'rgba(190,230,255,0.42)' },
	{ id: 'candy', name: '糖果宫殿', coins: 90000, tip: 50, wash: 'rgba(255,110,170,0.34)' },
	{ id: 'void', name: '黑洞观景厅', coins: 200000, tip: 60, wash: 'rgba(20,6,60,0.46)' }
];
export const lookOf = (save: OrbitSave) => {
	const id = String(save.pref['diner.look'] ?? 'retro');
	return looks.find((l) => l.id === id && (!l.coins || save.own.includes(`look.${l.id}`))) ?? looks[0];
};

export const priceUp = (save: OrbitSave) => (1 + levelOf(save, 'diner') * 0.04) * (1 + num(save, 'dn.sign') * 0.02) * (1 + fameLevel(num(save, 'dn.served')) * 0.03) * (1 + masterBonus(save, 'diner'));

// ---- the special: one real fish of the catch, eaten once ----
export const specialPlus = [15, 30, 50, 80];
/** Fish of a kind not cooked yet. The album and the aquarium keep theirs whatever is eaten. */
export const larderOf = (save: OrbitSave) =>
	species
		.map((s) => ({ s, left: num(save, `fish.${s.id}`) - num(save, `eat.${s.id}`) }))
		.filter((r) => r.left > 0)
		.sort((a, b) => b.s.rarity - a.s.rarity || b.left - a.left);
export const specialName = (id: string) => {
	const s = speciesOf(id);
	return s ? `${rarities[s.rarity].name}招牌「${s.name}」` : '';
};

// ---- while nobody is there ----
export const IDLE_HOURS = 10;
export function idleRate(save: OrbitSave): number {
	const chef = num(save, 'dn.chef');
	if (!chef) return 0;
	const prices = menuOf(save).map((id) => dishOf(id).price * (1 + skillOf(masteryOf(num(save, `cook.${id}`)))));
	const mean = prices.reduce((a, b) => a + b, 0) / Math.max(1, prices.length);
	return mean * (0.8 + worthOf(chef) * 0.45 + worthOf(num(save, 'dn.waiter')) * 0.35) * priceUp(save) * (1 + lookOf(save).tip / 100);
}
export const idleCoins = (save: OrbitSave, now = Date.now()) => {
	const since = num(save, 'dn.at');
	return since ? Math.floor(idleRate(save) * Math.min(IDLE_HOURS, Math.max(0, (now / 1000 - since) / 3600))) : 0;
};
/** To be used inside `change`. */
export function takeIdle(s: OrbitSave, coins: number) {
	atLeast(s, 'dn.at', Math.floor(Date.now() / 1000));
	earn(s, coins);
}
/** The name over the door grows with the plates served, and every step makes them 3% dearer. */
export const fame = [
	[0, '街角小摊'], [30, '人气小店'], [120, '排队名店'], [300, '一星餐厅'], [700, '二星餐厅'], [1500, '三星餐厅'], [3000, '银河传说'], [6000, '星系连锁'], [12000, '美食圣地'], [25000, '御膳房'], [50000, '宇宙尽头的餐厅'], [100000, '味觉博物馆']
] as const;
export const fameOf = (served: number) => fame.filter(([n]) => served >= n).at(-1)!;
export const fameLevel = (served: number) => fame.filter(([n]) => served >= n).length - 1;
