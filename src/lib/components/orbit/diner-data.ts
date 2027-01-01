/** 星海餐厅: dishes, guests, staff and what they cost. */
import type { OrbitSave } from '$lib/apis/hermes';
import { levelOf } from './base-data';
import { rarities, species, speciesOf } from './fishing-data';
import { portArt } from './heroes';
import { hash, pick, seeded } from './rand';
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
	{ id: 'hole', name: '黑洞巧克力', stove: 3, fish: 'holeshark', seconds: 6, price: 52 }
];
export const dishOf = (id: string) => dishes.find((d) => d.id === id)!;
export const knows = (save: OrbitSave, d: Dish) => !d.fish || num(save, `fish.${d.fish}`) > 0;
/** A dish cooked often is cooked well: +5% a level, up to 10. */
export const MASTER_MAX = 10;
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
	{ name: '云朵诗人', likes: 3, patience: 36, tip: 2.2, needs: 'sundae', word: '拿一首诗抵小费，另外也给钱。' }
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
export const upgrades: Upgrade[] = [
	{ id: 'chef', name: '机器人厨师', art: 'kit-chef', max: 5, cost: 420, note: (n) => (n ? `每 ${(6.5 - n).toFixed(1)} 秒自己开火一道` : '会自己看单开火，还能挂机营业') },
	{ id: 'waiter', name: '机器人服务员', art: 'kit-waiter', max: 5, cost: 380, note: (n) => (n ? `菜好了 ${(4.2 - n * 0.7).toFixed(1)} 秒内送走` : '菜好了会自己端过去') },
	{ id: 'seat', name: '加桌子', art: 'guest-4', max: 2, cost: 500, note: (n) => `能坐 ${4 + n} 位` },
	{ id: 'st0', name: '加一口热锅', art: 'kit-fry', max: 2, cost: 260, note: (n) => `能同时做 ${1 + n} 份` },
	{ id: 'st1', name: '加一格烤炉', art: 'kit-grill', max: 2, cost: 280, note: (n) => `能同时烤 ${1 + n} 份` },
	{ id: 'st2', name: '加一块砧板', art: 'kit-cut', max: 2, cost: 280, note: (n) => `能同时切 ${1 + n} 份` },
	{ id: 'st3', name: '加长吧台', art: 'kit-bar', max: 2, cost: 240, note: (n) => `能同时调 ${1 + n} 份` },
	{ id: 'fire', name: '好火力', art: 'icon-comet', max: 5, cost: 300, note: (n) => `出菜快 ${n * 8}%` },
	{ id: 'music', name: '点唱机', art: 'icon-star', max: 5, cost: 260, note: (n) => `客人多等 ${n * 8}%` }
];
export const upgradeCost = (u: Upgrade, level: number) => Math.round(u.cost * Math.pow(1.75, level));

/** The look of the place: a tint over the room, and nicer tips. */
export const looks = [
	{ id: 'retro', name: '复古餐车', coins: 0, tip: 0, wash: 'transparent' },
	{ id: 'sakura', name: '樱花茶屋', coins: 800, tip: 6, wash: 'rgba(255,150,190,0.3)' },
	{ id: 'deep', name: '深海酒吧', coins: 1600, tip: 12, wash: 'rgba(30,110,220,0.36)' },
	{ id: 'forest', name: '萤火温室', coins: 2800, tip: 18, wash: 'rgba(60,180,110,0.3)' },
	{ id: 'gold', name: '金色歌剧院', coins: 5000, tip: 26, wash: 'rgba(255,190,50,0.32)' }
];
export const lookOf = (save: OrbitSave) => {
	const id = String(save.pref['diner.look'] ?? 'retro');
	return looks.find((l) => l.id === id && (!l.coins || save.own.includes(`look.${l.id}`))) ?? looks[0];
};

export const priceUp = (save: OrbitSave) => 1 + levelOf(save, 'diner') * 0.04;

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
	const prices = menuOf(save).map((id) => dishOf(id).price * (1 + masteryOf(num(save, `cook.${id}`)) * 0.05));
	const mean = prices.reduce((a, b) => a + b, 0) / Math.max(1, prices.length);
	return mean * (0.8 + chef * 0.45 + num(save, 'dn.waiter') * 0.35) * priceUp(save) * (1 + lookOf(save).tip / 100);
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
/** The name over the door grows with the plates served. */
export const fame = [
	[0, '街角小摊'], [30, '人气小店'], [120, '排队名店'], [300, '一星餐厅'], [700, '二星餐厅'], [1500, '三星餐厅'], [3000, '银河传说']
] as const;
export const fameOf = (served: number) => fame.filter(([n]) => served >= n).at(-1)!;
