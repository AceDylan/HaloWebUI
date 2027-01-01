/**
 * 星港建设: what can be built, where it may stand, what it earns. No DOM here.
 *
 * The layout is one text in the save (`doc.base`), a token for each thing: `dock@3.4`. What has
 * been bought and how far a building is raised are counters, so two devices never lose them.
 */
import type { OrbitSave, RunnerVoyage } from '$lib/apis/hermes';
import type { Fleet } from './orbit';
import { pilotOf } from './orbit';
import { add, addToday, atLeast, docOf, earn, num, own } from './save';
import type { Place } from './ui';

export interface Building {
	id: string;
	name: string;
	note: string;
	/** coins of the first level; each next costs more */
	coins: number;
	/** alloy of the second level on */
	alloy: number;
	/** coins an hour, by level */
	rate: number;
	/** the game behind its door */
	place?: Place;
	/** what its levels add there */
	perk: (level: number) => string;
	/** a room of its own in the port */
	room?: 'dorm' | 'scope' | 'forge';
}

export const LEVEL_MAX = 6;
/** from this level on the building is drawn in its grand form */
export const GRAND_AT = 4;

/** Pictures: static/port/bld-<id>-0.webp and -1.webp */
export const buildings: Building[] = [
	{ id: 'dock', name: '停机坪', note: '船从这里起飞、返航。路要通到这里才算连上。', coins: 0, alloy: 20, rate: 6, place: 'voyage', perk: (n) => `远征星币 +${n * 2}%` },
	{ id: 'aqua', name: '水族馆', note: '钓到的鱼都住在这里。', coins: 200, alloy: 14, rate: 7, place: 'fishing', perk: (n) => `门票收入 +${n * 5}%` },
	{ id: 'diner', name: '星海餐厅', note: '把钓来的鱼做成菜，招待各个星球的客人。', coins: 300, alloy: 16, rate: 8, place: 'diner', perk: (n) => `菜价 +${n * 4}%` },
	{ id: 'guard', name: '防御中心', note: '虫群要来了，在这里布置炮塔。', coins: 300, alloy: 18, rate: 6, place: 'tower', perk: (n) => `开局能量 +${n * 12}` },
	{ id: 'forge', name: '合金工厂', note: 'AI 每交一件真任务，带回的材料在这里多炼出几块合金。', coins: 400, alloy: 20, rate: 6, room: 'forge', perk: (n) => `每件真任务多得 ${n} 块合金` },
	{ id: 'yard', name: '造船厂', note: '自己拼一艘船，试飞、对战，再开去远征。', coins: 450, alloy: 22, rate: 7, place: 'shipyard', perk: (n) => `零件便宜 ${n * 4}%` },
	{ id: 'dorm', name: '驾驶员宿舍', note: '三个人下班回来住的地方，可以送东西、摆家具。', coins: 350, alloy: 16, rate: 6, room: 'dorm', perk: (n) => `摆得下 ${n + 2} 件家具` },
	{ id: 'scope', name: '观星台', note: '每晚看一次星星，认出星座。', coins: 380, alloy: 18, rate: 6, room: 'scope', perk: (n) => `每天能看 ${1 + Math.floor(n / 2)} 次` },
	{ id: 'cargo', name: '货运中心', note: '真的定时任务每跑一次，就送出一船货。', coins: 420, alloy: 20, rate: 8, place: 'cargo', perk: (n) => `货仓 +${n * 10}%` },
	{ id: 'arena', name: '训练场', note: '挑人、站位、升星，带一支小队打擂台。', coins: 380, alloy: 18, rate: 7, place: 'squad', perk: (n) => `演武奖金 +${n * 5}%` },
	{ id: 'lab', name: '灵感工坊', note: '把人物、场景、画风和光影炼成一张新配方。', coins: 380, alloy: 18, rate: 7, place: 'alchemy', perk: (n) => `每天多送 ${n} 张卡` }
];
export const buildingOf = (id: string) => buildings.find((b) => b.id === id);
export const upCost = (b: Building, level: number) =>
	level === 0 ? { coins: b.coins, alloy: 0 } : { coins: Math.round((300 + b.coins * 0.6) * Math.pow(level, 1.55)), alloy: b.alloy * level };

