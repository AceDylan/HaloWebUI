/**
 * 图库寻宝·叠叠乐的真活收藏闪卡与连消道具充能规则（纯函数，无 DOM）。
 */
import type { Face } from './pictures';

export type StackTool = 'undo' | 'mix' | 'hand';

export const FAV_MATCH_COINS = 12;
/** so many a day pay: a level can be played over and over */
export const FAV_MATCH_DAILY = 10;
export const FAV_MATCH_KEY = 'stack.fav';
export const CHAIN_REFILL_STEP = 3;
export const CHAIN_REFILL_CAP = 2;

export const isFavoriteFace = (face: Face | undefined): boolean => Boolean(face?.image?.favorite);

/**
 * Pick which tool gets +1 free charge on a 3x / 6x rapid combo.
 * Prefers tools whose free charge has already been spent (`undo` -> `mix` -> `hand`),
 * falling back to `undo` when all still have free charges.
 */
export function pickRefillTool(free: Record<StackTool, number>): StackTool {
	const order: StackTool[] = ['undo', 'mix', 'hand'];
	return order.find((k) => free[k] <= 0) ?? 'undo';
}

export function shouldRefillOnChain(chain: number, refillsUsed: number): boolean {
	return refillsUsed < CHAIN_REFILL_CAP && chain > 0 && chain % CHAIN_REFILL_STEP === 0;
}
