/** 星港主题街区组合: rewards thoughtful urban planning across the deck and 数字城区 by granting
 * bounded hourly income bonuses + one-time discovery prizes when themed buildings/decorations
 * stand within COMBO_REACH cells of each other. Pure (no DOM), uses only existing art & items. */
import type { OrbitSave } from '$lib/apis/hermes';
import { LOT_AT, originOf, type Ground } from './ground';
import { earn, own } from './save';

export interface PlacedItem {
	kind: string;
	x: number;
	y: number;
}

export const COMBO_REACH = 2;
export const COMBO_BONUS_CAP = 40;

const BUILDING_IDS = new Set(['dock', 'aqua', 'diner', 'guard', 'forge', 'yard', 'dorm', 'scope', 'cargo', 'arena', 'lab']);

interface Box {
	kind: string;
	x0: number;
	y0: number;
	x1: number;
	y1: number;
}

export interface DistrictCombo {
	id: string;
	name: string;
	art: string;
	/** hourly income bonus percent */
	pct: number;
	/** one-time discovery coins */
	coins: number;
	hint: string;
	/** Either pair(anchors, mates, needMates) or distinct(pool, needDistinct) */
	anchors?: readonly string[];
	mates?: readonly string[];
	need?: number;
	distinctPool?: readonly string[];
}

export const DISTRICT_COMBOS: readonly DistrictCombo[] = [
	{
		id: 'nightmarket',
		name: '星光夜市街',
		art: 'deco-snack',
		pct: 8,
		coins: 180,
		hint: '星海餐厅旁摆小吃车、热狗车或冰淇淋屋',
		anchors: ['diner'],
		mates: ['snack', 'cart', 'icecream'],
		need: 1
	},
	{
		id: 'carnival',
		name: '星光游乐园',
		art: 'deco-wheel',
		pct: 10,
		coins: 260,
		hint: '摩天轮、秋千、旋转木马、街机厅或摇摇火箭任两种相邻',
		distinctPool: ['wheel', 'swing', 'carousel', 'ferris', 'arcade', 'rocketride'],
		need: 2
	},
	{
		id: 'reading',
		name: '静谧书香角',
		art: 'deco-books',
		pct: 8,
		coins: 180,
		hint: '宿舍或图书馆旁摆书本塔、长椅、路灯或樱花树任两件',
		anchors: ['dorm', 'city-library'],
		mates: ['books', 'bench', 'lamp', 'sakura'],
		need: 2
	},
	{
		id: 'stargaze',
		name: '星空观象台',
		art: 'deco-telescope',
		pct: 8,
		coins: 200,
		hint: '观星台或雷达站旁摆星象镜、全息星球、紫水晶或灯塔',
		anchors: ['scope', 'city-radar'],
		mates: ['telescope', 'holo', 'crystal', 'lighthouse'],
		need: 1
	},
	{
		id: 'sakurapond',
		name: '樱花水岸',
		art: 'deco-sakura',
		pct: 8,
		coins: 180,
		hint: '水族馆、锦鲤池或喷泉旁摆樱花树、郁金香、玻璃罩树或椰子树任两件',
		anchors: ['aqua', 'pond', 'fountain'],
		mates: ['sakura', 'tulip', 'tree', 'palm'],
		need: 2
	},
	{
		id: 'makerlab',
		name: '极客研发区',
		art: 'deco-robot',
		pct: 8,
		coins: 200,
		hint: '灵感工坊、合金工厂、研究所或能源核心旁摆机器人、天线或火箭雕像',
		anchors: ['lab', 'forge', 'city-lab', 'city-power'],
		mates: ['robot', 'dish', 'rocket'],
		need: 1
	},
	{
		id: 'skyport',
		name: '热气球航站',
		art: 'deco-balloon',
		pct: 8,
		coins: 180,
		hint: '停机坪、货运中心或自由港旁摆热气球、彩虹拱门、货箱堆或灯塔',
		anchors: ['dock', 'cargo', 'city-port'],
		mates: ['balloon', 'arch', 'crates', 'lighthouse'],
		need: 1
	},
	{
		id: 'fairytale',
		name: '童话小镇',
		art: 'deco-cabin',
		pct: 10,
		coins: 240,
		hint: '开荒民居旁摆风车、蘑菇屋、小菜园、蜜蜂小屋或招财猫',
		anchors: ['cabin', 'cottage', 'villa', 'clock', 'castle', 'sky'],
		mates: ['windmill', 'mushroom', 'patch', 'beehive', 'cat'],
		need: 1
	}
];

