/**
 * 水族馆生态主题展缸加成与今日招牌鱼打卡。
 * 纯函数与数据表（无 DOM），完全复用 `fishing-data.ts` 既有 72 种鱼与美术。
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { dayKey, hash, seeded } from './rand';
import { addToday, earn, num, today } from './save';

export interface TankExhibit {
	id: string;
	name: string;
	note: string;
	fish: string[];
	openAt: number;
	openPct: number;
	goldPct: number;
}

export const TANK_EXHIBITS: readonly TankExhibit[] = [
	{
		id: 'cosmos',
		name: '星河奇观馆',
		note: '来自星光与星云水域的代表住客',
		fish: ['bluefin', 'cometshrimp', 'miniufo', 'nebulasquid', 'astrofox', 'moonwhale'],
		openAt: 3,
		openPct: 8,
		goldPct: 15
	},
	{
		id: 'abyss',
		name: '深海巨兽馆',
		note: '深渊与熔星海的庞然大物',
		fish: ['lanternshark', 'lureangler', 'manta', 'iceswordfish', 'oarfish', 'holeshark'],
		openAt: 3,
		openPct: 8,
		goldPct: 15
	},
	{
		id: 'cyber',
		name: '赛博霓虹馆',
		note: '霓虹运河通了电的赛博鱼群',
		fish: ['neoncarp', 'pixelguppy', 'chipcrab', 'cablejelly', 'mechasword', 'neondragon'],
		openAt: 3,
		openPct: 8,
		goldPct: 15
	},
	{
		id: 'feast',
		name: '灯火甜品馆',
		note: '灯笼河与糖果泻湖的节庆鱼群',
		fish: ['lanternkoi', 'fanfish', 'porcelain', 'nianbeast', 'gummyfish', 'cakewhale'],
		openAt: 3,
		openPct: 8,
		goldPct: 15
	},
	{
		id: 'chrono',
		name: '时光化石馆',
		note: '时光古海里的远古与发条住客',
		fish: ['ammonite', 'trilobite', 'gearfish', 'hourglassjelly', 'plesiosaur', 'timeleviathan'],
		openAt: 3,
		openPct: 8,
		goldPct: 15
	}
];

export const TANK_EXHIBIT_CAP = 60;

export interface TankExhibitState {
	exhibit: TankExhibit;
	count: number;
	total: number;
	tier: 'closed' | 'open' | 'gold';
	pct: number;
}

export function tankExhibitsOf(s: OrbitSave): { rows: TankExhibitState[]; totalPct: number } {
	const rows: TankExhibitState[] = TANK_EXHIBITS.map((exhibit) => {
		const count = exhibit.fish.filter((id) => num(s, `fish.${id}`) > 0).length;
		const total = exhibit.fish.length;
		const tier: TankExhibitState['tier'] =
			count >= total ? 'gold' : count >= exhibit.openAt ? 'open' : 'closed';
		const pct = tier === 'gold' ? exhibit.goldPct : tier === 'open' ? exhibit.openPct : 0;
		return { exhibit, count, total, tier, pct };
	});
	const totalPct = Math.min(
		TANK_EXHIBIT_CAP,
		rows.reduce((sum, r) => sum + r.pct, 0)
	);
	return { rows, totalPct };
}

// ---- 今日招牌鱼打卡 ----
export const TANK_STAR_KEY = 'tank.star';
export const TANK_STAR_COINS = 40;

export function featuredFishIdOf(caughtIds: readonly string[], day = dayKey()): string | null {
	if (!caughtIds.length) return null;
	const sorted = [...caughtIds].sort();
	const rand = seeded(hash(`tank.star.${day}`));
	return sorted[Math.floor(rand() * sorted.length)] ?? null;
}

export const tankStarClaimed = (s: OrbitSave): boolean => today(s, TANK_STAR_KEY) > 0;

/** To be called inside `change`. Awards today's featured-fish check-in bonus once per day. */
export function claimTankStar(s: OrbitSave): number {
	if (today(s, TANK_STAR_KEY) > 0) return 0;
	addToday(s, TANK_STAR_KEY);
	earn(s, TANK_STAR_COINS);
	return TANK_STAR_COINS;
}