export interface Decor {
	id: string;
	name: string;
	coins: number;
	/** how much nicer it makes the buildings around it, in percent */
	charm: number;
	/** glows at night */
	light?: string;
}
/** Pictures: static/port/deco-<id>.webp */
export const decors: Decor[] = [
	{ id: 'tulip', name: '郁金香', coins: 50, charm: 2 },
	{ id: 'tree', name: '玻璃罩树', coins: 60, charm: 2 },
	{ id: 'crates', name: '货箱堆', coins: 70, charm: 2 },
	{ id: 'lamp', name: '星星路灯', coins: 80, charm: 3, light: '#ffd873' },
	{ id: 'bench', name: '猫咪长椅', coins: 90, charm: 3 },
	{ id: 'sakura', name: '樱花树', coins: 130, charm: 4 },
	{ id: 'dish', name: '信号天线', coins: 240, charm: 5 },
	{ id: 'fountain', name: '星光喷泉', coins: 280, charm: 6, light: '#8fe9ff' },
	{ id: 'crystal', name: '紫水晶', coins: 300, charm: 6, light: '#c79bff' },
	{ id: 'snack', name: '小吃车', coins: 320, charm: 7, light: '#ffc38a' },
	{ id: 'holo', name: '全息星球', coins: 420, charm: 8, light: '#8fd0ff' },
	{ id: 'robot', name: '清洁机器人', coins: 450, charm: 8 },
	{ id: 'arch', name: '彩虹拱门', coins: 520, charm: 9 },
	{ id: 'balloon', name: '热气球', coins: 680, charm: 11 },
	{ id: 'star', name: '金星雕像', coins: 850, charm: 13, light: '#ffe28a' },
	{ id: 'wheel', name: '小摩天轮', coins: 1500, charm: 18, light: '#ffb3d1' }
];
export const decorOf = (id: string) => decors.find((d) => d.id === id);
export const ROAD_COINS = 6;
export const ROADS_FREE = 14;

export const sizes = [8, 10, 12, 14];
export const landCost = [0, 900, 2600, 6500];
export const sizeOf = (save: OrbitSave) => sizes[Math.min(sizes.length - 1, num(save, 'base.land'))];

export interface Item {
	kind: string;
	x: number;
	y: number;
}
export const spanOf = (kind: string) => (buildingOf(kind) ? 2 : 1);
export const levelOf = (save: OrbitSave, id: string) => (id === 'dock' ? Math.max(1, num(save, 'lv.dock')) : num(save, `lv.${id}`));
/** how many of a decoration are owned, wherever they are */
export const ownedOf = (save: OrbitSave, kind: string) => (kind === 'road' ? ROADS_FREE : 0) + num(save, `deco.${kind}`);

export const START: Item[] = [
	{ kind: 'dock', x: 3, y: 3 },
	...[5, 6, 7].map((x) => ({ kind: 'road', x, y: 4 })),
	...[5, 6, 7].map((y) => ({ kind: 'road', x: 4, y }))
];

export const cellsOf = (item: Item) => {
	const n = spanOf(item.kind);
	return Array.from({ length: n * n }, (_, i) => ({ x: item.x + (i % n), y: item.y + Math.floor(i / n) }));
};
export const cellKey = (x: number, y: number) => y * 32 + x;
export function gridOf(items: Item[]): Map<number, Item> {
	const grid = new Map<number, Item>();
	for (const item of items) for (const c of cellsOf(item)) grid.set(cellKey(c.x, c.y), item);
	return grid;
}
export function fits(items: Item[], item: Item, size: number): boolean {
	const n = spanOf(item.kind);
	if (item.x < 0 || item.y < 0 || item.x + n > size || item.y + n > size) return false;
	const grid = gridOf(items);
	return cellsOf(item).every((c) => !grid.has(cellKey(c.x, c.y)));
}

export const writeLayout = (items: Item[]) => items.map((i) => `${i.kind}@${i.x}.${i.y}`).join(' ');

