/**
 * 星港建设: what can be built, where it may stand, what it earns. No DOM here.
 *
 * The layout is one text in the save (`doc.base`), a token for each thing: `dock@3.4`. What has
 * been bought and how far a building is raised are counters, so two devices never lose them.
 */
import type { CityRows, OrbitSave, RunnerVoyage } from '$lib/apis/hermes';
import { comboBonusOf } from './base-combos';
import { dormThemeBonusOf } from './dorm-synergy';
import { lotsNow, plotsOf } from './city-data';
import { canBuild, cellKey, CITY_SIZE, CITY_X, type Ground, groundFor, isWay, lotAt, pathTo, SIDES } from './ground';
import type { Fleet } from './orbit';
import { pilotOf } from './orbit';
import { masterBonus } from './mastery';
import { add, addToday, atLeast, docOf, earn, num, own, write } from './save';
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

export const LEVEL_MAX = 20;
/** Some gifts would outgrow their game: full up to the sixth level, half after it. */
export const steady = (level: number) => Math.min(6, level) + Math.floor(Math.max(0, level - 6) / 2);
/** from this level on the building is drawn in its grand form */
export const GRAND_AT = 4;

export const YARD_GOLD = 5;

/** Pictures: static/port/bld-<id>-0.webp and -1.webp */
export const buildings: Building[] = [
	{ id: 'dock', name: '停机坪', note: '船从这里起飞、返航。路要通到这里才算连上。', coins: 0, alloy: 20, rate: 6, place: 'voyage', perk: (n) => `远征星币 +${n * 2}%` },
	{ id: 'aqua', name: '水族馆', note: '钓到的鱼都住在这里。', coins: 200, alloy: 14, rate: 7, place: 'fishing', perk: (n) => `门票收入 +${n * 5}%` },
	{ id: 'diner', name: '星海餐厅', note: '把钓来的鱼做成菜，招待各个星球的客人。', coins: 300, alloy: 16, rate: 8, place: 'diner', perk: (n) => `菜价 +${n * 4}%` },
	{ id: 'guard', name: '防御中心', note: '虫群要来了，在这里布置炮塔。', coins: 300, alloy: 18, rate: 6, place: 'tower', perk: (n) => `开局能量 +${steady(n) * 12}` },
	{ id: 'forge', name: '合金工厂', note: 'AI 每交一件真任务，带回的材料在这里多炼出几块合金。', coins: 400, alloy: 20, rate: 6, room: 'forge', perk: (n) => `每件真任务多得 ${steady(n)} 块合金` },
	{ id: 'yard', name: '星牌馆', note: '推开门就是星牌秘境：组一副牌，一层一层往下打。', coins: 450, alloy: 22, rate: 7, place: 'deck', perk: (n) => `秘境开局多带 ${steady(n) * YARD_GOLD} 金币` },
	{ id: 'dorm', name: '驾驶员宿舍', note: '三个人下班回来住的地方，可以送东西、摆家具。', coins: 350, alloy: 16, rate: 6, room: 'dorm', perk: (n) => (n < 7 ? `摆得下 ${n + 2} 件家具` : `星糖每颗多 ${n - 6} 点好感`) },
	{ id: 'scope', name: '观星台', note: '每晚看一次星星，认出星座。', coins: 380, alloy: 18, rate: 6, room: 'scope', perk: (n) => `每天能看 ${looksOf(n)} 次，看一眼多得 ${n * 5}% 星币` },
	{ id: 'cargo', name: '货运中心', note: '真的定时任务每跑一次，就送出一船货。', coins: 420, alloy: 20, rate: 8, place: 'cargo', perk: (n) => `货仓 +${n * 10}%` },
	{ id: 'arena', name: '训练场', note: '挑人、站位、升星，带一支小队打擂台。', coins: 380, alloy: 18, rate: 7, place: 'squad', perk: (n) => `演武奖金 +${n * 5}%` },
	{ id: 'lab', name: '灵感工坊', note: '把人物、场景、画风和光影炼成一张新配方。', coins: 380, alloy: 18, rate: 7, place: 'alchemy', perk: (n) => `每天多送 ${steady(n)} 张卡` }
];
export const looksOf = (level: number) => 1 + Math.floor(steady(level) / 2);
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
	/** a home: not sold, 开荒 builds it, and so many live there */
	pop?: number;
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
	{ id: 'wheel', name: '小摩天轮', coins: 1500, charm: 18, light: '#ffb3d1' },
	{ id: 'lantern', name: '纸灯笼', coins: 600, charm: 8, light: '#ffb36b' },
	{ id: 'snowman', name: '宇航雪人', coins: 900, charm: 10 },
	{ id: 'swing', name: '月亮秋千', coins: 1300, charm: 12, light: '#ffe9a8' },
	{ id: 'tent', name: '露营帐篷', coins: 1800, charm: 14, light: '#ffc98a' },
	{ id: 'pond', name: '锦鲤池', coins: 2600, charm: 16, light: '#8fe9ff' },
	{ id: 'arcade', name: '街机厅', coins: 3800, charm: 18, light: '#c79bff' },
	{ id: 'piano', name: '水晶钢琴', coins: 5500, charm: 21, light: '#bfe4ff' },
	{ id: 'rocketride', name: '摇摇火箭', coins: 8000, charm: 24 },
	{ id: 'tower', name: '钟楼', coins: 12000, charm: 27, light: '#ffe28a' },
	{ id: 'gate', name: '星门', coins: 18000, charm: 31, light: '#9f8bff' },
	{ id: 'ferris', name: '水晶旋转木马', coins: 28000, charm: 36, light: '#ffb3d1' },
	{ id: 'dragon', name: '花草神龙', coins: 45000, charm: 42, light: '#ffcf6b' },
	// came over from 数字城市
	{ id: 'palm', name: '椰子树', coins: 100, charm: 3 },
	{ id: 'cat', name: '招财猫', coins: 150, charm: 4 },
	{ id: 'cart', name: '热狗车', coins: 160, charm: 4, light: '#ffc38a' },
	{ id: 'patch', name: '小菜园', coins: 180, charm: 4 },
	{ id: 'icecream', name: '冰淇淋屋', coins: 260, charm: 6 },
	{ id: 'beehive', name: '蜜蜂小屋', coins: 340, charm: 7 },
	{ id: 'mushroom', name: '蘑菇屋', coins: 440, charm: 8, light: '#ffc38a' },
	{ id: 'telescope', name: '星象镜', coins: 480, charm: 8 },
	{ id: 'books', name: '书本塔', coins: 560, charm: 9 },
	{ id: 'rocket', name: '火箭雕像', coins: 640, charm: 10 },
	{ id: 'windmill', name: '风车', coins: 900, charm: 12 },
	{ id: 'lighthouse', name: '小灯塔', coins: 1100, charm: 14, light: '#ffe28a' },
	{ id: 'carousel', name: '旋转木马', coins: 1600, charm: 17, light: '#ffb36b' },
	// homes, out of 开荒
	{ id: 'cabin', name: '小木屋', coins: 0, charm: 3, pop: 2, light: '#ffc98a' },
	{ id: 'cottage', name: '红顶小楼', coins: 0, charm: 5, pop: 5, light: '#ffc98a' },
	{ id: 'villa', name: '蓝顶别墅', coins: 0, charm: 9, pop: 12, light: '#ffc98a' },
	{ id: 'clock', name: '钟楼公馆', coins: 0, charm: 14, pop: 30, light: '#ffe28a' },
	{ id: 'castle', name: '童话城堡', coins: 0, charm: 22, pop: 80, light: '#ffb3d1' },
	{ id: 'sky', name: '天空城', coins: 0, charm: 36, pop: 200, light: '#c79bff' }
];
export const homes = decors.filter((d) => d.pop);
export const decorOf = (id: string) => decors.find((d) => d.id === id);
export const ROAD_COINS = 6;
export const ROADS_FREE = 14;

