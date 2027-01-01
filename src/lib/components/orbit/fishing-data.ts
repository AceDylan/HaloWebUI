/** 星海垂钓: what swims where and when, the tackle, the day's orders. */
import type { OrbitSave } from '$lib/apis/hermes';
import { hash, pick, pickWeighted, seeded, shuffle } from './rand';
import { atLeast, earn, num, today } from './save';

export type Hour = 'dawn' | 'day' | 'dusk' | 'night';
export type Weather = 'clear' | 'meteor' | 'aurora' | 'storm';
/** how it fights: slow drift, sudden darts, pulls down, pulls up, all over */
export type Way = 'calm' | 'dart' | 'sink' | 'float' | 'wild';

export interface Species {
	id: string;
	name: string;
	zone: number;
	/** 0 普通 · 1 稀有 · 2 史诗 · 3 传说 */
	rarity: 0 | 1 | 2 | 3;
	cm: [number, number];
	way: Way;
	note: string;
	hour?: Hour;
	weather?: Weather;
}

export const rarities = [
	{ name: '普通', color: '#7fb4d8', weight: 60, pay: 14, tank: 1 },
	{ name: '稀有', color: '#4ec98a', weight: 24, pay: 38, tank: 3 },
	{ name: '史诗', color: '#b07cf5', weight: 9, pay: 95, tank: 7 },
	{ name: '传说', color: '#ffb52e', weight: 2.6, pay: 260, tank: 16 }
];

export const zones = [
	{ name: '暖阳浅湾', need: 0, water: 0.335, note: '水浅，鱼也温和' },
	{ name: '星云海', need: 8, water: 0.3, note: '夜里的客人更多' },
	{ name: '静海深渊', need: 16, water: 0.3, note: '影子都很大' },
	{ name: '熔星海', need: 24, water: 0.31, note: '传说都从这里来' }
];

const row = (
	zone: number,
	id: string,
	name: string,
	rarity: Species['rarity'],
	cm: [number, number],
	way: Way,
	note: string,
	when: Pick<Species, 'hour' | 'weather'> = {}
): Species => ({ zone, id, name, rarity, cm, way, note, ...when });