/** What the save says, less what it cannot be: unknown, overlapping, off the land, never bought. */
export function readLayout(save: OrbitSave): Item[] {
	const text = docOf(save, 'base');
	const size = sizeOf(save);
	const used: Record<string, number> = {};
	const out: Item[] = [];
	const wanted = text
		? text.split(' ').map((token) => {
				const [, kind = '', x = '', y = ''] = /^([a-z]+)@(\d+)\.(\d+)$/.exec(token) ?? [];
				return { kind, x: Number(x), y: Number(y) };
			})
		: START;
	for (const item of wanted) {
		const most = buildingOf(item.kind) ? (levelOf(save, item.kind) > 0 ? 1 : 0) : ownedOf(save, item.kind);
		if ((used[item.kind] ?? 0) >= most || !fits(out, item, size)) continue;
		used[item.kind] = (used[item.kind] ?? 0) + 1;
		out.push(item);
	}
	// the dock cannot be put away: ships would have nowhere to land
	if (!used.dock) {
		const spot = freeSpot(out, 'dock', size);
		if (spot) out.push(spot);
	}
	return out;
}

export function freeSpot(items: Item[], kind: string, size: number): Item | null {
	const mid = (size - spanOf(kind)) / 2;
	const all: Item[] = [];
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (fits(items, { kind, x, y }, size)) all.push({ kind, x, y });
	return all.sort((a, b) => Math.hypot(a.x - mid, a.y - mid) - Math.hypot(b.x - mid, b.y - mid))[0] ?? null;
}

export const placedOf = (items: Item[], kind: string) => items.filter((i) => i.kind === kind).length;
export const storedOf = (save: OrbitSave, items: Item[], kind: string) =>
	buildingOf(kind) ? (levelOf(save, kind) > 0 && !placedOf(items, kind) ? 1 : 0) : Math.max(0, ownedOf(save, kind) - placedOf(items, kind));

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Buildings a road leads to from the dock. */
export function linkedOf(items: Item[]): Set<string> {
	const grid = gridOf(items);
	const dock = items.find((i) => i.kind === 'dock');
	const met = new Set<string>(dock ? ['dock'] : []);
	const seen = new Set<number>();
	const queue = dock ? cellsOf(dock) : [];
	while (queue.length) {
		const c = queue.pop()!;
		for (const [dx, dy] of SIDES) {
			const key = cellKey(c.x + dx, c.y + dy);
			if (c.x + dx < 0 || c.y + dy < 0 || seen.has(key)) continue;
			const item = grid.get(key);
			if (!item) continue;
			if (item.kind === 'road') {
				seen.add(key);
				queue.push({ x: c.x + dx, y: c.y + dy });
			} else if (buildingOf(item.kind)) met.add(item.kind);
		}
	}
	return met;
}

export const CHARM_REACH = 2;
export const CHARM_MOST = 120;
export const LINK_BONUS = 25;

/** The charm around a building: a second one of the same kind counts half, a third a quarter… */
export function charmAt(items: Item[], home: Item): number {
	const seen: Record<string, number> = {};
	let sum = 0;
	for (const item of items) {
		const d = decorOf(item.kind);
		if (!d) continue;
		const near = item.x >= home.x - CHARM_REACH && item.x <= home.x + 1 + CHARM_REACH && item.y >= home.y - CHARM_REACH && item.y <= home.y + 1 + CHARM_REACH;
		if (!near) continue;
		sum += d.charm / 2 ** (seen[d.id] ?? 0);
		seen[d.id] = (seen[d.id] ?? 0) + 1;
	}
	return Math.min(CHARM_MOST, Math.round(sum));
}

export interface Income {
	/** coins an hour, all together */
	rate: number;
	by: Record<string, { rate: number; charm: number; linked: boolean }>;
	linked: Set<string>;
}
export const shiftBonus = (fleet: Fleet) => Math.min(40, (fleet.today[0] + fleet.today[1] + fleet.today[2]) * 2);

