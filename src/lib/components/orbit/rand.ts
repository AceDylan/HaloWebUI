/** A small seeded generator (mulberry32): the same seed deals the same day to every device. */
export function seeded(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

export function hash(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	return h >>> 0;
}

export function shuffle<T>(source: readonly T[], rand: () => number = Math.random): T[] {
	const a = source.slice();
	for (let i = a.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[a[i], a[j]] = [a[j], a[i]];
	}
	return a;
}

export const pick = <T>(list: readonly T[], rand: () => number = Math.random): T =>
	list[Math.floor(rand() * list.length)];

export function pickWeighted<T>(list: readonly T[], weight: (one: T) => number, rand: () => number): T {
	const total = list.reduce((sum, one) => sum + weight(one), 0);
	let roll = rand() * total;
	for (const one of list) {
		roll -= weight(one);
		if (roll < 0) return one;
	}
	return list[list.length - 1];
}

/** The day by this device's clock, `offset` days on. */
export function dayKey(offset = 0, now = new Date()): string {
	const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
	const two = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