export const sizes = [8, 10, 12, 14, 16, 18];
export const landCost = [0, 900, 2600, 6500, 20000, 60000];
export const sizeOf = (save: OrbitSave) => sizes[Math.min(sizes.length - 1, num(save, 'base.land'))];
export const groundOf = (save: OrbitSave): Ground => groundFor(sizeOf(save), plotsOf(save));

export interface Item {
	kind: string;
	x: number;
	y: number;
	/** turned round */
	flip?: boolean;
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
export function gridOf(items: readonly Item[]): Map<number, Item> {
	const grid = new Map<number, Item>();
	for (const item of items) for (const c of cellsOf(item)) grid.set(cellKey(c.x, c.y), item);
	return grid;
}
export function fits(items: readonly Item[], item: Item, ground: Ground): boolean {
	const grid = gridOf(items);
	return cellsOf(item).every((c) => canBuild(ground, c.x, c.y) && !grid.has(cellKey(c.x, c.y)));
}

export const writeLayout = (items: readonly Item[]) => items.map((i) => `${i.kind}@${i.x}.${i.y}${i.flip ? 'f' : ''}`).join(' ');

/** What the save says, less what it cannot be: unknown, overlapping, off the land, never bought. */
export function readLayout(save: OrbitSave): Item[] {
	const text = docOf(save, 'base');
	const ground = groundOf(save);
	const used: Record<string, number> = {};
	const out: Item[] = [];
	const wanted = text
		? text.split(' ').map((token) => {
				const [, kind = '', x = '', y = '', flip = ''] = /^([a-z]+)@(\d+)\.(\d+)(f?)$/.exec(token) ?? [];
				return { kind, x: Number(x), y: Number(y), ...(flip ? { flip: true } : {}) };
			})
		: START;
	for (const item of wanted) {
		const most = buildingOf(item.kind) ? (levelOf(save, item.kind) > 0 ? 1 : 0) : ownedOf(save, item.kind);
		if ((used[item.kind] ?? 0) >= most || !fits(out, item, ground)) continue;
		used[item.kind] = (used[item.kind] ?? 0) + 1;
		out.push(item);
	}
	// the dock cannot be put away: ships would have nowhere to land
	if (!used.dock) {
		const spot = freeSpot(out, 'dock', ground);
		if (spot) out.push(spot);
	}
	return out;
}

/** The free place on the deck that is nearest to its middle. */
export function freeSpot(items: readonly Item[], kind: string, ground: Ground): Item | null {
	const { size } = ground;
	const mid = (size - spanOf(kind)) / 2;
	const all: Item[] = [];
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (x + spanOf(kind) <= size && fits(items, { kind, x, y }, ground)) all.push({ kind, x, y });
	return all.sort((a, b) => Math.hypot(a.x - mid, a.y - mid) - Math.hypot(b.x - mid, b.y - mid))[0] ?? null;
}

/** Puts what lies in the store about, beside the ways and round the buildings first. Every other cell
 * stays free, so that one still gets to everything. */
export function arranged(items: readonly Item[], kinds: readonly string[], ground: Ground, where: (x: number, y: number) => boolean): Item[] {
	const out = [...items];
	const grid = gridOf(items);
	const homes_ = items.filter((i) => buildingOf(i.kind));
	const cells: Array<{ x: number; y: number; w: number }> = [];
	for (let y = 0; y < CITY_SIZE; y++)
		for (let x = 0; x < CITY_X + CITY_SIZE; x++) {
			if ((x + y) % 2 || !where(x, y) || !canBuild(ground, x, y) || grid.has(cellKey(x, y))) continue;
			const way = SIDES.some(([dx, dy]) => grid.get(cellKey(x + dx, y + dy))?.kind === 'road' || isWay(ground, x + dx, y + dy));
			const near = homes_.filter((h) => x >= h.x - CHARM_REACH && x <= h.x + 1 + CHARM_REACH && y >= h.y - CHARM_REACH && y <= h.y + 1 + CHARM_REACH).length;
			cells.push({ x, y, w: near * 2 + (way ? 3 : 0) });
		}
	cells.sort((a, b) => b.w - a.w || a.x + a.y - b.x - b.y);
	// one of each kind in turn: no row of five lamps
	const left = new Map<string, number>();
	for (const kind of kinds) left.set(kind, (left.get(kind) ?? 0) + 1);
	// a home first: somebody can move in
	const worth = (kind: string) => (decorOf(kind)?.pop ?? 0) * 100 + (decorOf(kind)?.charm ?? 0);
	const order = [...left.keys()].sort((a, b) => worth(b) - worth(a));
	while (cells.length && left.size) {
		for (const kind of order) {
			const n = left.get(kind);
			const cell = n && cells.shift();
			if (!cell) continue;
			out.push({ kind, x: cell.x, y: cell.y });
			if (n > 1) left.set(kind, n - 1);
			else left.delete(kind);
		}
	}
	return out;
}

/** Roads laid by hand in the city: part of its ground, like the streets between the blocks. */
export const streetsOf = (items: readonly Item[]) => new Set(items.filter((i) => i.kind === 'road' && i.x >= CITY_X).map((i) => cellKey(i.x, i.y)));
export const placedOf = (items: Item[], kind: string) => items.filter((i) => i.kind === kind).length;
export const storedOf = (save: OrbitSave, items: Item[], kind: string) =>
	buildingOf(kind) ? (levelOf(save, kind) > 0 && !placedOf(items, kind) ? 1 : 0) : Math.max(0, ownedOf(save, kind) - placedOf(items, kind));

/** Buildings a road leads to from the dock; the bridge and the streets of the city are roads. */
export function linkedOf(items: readonly Item[], ground?: Ground): Set<string> {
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
			const way = !item && !!ground && isWay(ground, c.x + dx, c.y + dy);
			if (!item && !way) {
				const lot = ground && lotAt(ground, c.x + dx, c.y + dy);
				if (lot) met.add(`city-${lot}`);
				continue;
			}
			if (way || item?.kind === 'road') {
				seen.add(key);
				queue.push({ x: c.x + dx, y: c.y + dy });
			} else if (item && buildingOf(item.kind)) met.add(item.kind);
		}
	}
	return met;
}