export function incomeOf(save: OrbitSave, items: Item[], fleet: Fleet): Income {
	const linked = linkedOf(items);
	const by: Income['by'] = {};
	let rate = 0;
	for (const item of items) {
		const b = buildingOf(item.kind);
		if (!b) continue;
		const charm = charmAt(items, item);
		const on = linked.has(b.id);
		const own = b.rate * levelOf(save, b.id) * (1 + (charm + (on ? LINK_BONUS : 0) + shiftBonus(fleet)) / 100);
		by[b.id] = { rate: own, charm, linked: on };
		rate += own;
	}
	return { rate, by, linked };
}
export const SAFE_HOURS = 12;
export const waitingOf = (save: OrbitSave, rate: number, now = Date.now()) => {
	const since = num(save, 'base.at');
	return since ? Math.floor(rate * Math.min(SAFE_HOURS, Math.max(0, (now / 1000 - since) / 3600))) : 0;
};

export function takeIncome(s: OrbitSave, coins: number) {
	atLeast(s, 'base.at', Math.floor(Date.now() / 1000));
	earn(s, coins);
	addToday(s, 'base');
}

/** The foundry: real tasks finished since it was last emptied, at most a day's worth. */
export const FORGE_TASKS = 40;
export function forgeOf(save: OrbitSave, voyages: RunnerVoyage[]): { tasks: number; alloy: number } {
	const level = levelOf(save, 'forge');
	const since = num(save, 'forge.at');
	if (!level || !since) return { tasks: 0, alloy: 0 };
	const tasks = Math.min(FORGE_TASKS, voyages.filter((v) => v.at > since + 0.01 && pilotOf(v.agent) >= 0).length);
	return { tasks, alloy: tasks * level };
}
/** To be used inside `change`. */
export function takeForge(s: OrbitSave, voyages: RunnerVoyage[]) {
	const { alloy } = forgeOf(s, voyages);
	if (!alloy) return;
	atLeast(s, 'forge.at', Math.max(...voyages.map((v) => v.at)));
	add(s, 'alloy.in', alloy);
}

// ---- the port as a whole ----
export const portLevel = (save: OrbitSave) => buildings.reduce((sum, b) => sum + levelOf(save, b.id), 0);
export const milestones = [
	{ at: 3, coins: 200, candy: 1, title: '小码头' },
	{ at: 7, coins: 400, candy: 1, title: '补给站' },
	{ at: 12, coins: 700, candy: 2, title: '中转港' },
	{ at: 20, coins: 1200, candy: 2, title: '星际港' },
	{ at: 32, coins: 2000, candy: 3, title: '银河枢纽' },
	{ at: 48, coins: 3500, candy: 5, title: '群星之都' },
	{ at: 66, coins: 6000, candy: 8, title: '不夜星城' }
];
/** Those reached whose prize was not fetched. */
export const goalsWaiting = (save: OrbitSave) => milestones.filter((m) => portLevel(save) >= m.at && !save.own.includes(`port.${m.at}`));
/** To be used inside `change`. */
export function takeGoals(s: OrbitSave, goals: readonly (typeof milestones)[number][]) {
	for (const m of goals) {
		if (s.own.includes(`port.${m.at}`)) continue;
		own(s, `port.${m.at}`);
		earn(s, m.coins);
		add(s, 'candy.in', m.candy);
	}
}
export const portTitle = (level: number) => milestones.filter((m) => level >= m.at).at(-1)?.title ?? '一片空甲板';

