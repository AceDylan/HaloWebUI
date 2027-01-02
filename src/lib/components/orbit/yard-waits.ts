/** What 星港建设 itself has to hand out, besides the till: one press for all of it there, one line of the
 * list in the hall (waits.ts). Each is still paid by its own rule, once. No DOM here. */
import type { CityRows, OrbitSave } from '$lib/apis/hermes';
import { claimCombos, combosWaiting } from './base-combos';
import { decors, groundOf, type Item } from './base-data';
import { grantWish, lotsNow, openGifts } from './city-data';
import { claimReclaimMilestone, reclaimCodexOf } from './reclaim';
import { earn, own } from './save';
import { bookWaiting, nextWish, wishDone, wishesOf } from './wishes';

export interface YardWait {
	id: 'gifts' | 'combos' | 'book' | 'wishes' | 'reclaim';
	name: string;
	count: number;
	/** to be used inside `change` */
	take: (s: OrbitSave) => void;
}
/** a decoration that comes with every fifth wish */
export const wishGifts = decors.filter((d) => d.coins && d.coins <= 900).map((d) => d.id);

/** `who`: the partners who are about, for the wishes that come next. */
export function yardWaits(save: OrbitSave, items: Item[], city: CityRows | null, who: readonly number[] = []): YardWait[] {
	const ground = groundOf(save);
	const lots = city ? lotsNow(city, save) : [];
	const combos = combosWaiting(save, items, ground, lots.length > 0);
	const book = bookWaiting(save);
	const granted = wishesOf(save).flatMap((w, i) => (wishDone(save, items, w) ? [i] : []));
	const codex = reclaimCodexOf(save).claimable;
	const all: YardWait[] = [
		{ id: 'gifts', name: '竣工礼包', count: lots.reduce((n, l) => n + l.fresh, 0), take: (s) => void openGifts(s, lots) },
		{ id: 'combos', name: '主题街区', count: combos.length, take: (s) => void claimCombos(s, combos) },
		{
			id: 'book',
			name: '玩法图鉴',
			count: book.length,
			take: (s) => {
				for (const g of book) {
					if (s.own.includes(`play.${g.at}`)) continue;
					own(s, `play.${g.at}`);
					earn(s, g.coins);
				}
			}
		},
		{ id: 'wishes', name: '伙伴心愿', count: granted.length, take: (s) => granted.forEach((i) => void grantWish(s, i, nextWish(s, items, who), wishGifts)) },
		{ id: 'reclaim', name: '开荒图鉴', count: codex.length, take: (s) => codex.forEach((m) => void claimReclaimMilestone(s, m.id)) }
	];
	return all.filter((one) => one.count > 0);
}
export const yardCount = (list: readonly YardWait[]) => list.reduce((n, one) => n + one.count, 0);