function boxesOf(items: readonly PlacedItem[], ground: Ground | null, hasCity: boolean): Box[] {
	const out: Box[] = [];
	for (const item of items) {
		if (item.kind === 'road') continue;
		const span = BUILDING_IDS.has(item.kind) ? 2 : 1;
		out.push({ kind: item.kind, x0: item.x, y0: item.y, x1: item.x + span - 1, y1: item.y + span - 1 });
	}
	if (hasCity && ground) {
		for (const [block, lot] of Object.entries(LOT_AT)) {
			if (!ground.land.has(block)) continue;
			const o = originOf(block);
			out.push({ kind: `city-${lot}`, x0: o.x, y0: o.y, x1: o.x + 2, y1: o.y + 2 });
		}
	}
	return out;
}

/** Chebyshev gap between two grid footprints (0 when touching edge/corner, <= COMBO_REACH when near). */
function gap(a: Box, b: Box): number {
	const dx = Math.max(0, a.x0 - b.x1 - 1, b.x0 - a.x1 - 1);
	const dy = Math.max(0, a.y0 - b.y1 - 1, b.y0 - a.y1 - 1);
	return Math.max(dx, dy);
}

function isComboActive(combo: DistrictCombo, boxes: readonly Box[]): boolean {
	if (combo.distinctPool) {
		const pool = boxes.filter((b) => combo.distinctPool!.includes(b.kind));
		for (const a of pool) {
			const nearKinds = new Set<string>([a.kind]);
			for (const b of pool) {
				if (b !== a && gap(a, b) <= COMBO_REACH) nearKinds.add(b.kind);
			}
			if (nearKinds.size >= (combo.need ?? 2)) return true;
		}
		return false;
	}
	const anchors = boxes.filter((b) => combo.anchors?.includes(b.kind));
	const mates = boxes.filter((b) => combo.mates?.includes(b.kind));
	if (!anchors.length || !mates.length) return false;
	for (const a of anchors) {
		let count = 0;
		for (const m of mates) {
			if (m !== a && gap(a, m) <= COMBO_REACH) count++;
		}
		if (count >= (combo.need ?? 1)) return true;
	}
	return false;
}

export interface DistrictComboState extends DistrictCombo {
	active: boolean;
	claimed: boolean;
}

export function combosOf(
	save: OrbitSave | null,
	items: readonly PlacedItem[],
	ground: Ground | null,
	hasCity: boolean
): DistrictComboState[] {
	const boxes = boxesOf(items, ground, hasCity);
	return DISTRICT_COMBOS.map((combo) => ({
		...combo,
		active: isComboActive(combo, boxes),
		claimed: Boolean(save?.own.includes(`combo.${combo.id}`))
	}));
}

export function comboBonusOf(
	items: readonly PlacedItem[],
	ground: Ground | null,
	hasCity: boolean
): { pct: number; active: DistrictCombo[] } {
	const boxes = boxesOf(items, ground, hasCity);
	const active = DISTRICT_COMBOS.filter((c) => isComboActive(c, boxes));
	const pct = Math.min(COMBO_BONUS_CAP, active.reduce((sum, c) => sum + c.pct, 0));
	return { pct, active };
}

export function combosWaiting(
	save: OrbitSave,
	items: readonly PlacedItem[],
	ground: Ground | null,
	hasCity: boolean
): DistrictCombo[] {
	return combosOf(save, items, ground, hasCity).filter((c) => c.active && !c.claimed);
}

/** To be used inside `change`: claims one-time discovery coins for newly formed districts. */
export function claimCombos(s: OrbitSave, list: readonly DistrictCombo[]): number {
	let total = 0;
	for (const c of list) {
		const key = `combo.${c.id}`;
		if (s.own.includes(key)) continue;
		own(s, key);
		total += c.coins;
	}
	if (total) earn(s, total);
	return total;
}