/** Pictures: static/port/fish-<id>.webp, all facing left. */
export const species: Species[] = [
	row(0, 'bluefin', '蓝鳍星鱼', 0, [18, 42], 'calm', '总爱跟着船尾的光走，走着走着就忘了回家。'),
	row(0, 'sunbream', '日光金鲷', 0, [22, 48], 'calm', '鳞片攒了一天的太阳，晚上还是热的。', { hour: 'day' }),
	row(0, 'cometshrimp', '彗尾水晶虾', 0, [10, 24], 'dart', '尾巴一弹，身后拖出一小截彗星。'),
	row(0, 'jelly', '幽光水母', 0, [14, 34], 'float', '一盏忘了关的灯，漂在水里。', { hour: 'night' }),
	row(0, 'leafsardine', '叶鳍沙丁', 0, [8, 18], 'dart', '一群游过去，像风吹过一棵树。'),
	row(0, 'bottle', '时空漂流瓶', 1, [19, 28], 'float', '纸条上写着：别忘了给昨天的自己点赞。'),
	row(0, 'bubblehelm', '头盔小丑鱼', 1, [9, 20], 'dart', '戴头盔不是怕水，是怕被海葵认出来。', { hour: 'day' }),
	row(0, 'planetsnail', '行星蜗牛', 2, [12, 30], 'sink', '背着一颗星球赶路，难怪慢。', { hour: 'dusk' }),
	row(0, 'miniufo', '失踪的微型飞碟', 2, [28, 52], 'wild', '里面空空的，只留着半张手绘星图。', { hour: 'night' }),

	row(1, 'puffer', '星尘泡泡豚', 0, [16, 36], 'float', '一生气就鼓成一颗小太阳。'),
	row(1, 'axolotl', '粉鳃蝾螈', 0, [15, 32], 'calm', '永远不长大，是它自己选的。'),
	row(1, 'boot', '开花的旧靴子', 0, [24, 30], 'sink', '有人丢了它，有朵花捡了它。'),
	row(1, 'seahorse', '翡翠海马', 1, [12, 26], 'calm', '卷着尾巴在光缆上打盹。'),
	row(1, 'goldveil', '长纱金鱼', 1, [14, 34], 'dart', '转身的时候，裙摆要晚半拍。', { hour: 'dawn' }),
	row(1, 'nebulasquid', '星云荧光鱿', 1, [35, 78], 'wild', '头里装着一小片星云，偶尔会下雨。', { hour: 'night' }),
	row(1, 'moonflounder', '月面比目鱼', 1, [30, 66], 'sink', '趴在海底装月亮，装得很像。', { hour: 'night' }),
	row(1, 'crystalturtle', '晶壳海龟', 2, [40, 90], 'sink', '壳上的水晶一百年长一块。', { hour: 'day' }),
	row(1, 'cloudkoi', '云纹锦鲤', 2, [38, 88], 'dart', '它游过的地方，第二天多半是晴天。', { hour: 'dawn' }),

	row(2, 'hatoctopus', '礼帽章鱼', 0, [30, 70], 'wild', '出门前要在八只鞋之间犹豫很久。'),
	row(2, 'lanternshark', '灯笼鲨', 0, [45, 110], 'dart', '提着灯走夜路，其实是它自己怕黑。'),
	row(2, 'lureangler', '星灯鮟鱇', 0, [30, 80], 'sink', '头顶那颗星星是真的，不要许愿。'),
	row(2, 'ghostray', '星屑幽灵鳐', 1, [60, 130], 'float', '透明的，所以从来没被拍到过。'),
	row(2, 'bolteel', '闪电鳗', 1, [60, 140], 'wild', '打雷那天出生，脾气也是那天定的。', { weather: 'storm' }),
	row(2, 'manta', '棱镜蝠鲼', 2, [95, 175], 'float', '翅膀展开，白光被它拆成七份。'),
	row(2, 'iceswordfish', '冰剑旗鱼', 2, [120, 260], 'dart', '剑从不出鞘，因为本来就没有鞘。', { hour: 'dawn' }),
	row(2, 'compass', '长翅膀的罗盘', 2, [12, 18], 'wild', '指的不是北，是你上次最开心的地方。', { weather: 'meteor' }),
	row(2, 'oarfish', '银缎皇带鱼', 3, [280, 620], 'wild', '长到尾巴还在昨天。', { hour: 'night' }),

	row(3, 'crownclam', '戴冠珍珠蚌', 0, [20, 44], 'sink', '王冠是捡的，架子是自己的。'),
	row(3, 'halokoi', '光环虹鲤', 1, [36, 84], 'float', '做过一件好事，头上就亮了，再没灭过。', { weather: 'aurora' }),
	row(3, 'castlenautilus', '城堡鹦鹉螺', 0, [50, 120], 'calm', '城堡里住着一位很小的国王。'),
	row(3, 'phoenix', '凤凰鱼', 1, [40, 95], 'dart', '水浇不灭，它试过了。'),
	row(3, 'seadragon', '珊瑚幼龙', 2, [70, 150], 'wild', '还不会喷火，会打嗝，嗝是热的。', { hour: 'dusk' }),
	row(3, 'narwhal', '银河独角鲸', 2, [200, 420], 'sink', '角上的螺纹，一圈是一光年。', { weather: 'aurora' }),
	row(3, 'astrofox', '宇航狐船长', 3, [42, 64], 'dart', '胸牌上写着「副舰长」，它自己划掉了「副」。', { hour: 'dusk' }),
	row(3, 'moonwhale', '月光巨鲸', 3, [180, 360], 'sink', '潮汐不是月亮拉的，是它翻身。', { hour: 'night' }),
	row(3, 'holeshark', '黑洞鲨', 3, [220, 480], 'wild', '它吃掉的东西，连声音都没留下。', { weather: 'meteor' })
];

export const speciesOf = (id: string) => species.find((s) => s.id === id);

// ---- when ----
export const hourNames: Record<Hour, string> = { dawn: '清晨', day: '白天', dusk: '黄昏', night: '夜晚' };
export const hourOf = (now = new Date()): Hour => {
	const h = now.getHours();
	return h >= 5 && h < 9 ? 'dawn' : h >= 9 && h < 17 ? 'day' : h >= 17 && h < 20 ? 'dusk' : 'night';
};

export const weathers: Record<Weather, { name: string; note: string }> = {
	clear: { name: '晴', note: '风平浪静' },
	meteor: { name: '流星雨', note: '稀有以上的鱼更多' },
	aurora: { name: '极光', note: '异色的机会翻三倍' },
	storm: { name: '磁暴', note: '咬钩快，力气也大' }
};
/** Changes every six hours, the same for every device. */
export const weatherOf = (now = new Date()): Weather =>
	pick(['clear', 'clear', 'meteor', 'aurora', 'storm'] as const, seeded(hash(`sky.${now.getFullYear()}.${now.getMonth()}.${now.getDate()}.${Math.floor(now.getHours() / 6)}`)));

// ---- tackle ----
export type Bait = 'worm' | 'shrimp' | 'candy';
export const baits: Record<Bait, { name: string; note: string; price: number }> = {
	worm: { name: '蚯蚓', note: '用不完', price: 0 },
	shrimp: { name: '蓝虾', note: '稀有以上多一倍', price: 55 },
	candy: { name: '星糖', note: '史诗以上多两倍，异色翻倍', price: 220 }
};
export const TACKLE_MAX = 5;
export const tackle = {
	rod: { name: '鱼竿', icon: 'rod', note: '收线框更大', costs: [400, 900, 1800, 3200, 5000] },
	reel: { name: '绕线轮', icon: 'reel', note: '收得更快', costs: [300, 700, 1400, 2600, 4200] }
} as const;

export interface Scene {
	zone: number;
	hour: Hour;
	weather: Weather;
	bait: Bait;
}

