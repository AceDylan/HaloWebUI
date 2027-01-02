/**
 * 数字城区: eight houses that grow with the work really finished (the suggestions of the runners that
 * were done, counted per project on the server), the gift each piece of work brings, and the wishes
 * of the partners. Everything else there is played. No DOM here.
 */
import type { CityRows, OrbitSave } from '$lib/apis/hermes';
import { CORE, LOT_AT, type LotId, plotOffers, type Ground } from './ground';
import { add, addToday, atLeast, coinsOf, docOf, earn, num, own, write } from './save';

export interface Lot {
	id: LotId;
	block: string;
	name: string;
	project: string;
	role: string;
}
const lot = (id: LotId, name: string, project: string, role: string): Lot => ({ id, name, project, role, block: Object.keys(LOT_AT).find((b) => LOT_AT[b] === id)! });
/** Pictures: static/port/city-<id>-<tier>.webp */
export const lots: Lot[] = [
	lot('tower', '指挥塔', 'HaloWebUI', '主力 AI 工作台'),
	lot('lab', '研究所', 'Hermes', '自主代理系统'),
	lot('power', '能源核心', 'llm-gateway', '模型路由网关'),
	lot('library', '图书馆', 'WebObsidian', '长期知识沉淀'),
	lot('plaza', '城市广场', 'Hub', '起始页与中枢'),
	lot('studio', '摄影棚', 'HaloCamera', '影像创作'),
	lot('port', '自由港', '综合与基建', '跨项目与运维'),
	lot('radar', '雷达站', 'cfsm-sao', '服务器监控')
];
export const lotOf = (id: string) => lots.find((l) => l.id === id);

/** pieces of work a floor takes */
export const FLOORS = [0, 1, 3, 6, 10, 16, 25, 40, 60, 85, 115, 150, 200, 260, 330, 410, 500];
export const floorOf = (done: number) => FLOORS.filter((n) => done >= n).length - 1;
export const tierOf = (floor: number) => (floor >= 8 ? 3 : floor >= 4 ? 2 : 1);

export interface LotNow {
	lot: Lot;
	done: number;
	repairs: number;
	week: number;
	/** suggestions that wait for a decision */
	open: number;
	floor: number;
	tier: number;
	/** of `done`, where this floor began and the next begins (0: the top is reached) */
	from: number;
	to: number;
	/** finished since the gifts were last opened */
	fresh: number;
}
export const lotsNow = (city: CityRows | null, save: OrbitSave): LotNow[] =>
	lots.map((l) => {
		const [done = 0, repairs = 0, , week = 0, open = 0] = city?.[l.id] ?? [];
		const floor = floorOf(done);
		return { lot: l, done, repairs, week, open, floor, tier: tierOf(floor), from: FLOORS[floor], to: FLOORS[floor + 1] ?? 0, fresh: Math.max(0, done - num(save, `gift.${l.id}`)) };
	});

export const GIFT_COINS = 30;
/** To be used inside `change`. Opens what `rows` still hold; returns the coins. */
export function openGifts(s: OrbitSave, rows: readonly LotNow[]): number {
	let got = 0;
	for (const row of rows) {
		const fresh = row.done - num(s, `gift.${row.lot.id}`);
		if (fresh <= 0) continue;
		atLeast(s, `gift.${row.lot.id}`, row.done);
		got += fresh * GIFT_COINS;
	}
	if (got) earn(s, got);
	return got;
}

// ---- land ----
export const plotsOf = (save: OrbitSave) => save.own.filter((key) => /^plot\.[0-4]-[0-4]$/.test(key)).map((key) => key.slice(5)).filter((b) => !CORE.includes(b));
export const plotPrice = (bought: number) => 300 + 200 * bought + 50 * bought * bought;
/** To be used inside `change`. */
export function buyPlot(s: OrbitSave, g: Ground, block: string): boolean {
	const price = plotPrice(plotsOf(s).length);
	if (!plotOffers(g).includes(block) || coinsOf(s) < price) return false;
	add(s, 'coin.out', price);
	own(s, `plot.${block}`);
	return true;
}

// ---- wishes: three at a time, each done by building, by 开荒 or by sending somebody somewhere ----
export interface Wish {
	kind: 'use' | 'near' | 'count' | 'piece';
	a: string;
	b: string;
	need: number;
	/** use: 1 once they went; piece: how many there were when it was wished for */
	base: number;
	who: number;
}
export const WISHES = 3;
const WISH_RE = /^(use|near|count|piece)\.([a-z-]+)\.([a-z-]+)\.(\d+)\.(\d+)\.(\d+)$/;
const wishText = (w: Wish) => `${w.kind}.${w.a}.${w.b || '-'}.${w.need}.${w.base}.${w.who}`;
export const wishesOf = (save: OrbitSave): Wish[] =>
	docOf(save, 'wish').split(' ').flatMap((token) => {
		const m = WISH_RE.exec(token);
		return m ? [{ kind: m[1] as Wish['kind'], a: m[2], b: m[3] === '-' ? '' : m[3], need: Number(m[4]), base: Number(m[5]), who: Number(m[6]) }] : [];
	}).slice(0, WISHES);
export const writeWishes = (s: OrbitSave, list: readonly Wish[]) => write(s, 'wish', list.map(wishText).join(' '));
export const wishPay = (w: Wish) => (w.kind === 'use' ? 80 : w.kind === 'near' ? 220 : w.kind === 'count' ? 120 + 60 * w.need : 200 + 140 * w.need);

/** To be used inside `change`. `gift`: a decoration comes with every fifth. */
export function grantWish(s: OrbitSave, at: number, next: Wish, gifts: readonly string[], rand = Math.random): { coins: number; gift: string } | null {
	const list = wishesOf(s);
	const wish = list[at];
	if (!wish) return null;
	const coins = wishPay(wish);
	earn(s, coins);
	add(s, 'wish.done');
	addToday(s, 'wish');
	const gift = gifts.length && num(s, 'wish.done') % 5 === 0 ? gifts[Math.floor(rand() * gifts.length)] : '';
	if (gift) add(s, `deco.${gift}`);
	list[at] = next;
	writeWishes(s, list);
	return { coins, gift };
}