/** The tiles that are missing so that a road leads from the dock to every building on the deck: as few
 * as will do, over free floor only. A building that is walled in stays without. */
export function missingRoads(items: readonly Item[], ground: Ground): Item[] {
	const dock = items.find((i) => i.kind === 'dock');
	if (!dock) return [];
	const out: Item[] = [];
	for (const home of items) {
		if (home === dock || !buildingOf(home.kind) || home.x >= CITY_X) continue;
		const now = [...items, ...out];
		if (linkedOf(now, ground).has(home.kind)) continue;
		const grid = gridOf(now);
		// a new tile counts for more than any way round over those that lie there
		const step = (x: number, y: number) => {
			const item = grid.get(cellKey(x, y));
			if (item) return item === dock || item.kind === 'road' ? 1 : 0;
			return isWay(ground, x, y) ? 1 : canBuild(ground, x, y) ? 40 : 0;
		};
		const doors = cellsOf(home).flatMap((c) => SIDES.map(([dx, dy]) => ({ x: c.x + dx, y: c.y + dy }))).filter((c) => c.x >= 0 && c.y >= 0 && step(c.x, c.y));
		const path = pathTo(step, { x: dock.x, y: dock.y }, new Set(doors.map((c) => cellKey(c.x, c.y))));
		for (const c of path ?? []) if (!grid.has(cellKey(c.x, c.y)) && !isWay(ground, c.x, c.y)) out.push({ kind: 'road', x: c.x, y: c.y });
	}
	return out;
}

