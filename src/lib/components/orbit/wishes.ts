/** 心愿 of the partners (kept as city-data.ts says): what is wished for next, how it reads, whether it is done. */
import type { OrbitSave } from '$lib/apis/hermes';
import { acts } from './acts';
import { decorOf, decors, homes, type Item, ownedOf, placedOf, storedOf } from './base-data';
import { lotOf, WISHES, type Wish, wishesOf, wishPay, writeWishes } from './city-data';
import { pick } from './rand';
import { madeKey } from './reclaim';
import { num } from './save';

export const nameOfKind = (kind: string) => decorOf(kind)?.name ?? (kind.startsWith('city-') ? lotOf(kind.slice(5))?.name : undefined) ?? kind;
export const wishTitle = (w: Wish): string =>
	w.kind === 'use'
		? `想${acts[w.a]?.name ?? nameOfKind(w.a)}`
		: w.kind === 'near'
			? `让${nameOfKind(w.a)}挨着${nameOfKind(w.b)}`
			: w.kind === 'count'
				? `星港里有 ${w.need} 个${nameOfKind(w.a)}`
				: `在开荒里盖出 ${w.need} 座${nameOfKind(w.a)}`;
const SAYS = ['散步的时候总觉得这里少点什么。', '要是有的话，我每天都会绕过去看一眼。', '昨晚做梦梦见的，醒来还记得。', '拍照一定好看，信我。', '大家也在念叨这个。', '我来出点星币，你来动手？'];
export const wishSay = (w: Wish) => (w.kind === 'use' ? '就去一会儿，陪我嘛。' : SAYS[(w.a.length * 7 + w.who * 3 + w.need) % SAYS.length]);

const beside = (items: readonly Item[], a: string, b: string) =>
	items.some((i) => i.kind === a && items.some((o) => o !== i && o.kind === b && Math.abs(o.x - i.x) < 2 && Math.abs(o.y - i.y) < 2));
export function wishFar(save: OrbitSave, items: Item[], w: Wish): number {
	if (w.kind === 'use') return Math.min(1, w.base);
	if (w.kind === 'near') return beside(items, w.a, w.b) ? 1 : 0;
	return Math.min(w.need, w.kind === 'count' ? placedOf(items, w.a) : Math.max(0, num(save, madeKey(w.a)) - w.base));
}
export const wishDone = (save: OrbitSave, items: Item[], w: Wish) => wishFar(save, items, w) >= (w.kind === 'use' || w.kind === 'near' ? 1 : w.need);

/** What one would still have to buy for it. */
export function wishCost(save: OrbitSave, w: Wish): number {
	const lack = (kind: string, n: number) => Math.max(0, n - ownedOf(save, kind)) * (decorOf(kind)?.coins ?? 0);
	return w.kind === 'near' ? lack(w.a, 1) + lack(w.b, 1) : w.kind === 'count' ? lack(w.a, w.need) : 0;
}
/** Nobody asks for a gate of 18000 to say thanks with 220. What one owns only grows, so a wish that is
 * fair stays so. */
export const wishFair = (save: OrbitSave, w: Wish) => wishCost(save, w) <= 2 * wishPay(w);

/** Something not done yet, fair, and not wished for by another: what nobody played with and what lies
 * in the store come first. */
export function nextWish(save: OrbitSave, items: Item[], who: readonly number[], rand: () => number = Math.random): Wish {
	const have = wishesOf(save);
	const level = Math.min(decors.length, 8 + num(save, 'wish.done'));
	const shop = decors.filter((d) => d.coins).sort((a, b) => a.coins - b.coins).slice(0, level);
	const usable = [...new Set(items.map((i) => i.kind))].filter((kind) => decorOf(kind) && acts[kind]);
	const fresh = usable.filter((kind) => !num(save, `did.${kind}`));
	const lying = shop.filter((d) => storedOf(save, items, d.id));
	const one = (): Wish => {
		const base = { who: pick(who.length ? who : [0, 1, 2], rand), b: '', need: 1, base: 0 };
		const kind = pick(usable.length ? (['use', 'use', 'near', 'count', 'piece'] as const) : (['near', 'count', 'piece'] as const), rand);
		if (kind === 'use') return { ...base, kind, a: pick(fresh.length ? fresh : usable, rand) };
		const a = pick(lying.length && rand() < 0.6 ? lying : shop, rand).id;
		if (kind === 'near') return { ...base, kind, a, b: pick(shop.filter((d) => d.id !== a), rand).id };
		if (kind === 'count') return { ...base, kind, a, need: 2 + Math.floor(rand() * 3) };
		const home = homes[Math.floor(rand() * rand() * 4)].id;
		return { ...base, kind, a: home, need: home === homes[0].id ? 1 + Math.floor(rand() * 2) : 1, base: num(save, madeKey(home)) };
	};
	let wish = one();
	const no = (w: Wish) => wishDone(save, items, w) || !wishFair(save, w) || have.some((h) => h.kind === w.kind && h.a === w.a);
	for (let tries = 0; tries < 60 && no(wish); tries++) wish = one();
	return wish;
}
/** To be used inside `change`. Three wishes at all times; one that asks too much makes way. */
export function fillWishes(s: OrbitSave, items: Item[], who: readonly number[], rand: () => number = Math.random): boolean {
	const list = wishesOf(s).filter((w) => wishFair(s, w));
	if (list.length >= WISHES) return false;
	writeWishes(s, list);
	while (list.length < WISHES) {
		list.push(nextWish(s, items, who, rand));
		writeWishes(s, list);
	}
	return true;
}
export const wishesShort = (save: OrbitSave) => wishesOf(save).filter((w) => wishFair(save, w)).length < WISHES;
export { wishesOf, wishPay };

// ---- 玩法图鉴: what one has sent somebody to do, once each ----
export const bookKinds = Object.keys(acts);
export const didKey = (kind: string) => `did.${kind}`;
export const FIRST_COINS = 40;
export const bookGoals = [
	{ at: 10, coins: 500 },
	{ at: 25, coins: 1200 },
	{ at: 40, coins: 2500 },
	{ at: bookKinds.length, coins: 6000 }
];
export const bookDone = (save: OrbitSave) => bookKinds.filter((kind) => num(save, didKey(kind)) > 0).length;
export const bookWaiting = (save: OrbitSave) => bookGoals.filter((g) => bookDone(save) >= g.at && !save.own.includes(`play.${g.at}`));