// ---- the dormitory ----
/** Pictures: static/port/room-<id>.webp. Where each stands in the room, in percent of it. */
export const furniture = [
	{ id: 'rug', name: '月亮地毯', coins: 220, x: 50, y: 92, w: 34 },
	{ id: 'bed', name: '星星软床', coins: 260, x: 17, y: 88, w: 27 },
	{ id: 'desk', name: '工作台', coins: 300, x: 82, y: 82, w: 23 },
	{ id: 'shelf', name: '大书架', coins: 340, x: 68, y: 70, w: 14 },
	{ id: 'plant', name: '龟背竹', coins: 180, x: 94, y: 95, w: 13 },
	{ id: 'cat', name: '猫爬架', coins: 420, x: 33, y: 72, w: 14 },
	{ id: 'moon', name: '月牙灯', coins: 280, x: 5, y: 76, w: 10 },
	{ id: 'bag', name: '懒人沙发', coins: 240, x: 34, y: 98, w: 19 },
	{ id: 'tank', name: '小鱼缸', coins: 520, x: 66, y: 97, w: 18 }
];
export const HEARTS = [0, 3, 8, 16, 28];
export const heartsOf = (save: OrbitSave, who: number) => HEARTS.filter((n) => num(save, `heart.${who}`) >= n).length - 1;
export const secrets: string[][] = [
	['那本书的第一页，写的是你第一次让我写的东西。', '说真的，我更喜欢你把话说一半，我能多想一会儿。', '夜里我会把当天的航线重抄一遍，不是怕忘，是舍不得。', '你要是哪天不来了，灯我也会一直开着。'],
	['左边的角比右边长两毫米，你是第一个听到这件事的人。', '修东西的时候别叫我，修好了我会来找你。', '我留了一套你的工具，标签上写的是你的名字。', '翅膀飞不起来，但是可以给你挡一下风。'],
	['一只眼睛看近的，一只眼睛看远的，看你要用两只！', '我藏了七颗星糖，位置只告诉你：你猜。', '最远的那片海我去过，回来是因为想讲给你听。', '下次出发不许只派他俩，要带上我！']
];

// ---- the observatory ----
export const constellations = [
	{ id: 'needle', name: '补丁针', line: '夜里缝东西的人留下的。', dots: [[10, 80], [30, 60], [50, 40], [72, 22], [84, 34], [70, 46]] },
	{ id: 'cup', name: '凉掉的咖啡', line: '写着写着就忘了喝。', dots: [[20, 30], [24, 70], [60, 72], [66, 30], [82, 40], [78, 58], [64, 60]] },
	{ id: 'cat', name: '键盘上的猫', line: '它按下的那一行，后来成了最好的一行。', dots: [[14, 74], [26, 44], [22, 24], [40, 36], [58, 36], [74, 22], [72, 46], [84, 74]] },
	{ id: 'key', name: '备用钥匙', line: '永远在你找第三遍的地方。', dots: [[20, 50], [34, 32], [48, 48], [34, 64], [20, 50], [48, 48], [84, 48], [84, 64]] },
	{ id: 'fork', name: '分岔路', line: '两边都有人走，后来又合到一起。', dots: [[14, 84], [40, 54], [34, 22], [40, 54], [70, 48], [86, 20]] },
	{ id: 'boat', name: '纸船', line: '写着愿望的那一面朝里折。', dots: [[12, 54], [34, 78], [70, 78], [88, 54], [50, 54], [50, 20], [30, 50]] },
	{ id: 'bug', name: '最后一只虫', line: '抓住它的那天，大家都睡得很好。', dots: [[50, 18], [32, 36], [18, 30], [32, 36], [34, 62], [50, 80], [66, 62], [68, 36], [82, 30]] },
	{ id: 'crown', name: '第一名', line: '没有人见过，但人人都说见过。', dots: [[14, 72], [18, 30], [36, 52], [50, 20], [64, 52], [82, 30], [86, 72], [14, 72]] },
	{ id: 'whale', name: '远航鲸', line: '每十二年游回来一次，今年就是。', dots: [[10, 44], [30, 28], [58, 30], [76, 48], [90, 32], [92, 58], [76, 56], [48, 72], [22, 64], [10, 44]] },
	{ id: 'letter', name: '没寄出的信', line: '收信人那栏，写的是你。', dots: [[14, 28], [86, 28], [86, 72], [14, 72], [14, 28], [50, 54], [86, 28]] },
	{ id: 'stairs', name: '向上的台阶', line: '数到第九级就到了。', dots: [[12, 82], [30, 82], [30, 62], [50, 62], [50, 42], [70, 42], [70, 22], [88, 22]] },
	{ id: 'heart', name: '心跳', line: '看久了，会觉得它也在看你。', dots: [[50, 82], [18, 46], [24, 24], [42, 24], [50, 40], [58, 24], [76, 24], [82, 46], [50, 82]] }
];
/** stars of a constellation to catch before it is whole */
export const STARS_NEED = 3;
