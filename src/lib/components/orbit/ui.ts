import { writable } from 'svelte/store';

/** Set by a game that must not be closed by accident (a flight under way): Esc, a click beside
 * the window and × then call it (it pauses) instead of closing. */
export const holdClose = writable<(() => void) | null>(null);

export type Place = 'port' | 'voyage' | 'fishing' | 'treasure';
export const placeNames: Record<Place, string> = {
	port: '星港',
	voyage: '星际远征',
	fishing: '星海垂钓',
	treasure: '图库寻宝'
};

export const clockText = (seconds: number) => {
	const s = Math.max(0, Math.floor(seconds));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const calm = () =>
	typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