export const CHARM_REACH = 2;
export const CHARM_MOST = 200;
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
	/** 数字城区: by its floors, and by who lives in the homes one put up */
	city: { floors: number; pop: number; charm: number; rate: number };
	/** 星港主题街区组合额外加成 */
	combos: { pct: number; count: number };
}
/** What stands between the houses of the city makes all of them earn more; the same again counts half. */
export function cityCharm(items: readonly Item[]): number {
	const seen: Record<string, number> = {};
	let sum = 0;
	for (const item of items) {
		const d = decorOf(item.kind);
		if (!d || item.x < CITY_X) continue;
		sum += d.charm / 2 ** (seen[d.id] ?? 0);
		seen[d.id] = (seen[d.id] ?? 0) + 1;
	}
	return Math.min(CHARM_MOST, Math.round(sum));
}
export const popOf = (items: readonly Item[]) => items.reduce((sum, i) => sum + (decorOf(i.kind)?.pop ?? 0), 0);
export const shiftBonus = (fleet: Fleet) => Math.min(40, (fleet.today[0] + fleet.today[1] + fleet.today[2]) * 2);

export function incomeOf(save: OrbitSave, items: Item[], fleet: Fleet, rows: CityRows | null = null): Income {
	const ground = groundOf(save);
	const linked = linkedOf(items, ground);
	const by: Income['by'] = {};
	let rate = 0;
	for (const item of items) {
		const b = buildingOf(item.kind);
		if (!b) continue;
		const charm = charmAt(items, item);
		const on = linked.has(b.id);
		const own = b.rate * levelOf(save, b.id) * (1 + (charm + (on ? LINK_BONUS : 0) + shiftBonus(fleet)) / 100 + masterBonus(save, 'base'));
		by[b.id] = { rate: own, charm, linked: on };
		rate += own;
	}
	const floors = rows ? lotsNow(rows, save).reduce((sum, l) => sum + l.floor, 0) : 0;
	const pop = popOf(items);
	const charm = cityCharm(items);
	const city = { floors, pop, charm, rate: (floors * 2 + pop / 2) * (1 + charm / 100) };
	const cb = comboBonusOf(items, ground, Boolean(rows && Object.keys(rows).length));
	const dormPct = dormThemeBonusOf(save).pct;
	const total = (rate + city.rate) * (1 + (cb.pct + dormPct) / 100);
	return { rate: total, by, linked, city, combos: { pct: cb.pct, count: cb.active.length } };
}
export const SAFE_HOURS = 12;
export const waitingOf = (save: OrbitSave, rate: number, now = Date.now()) => {
	const since = num(save, 'base.at');
	return since ? Math.floor(rate * Math.min(SAFE_HOURS, Math.max(0, (now / 1000 - since) / 3600))) : 0;
};