export function weightOf(s: Species, scene: Scene): number {
	if (s.zone !== scene.zone) return 0;
	let w = rarities[s.rarity].weight;
	if (s.hour) w *= s.hour === scene.hour ? 2.2 : 0.18;
	if (s.weather) w *= s.weather === scene.weather ? 3 : 0.2;
	if (scene.weather === 'meteor' && s.rarity > 0) w *= 1.7;
	if (scene.bait === 'shrimp' && s.rarity > 0) w *= 2.1;
	if (scene.bait === 'candy' && s.rarity > 1) w *= 3.2;
	return w;
}

export interface Swimmer {
	species: Species;
	/** 0..1 inside the species' range */
	size: number;
	cm: number;
	shiny: boolean;
}

export const SHINY_ODDS = 1 / 45;

export function hatch(scene: Scene, rand: () => number = Math.random): Swimmer {
	const one = pickWeighted(species, (s) => weightOf(s, scene), rand);
	const size = Math.pow(rand(), 1.2);
	const odds = SHINY_ODDS * (scene.weather === 'aurora' ? 3 : 1) * (scene.bait === 'candy' ? 2 : 1);
	return { species: one, size, cm: cmOf(one, size), shiny: rand() < odds };
}
export const cmOf = (s: Species, size: number) => Math.round((s.cm[0] + (s.cm[1] - s.cm[0]) * size) * 10) / 10;

/** 1 普通 · 2 银 · 3 金 · 4 皇冠 */
export const gradeOf = (size: number) => (size >= 0.92 ? 4 : size >= 0.68 ? 3 : size >= 0.36 ? 2 : 1);
export const sizeOf = (s: Species, cm: number) => Math.max(0, Math.min(1, (cm - s.cm[0]) / (s.cm[1] - s.cm[0])));

export function payOf(one: Swimmer, perfect: boolean, combo: number): number {
	const base = rarities[one.species.rarity].pay * (1 + one.species.zone * 0.25);
	return Math.round(base * [1, 1, 1.35, 1.8, 2.6][gradeOf(one.size)] * (one.shiny ? 5 : 1) * (perfect ? 1.3 : 1) * (1 + Math.min(combo, 10) * 0.05));
}

// ---- collection ----
export const caughtOf = (save: OrbitSave) => species.filter((s) => num(save, `fish.${s.id}`) > 0);
export const openZones = (save: OrbitSave) => {
	const n = caughtOf(save).length;
	return zones.map((z) => n >= z.need);
};
export const ZONE_COINS = [600, 1200, 2400, 4800];

export const TANK_HOURS = 10;
export function tankRate(save: OrbitSave): number {
	const coins = species.reduce((sum, s) => {
		if (!num(save, `fish.${s.id}`)) return sum;
		const crown = sizeOf(s, num(save, `cm.${s.id}`)) >= 0.92 ? 1.5 : 1;
		return sum + rarities[s.rarity].tank * crown * (num(save, `shiny.${s.id}`) ? 2 : 1);
	}, 0);
	// the aquarium in the port
	return Math.round(coins * (1 + num(save, 'lv.aqua') * 0.05));
}
export const tankCoins = (save: OrbitSave, now = Date.now()) =>
	Math.floor(tankRate(save) * Math.min(TANK_HOURS, Math.max(0, (now / 1000 - num(save, 'tank.at')) / 3600)));
/** To be used inside `change`. */
export function takeTank(s: OrbitSave, coins: number) {
	atLeast(s, 'tank.at', Math.floor(Date.now() / 1000));
	earn(s, coins);
}

// ---- the day's orders ----
export interface Order {
	text: string;
	key: string;
	need: number;
	coins: number;
	extra: 'shrimp' | 'candy' | '';
	icon: string;
}

/** Three a day, only from waters that are open; `open` is how many zones are. */
export function ordersOf(day: string, open: number): Order[] {
	const rand = seeded(hash(`order.${day}.${open}`));
	const home = species.filter((s) => s.zone < open && !s.weather && s.hour !== 'dawn');
	const [plain, better] = [shuffle(home.filter((s) => s.rarity === 0), rand)[0], shuffle(home.filter((s) => s.rarity === 1), rand)[0]];
	const zone = Math.floor(rand() * open);
	return [
		{ text: `「${plain.name}」× 2`, key: `f.${plain.id}`, need: 2, coins: 130, extra: '', icon: `fish-${plain.id}` },
		{ text: `「${better.name}」× 1`, key: `f.${better.id}`, need: 1, coins: 220, extra: 'shrimp', icon: `fish-${better.id}` },
		rand() < 0.5
			? { text: `在${zones[zone].name}钓 5 条`, key: `z.${zone}`, need: 5, coins: 180, extra: 'shrimp', icon: 'icon-reel' }
			: { text: '两条金星以上品质的', key: 'gold', need: 2, coins: 260, extra: 'candy', icon: 'icon-cup' }
	];
}
export const orderDone = (save: OrbitSave, o: Order) => today(save, o.key) >= o.need;
