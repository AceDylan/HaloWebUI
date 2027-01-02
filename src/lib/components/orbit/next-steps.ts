/** 现在最划算: what to do next in 星港建设, and what it brings an hour. Nothing here is guessed: each step
 * is tried on a copy and the income reckoned with the one rule there is (incomeOf). No DOM here. */
import type { CityRows, OrbitSave } from '$lib/apis/hermes';
import { arranged, type Building, buildingOf, buildings, decors, groundOf, incomeOf, type Item, levelOf, LEVEL_MAX, missingRoads, placedOf, popOf, ROAD_COINS, storedOf, upCost } from './base-data';
import { CITY_X } from './ground';
import type { Fleet } from './orbit';
import { coinsOf, num } from './save';
import { bookKinds, didKey } from './wishes';

export type NextStep = { title: string; note: string; gain: number; go: string } & (
	| { id: 'road'; items: Item[]; buy: number }
	| { id: 'store'; items: Item[] }
	| { id: 'raise'; building: Building }
	| { id: 'play' }
);

export interface StepFacts {
	save: OrbitSave;
	items: Item[];
	fleet: Fleet;
	city: CityRows | null;
	alloy: number;
}

export function nextSteps({ save, items, fleet, city, alloy }: StepFacts): NextStep[] {
	const ground = groundOf(save);
	const now = incomeOf(save, items, fleet, city);
	const gainOf = (next: Item[], s = save) => Math.round(incomeOf(s, next, fleet, city).rate - now.rate);
	const coins = coinsOf(save);
	const out: NextStep[] = [];

	const roads = missingRoads(items, ground);
	const buy = Math.max(0, roads.length - storedOf(save, items, 'road'));
	if (roads.length && buy * ROAD_COINS <= coins) {
		const next = [...items, ...roads];
		const met = [...incomeOf(save, next, fleet, city).linked].filter((id) => buildingOf(id) && !now.linked.has(id)).length;
		out.push({ id: 'road', title: `补 ${roads.length} 格路，接通 ${met} 座建筑`, note: buy ? `要买 ${buy} 块，${buy * ROAD_COINS} 星币` : '用仓库里的路，不花钱', gain: gainOf(next), go: '接通', items: next, buy });
	}

	// the city if there is one: the deck was laid out by hand
	const stored = decors.flatMap((d) => Array<string>(storedOf(save, items, d.id)).fill(d.id));
	if (stored.length) {
		const next = arranged(items, stored, ground, (x) => x >= CITY_X === !!city);
		const put = next.length - items.length;
		const gain = gainOf(next);
		if (put && gain > 0) {
			const more = popOf(next) - popOf(items);
			out.push({ id: 'store', title: `仓库里 ${stored.length} 件，摆 ${put} 件${city ? '进城区' : '上甲板'}`, note: more ? `住进 ${more} 人，不满意能撤销` : '不满意能撤销', gain, go: '帮我摆', items: next });
		}
	}

	const raises = buildings.flatMap((building) => {
		const level = levelOf(save, building.id);
		if (!level || level >= LEVEL_MAX || !placedOf(items, building.id)) return [];
		const cost = upCost(building, level);
		if (cost.coins > coins || cost.alloy > alloy) return [];
		const gain = gainOf(items, { ...save, n: { ...save.n, [`lv.${building.id}`]: level + 1 } });
		return gain > 0 ? [{ building, cost, level, gain }] : [];
	});
	const best = raises.sort((a, b) => b.gain / b.cost.coins - a.gain / a.cost.coins)[0];
	if (best) out.push({ id: 'raise', title: `${best.building.name}升到 ${best.level + 1} 级`, note: `${best.cost.coins} 星币${best.cost.alloy ? `、${best.cost.alloy} 合金` : ''}，眼下回本最快`, gain: best.gain, go: '升级', building: best.building });

	const there = new Set(items.map((i) => i.kind));
	const fresh = bookKinds.filter((kind) => (kind.startsWith('city-') ? !!city : there.has(kind)) && !num(save, didKey(kind))).length;
	if (fresh) out.push({ id: 'play', title: `${fresh} 样摆着还没人玩过`, note: '叫大家各去一样，头一次有星币', gain: 0, go: '都去玩' });
	return out;
}