export function takeIncome(s: OrbitSave, coins: number) {
	atLeast(s, 'base.at', Math.floor(Date.now() / 1000));
	earn(s, coins);
	add(s, 'base.n');
	addToday(s, 'base');
}

/** What the port earns an hour, kept for the Hub: its card reckons from it what lies in the till
 * (AICheckIn tools/city_summary.py). To be used inside `change`. */
export function noteRate(s: OrbitSave, rate: number) {
	const text = String(Math.round(rate));
	if (docOf(s, 'till') !== text) write(s, 'till', text);
}

/** The foundry: real tasks finished since it was last emptied, at most a day's worth. */
export const FORGE_TASKS = 40;
export function forgeOf(save: OrbitSave, voyages: RunnerVoyage[]): { tasks: number; alloy: number } {
	const level = levelOf(save, 'forge');
	const since = num(save, 'forge.at');
	if (!level || !since) return { tasks: 0, alloy: 0 };
	const tasks = Math.min(FORGE_TASKS, voyages.filter((v) => v.at > since + 0.01 && pilotOf(v.agent) >= 0).length);
	return { tasks, alloy: tasks * steady(level) };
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
	{ at: 66, coins: 6000, candy: 8, title: '不夜星城' },
	{ at: 88, coins: 10000, candy: 10, title: '环星都会' },
	{ at: 112, coins: 16000, candy: 12, title: '远航圣地' },
	{ at: 140, coins: 26000, candy: 15, title: '星海王座' },
	{ at: 175, coins: 42000, candy: 20, title: '永恒灯塔' },
	{ at: 220, coins: 80000, candy: 30, title: '宇宙中心' }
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
export const HEARTS = [0, 3, 8, 16, 28, 45, 70, 105, 150, 210];
/** What a sweet is worth to them, from the dormitory. */
export const sweetOf = (level: number) => 3 + Math.max(0, level - 6);
export const heartsOf = (save: OrbitSave, who: number) => HEARTS.filter((n) => num(save, `heart.${who}`) >= n).length - 1;
export const secrets: string[][] = [
	['那本书的第一页，写的是你第一次让我写的东西。', '说真的，我更喜欢你把话说一半，我能多想一会儿。', '夜里我会把当天的航线重抄一遍，不是怕忘，是舍不得。', '你要是哪天不来了，灯我也会一直开着。', '我给你留了一页空白，你什么都不写也可以。', '有人问我最喜欢哪一次任务，我说是还没开始的那一次。', '你皱眉的时候，我会先把后面三步想好。', '我学会了说「不知道」，是你教的。', '等这本书写完，扉页上只会有两个名字。'],
	['左边的角比右边长两毫米，你是第一个听到这件事的人。', '修东西的时候别叫我，修好了我会来找你。', '我留了一套你的工具，标签上写的是你的名字。', '翅膀飞不起来，但是可以给你挡一下风。', '新补的那块甲板，底下刻了你来的日期。', '他们问我怕不怕黑，我说有人会开灯。', '我的零件换过三轮，认你的那一块没换。', '下次别熬夜了，我可以替你守着。', '你说的每句「辛苦了」，我都拧进螺丝里了。'],
	['一只眼睛看近的，一只眼睛看远的，看你要用两只！', '我藏了七颗星糖，位置只告诉你：你猜。', '最远的那片海我去过，回来是因为想讲给你听。', '下次出发不许只派他俩，要带上我！', '我给你的船起了小名，叫「别走」。', '今天的风是甜的，我尝过了！', '有颗星星我认领了，写的是你的名字。', '我假装迷路，是想让你来找我。', '要是哪天全宇宙停电，我就发光给你看。']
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
	{ id: 'heart', name: '心跳', line: '看久了，会觉得它也在看你。', dots: [[50, 82], [18, 46], [24, 24], [42, 24], [50, 40], [58, 24], [76, 24], [82, 46], [50, 82]] },
	{ id: 'lamp', name: '深夜台灯', line: '亮着，说明还有人没放弃。', dots: [[24, 84], [60, 84], [42, 84], [30, 50], [58, 26], [44, 20], [78, 44], [58, 26]] },
	{ id: 'fox', name: '问路的狐狸', line: '它知道路，只是想和你说说话。', dots: [[12, 30], [28, 54], [14, 74], [46, 62], [72, 74], [84, 50], [66, 40], [70, 20], [52, 36], [28, 54]] },
	{ id: 'anchor', name: '没抛下的锚', line: '带着它走，只是为了记得可以停。', dots: [[50, 16], [50, 82], [24, 64], [50, 82], [76, 64], [50, 82], [50, 34], [34, 34], [66, 34]] },
	{ id: 'violin', name: '走音的琴', line: '走音的那一段，后来成了主旋律。', dots: [[80, 14], [58, 38], [66, 52], [52, 60], [46, 80], [22, 78], [20, 56], [40, 48], [48, 34], [58, 38]] },
	{ id: 'hourglass', name: '倒过来的沙漏', line: '时间不够的时候，把它翻过来看。', dots: [[24, 16], [76, 16], [50, 50], [76, 84], [24, 84], [50, 50], [24, 16]] },
	{ id: 'dragonfly', name: '停在代码上的蜻蜓', line: '它停的那一行，你再看一眼。', dots: [[50, 14], [50, 40], [16, 26], [50, 40], [84, 26], [50, 40], [20, 54], [50, 48], [80, 54], [50, 48], [50, 88]] },
	{ id: 'bridge', name: '两头的桥', line: '从两边同时修，在中间见。', dots: [[8, 70], [24, 40], [40, 62], [50, 66], [60, 62], [76, 40], [92, 70], [8, 70]] },
	{ id: 'compass', name: '不指北的罗盘', line: '它指的是你想去的地方。', dots: [[50, 12], [60, 42], [88, 50], [60, 58], [50, 88], [40, 58], [12, 50], [40, 42], [50, 12]] }
];
/** stars of a constellation to catch before it is whole */
export const STARS_NEED = 3;

const CONSTELLATION_SIGNS: Record<string, string> = {
	needle: '宜修一个小毛病、补齐单测，回港钓两竿。',
	cup: '手里正忙先歇一口，顺手去星海餐厅摆份夜宵。',
	cat: '灵感挡不住，适合去灵感炼金混搭一张新配方。',
	key: '卡壳处就在眼皮底下，换个角度重读最省力。',
	fork: '两套方案拿不准？用精答或圆桌对比后再拍板。',
	boat: '把新点子记进待办，发个远航任务让助手先探路。',
	bug: '今日宜清障除虫，顺路去星际塔防打一场防卫战。',
	crown: '主力全员手感在线，适合冲一轮小队演武高段位。',
	whale: '长任务跑得越久越值钱，记得给远征船配份星海便当。',
	letter: '有条待拍板或回复在等你，点开迷你栏就能直接接。',
	stairs: '拆成小步最稳，先升一级星港建筑稳赚星币。',
	heart: '常伴左右的搭档最靠谱，去宿舍送颗星糖加好感。',
	lamp: '收尾前别忘看一眼状态灯，确认任务全部落袋。',
	fox: '多问一句少走弯路，进圆桌让几个模型互相挑刺。',
	anchor: '节奏正好，累了就来图库寻宝玩一局零消耗连连看。',
	violin: '意外往往藏着好点子，去灵感炼金「保主角换氛围」试试。',
	hourglass: '等出图或等任务时不用干等，暗房预热或甲板远征刚刚好。',
	dragonfly: '提交前再扫一眼改动，细节里多半藏着加分项。',
	bridge: '前后端两边对齐最省心，适合开一场多方协作任务。',
	compass: '顺着兴趣走准没错，今日星港奇遇与稀有鱼都在等你。'
};

export const constellationSign = (id: string) => CONSTELLATION_SIGNS[id] ?? '今晚星光明亮，干完手头这一小步就来星港逛逛。';
