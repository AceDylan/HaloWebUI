/**
 * 星际造船厂: parts of different shapes on a grid. Where a part sits decides whether it works:
 * guns need a free line ahead, engines a free cell behind, everything a way to the cockpit, and
 * power for whatever uses it.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { levelOf } from './base-data';
import { pickWeighted } from './rand';
import { docOf, num } from './save';

export type PartId = 'cockpit' | 'engine' | 'core' | 'cell' | 'laser' | 'missile' | 'shield' | 'drone' | 'plate' | 'wing' | 'gatling' | 'repair';
export interface PartKind {
	id: PartId;
	name: string;
	note: string;
	/** cells it covers, before turning */
	shape: Array<[number, number]>;
	turns: boolean;
	hp: number;
	mass: number;
	/** power made (+) or used (−) */
	power: number;
	coins: number;
	color: string;
	hurt?: number;
	every?: number;
}
const block = (w: number, h: number) => Array.from({ length: w * h }, (_, i) => [i % w, Math.floor(i / w)] as [number, number]);
/** Pictures: static/port/part-<id>.webp, noses up. */
export const parts: PartKind[] = [
	{ id: 'cockpit', name: '驾驶舱', note: '一艘船一个。它没了就输了', shape: block(2, 2), turns: false, hp: 90, mass: 3, power: 1, coins: 0, color: '#9fdcf7' },
	{ id: 'engine', name: '引擎', note: '后面要空着。船越快越难被打中', shape: block(1, 2), turns: false, hp: 34, mass: 1.5, power: -2, coins: 140, color: '#ffb27a' },
	{ id: 'core', name: '能量核心', note: '发 14 点电。被打爆会炸到旁边', shape: block(2, 2), turns: false, hp: 48, mass: 3, power: 14, coins: 260, color: '#c9a5ff' },
	{ id: 'cell', name: '电池', note: '发 4 点电，塞缝里正好', shape: block(1, 1), turns: false, hp: 16, mass: 0.6, power: 4, coins: 80, color: '#ffe07a' },
	{ id: 'laser', name: '激光炮', note: '打正前方。前面不能有自己的零件', shape: block(1, 2), turns: false, hp: 26, mass: 1.4, power: -4, coins: 170, color: '#8fe6f5', hurt: 15, every: 1.05 },
	{ id: 'gatling', name: '加特林', note: '射得快，破护盾最好用。前面不能挡', shape: block(1, 2), turns: false, hp: 28, mass: 1.6, power: -3, coins: 150, color: '#e8cf8a', hurt: 3.4, every: 0.2 },
	{ id: 'missile', name: '导弹舱', note: '随便打哪个零件，还溅到旁边。不怕挡', shape: block(2, 1), turns: false, hp: 26, mass: 1.8, power: -5, coins: 240, color: '#ff9d94', hurt: 32, every: 3.1 },
	{ id: 'drone', name: '无人机库', note: '专找对方的武器啃', shape: block(2, 2), turns: false, hp: 44, mass: 2.6, power: -5, coins: 300, color: '#a7e59b', hurt: 8, every: 0.75 },
	{ id: 'shield', name: '护盾发生器', note: '罩住两格以内的零件，会慢慢充回来', shape: block(1, 1), turns: false, hp: 24, mass: 1.2, power: -5, coins: 280, color: '#7fe3d2' },
	{ id: 'plate', name: '拐角装甲', note: '又厚又沉，挡在前面。能转方向', shape: [[0, 0], [1, 0], [0, 1]], turns: true, hp: 135, mass: 4, power: 0, coins: 90, color: '#c3c9da' },
	{ id: 'wing', name: '机翼', note: '轻，每片多躲 3%。能转方向', shape: block(2, 1), turns: true, hp: 24, mass: 0.8, power: 0, coins: 70, color: '#ffe9cf' },
	{ id: 'repair', name: '维修舱', note: '一直在修伤得最重的零件', shape: block(1, 1), turns: false, hp: 24, mass: 0.9, power: -3, coins: 220, color: '#cdf3d2' }
];
export const partOf = (id: string) => parts.find((p) => p.id === id);
export const STARTER: Partial<Record<PartId, number>> = { cockpit: 1, engine: 2, core: 1, cell: 2, laser: 2, gatling: 1, plate: 3, wing: 2 };
export const stockOf = (save: OrbitSave, id: PartId) => (STARTER[id] ?? 0) + (id === 'cockpit' ? 0 : num(save, `part.${id}`));
export const priceOf = (save: OrbitSave, p: PartKind) => Math.round(p.coins * (1 - levelOf(save, 'yard') * 0.04));

export const hulls = [5, 6, 7, 8];
export const hullCost = [0, 60, 160, 320];
export const hullOf = (save: OrbitSave) => hulls[Math.min(hulls.length - 1, num(save, 'hull'))];
export const TECH_MAX = 6;
export const techCost = (level: number) => 14 * (level + 1);
export const techUp = (level: number) => 1 + level * 0.12;

export interface Piece {
	id: PartId;
	x: number;
	y: number;
	/** quarter turns */
	r: number;
}
export function cellsOf(p: Piece): Array<{ x: number; y: number }> {
	const kind = partOf(p.id)!;
	const turned = kind.shape.map(([x, y]) => {
		let [a, b] = [x, y];
		for (let i = 0; i < (kind.turns ? p.r % 4 : 0); i++) [a, b] = [-b, a];
		return { x: a, y: b };
	});
	const left = Math.min(...turned.map((c) => c.x));
	const top = Math.min(...turned.map((c) => c.y));
	return turned.map((c) => ({ x: p.x + c.x - left, y: p.y + c.y - top }));
}
export function fits(pieces: Piece[], piece: Piece, n: number): boolean {
	const taken = new Set(pieces.flatMap(cellsOf).map((c) => c.y * 16 + c.x));
	return cellsOf(piece).every((c) => c.x >= 0 && c.y >= 0 && c.x < n && c.y < n && !taken.has(c.y * 16 + c.x));
}
export const writeShip = (pieces: Piece[]) => pieces.map((p) => `${p.id}@${p.x}.${p.y}.${p.r}`).join(' ');
export function readShip(text: string, n: number, have: (id: PartId) => number = () => 99): Piece[] {
	const out: Piece[] = [];
	for (const token of text.split(' ')) {
		const m = /^([a-z]+)@(\d+)\.(\d+)\.(\d)$/.exec(token);
		if (!m || !partOf(m[1])) continue;
		const piece = { id: m[1] as PartId, x: Number(m[2]), y: Number(m[3]), r: Number(m[4]) };
		if (out.filter((p) => p.id === piece.id).length < have(piece.id) && fits(out, piece, n)) out.push(piece);
	}
	return out;
}
export const SHIPS_KEPT = 3;
export const FIRST_SHIP = 'cockpit@1.2.0 core@1.0.0 laser@0.0.0 laser@3.0.0 engine@0.3.0 engine@3.3.0 cell@0.2.0 cell@3.2.0 gatling@4.0.0 wing@1.4.0';
export const slotOf = (save: OrbitSave) => Math.min(SHIPS_KEPT - 1, Math.max(0, Number(save.pref['ship.slot'] ?? 0)));
export const shipOf = (save: OrbitSave, slot = slotOf(save)): Piece[] => {
	const n = hullOf(save);
	const text = docOf(save, `ship.${slot}`) || (slot === 0 ? autoText : '');
	return readShip(text, n, (id) => stockOf(save, id));
};

export type Trouble = 'loose' | 'blocked' | 'exhaust' | 'power';
export const troubleText: Record<Trouble, string> = {
	loose: '没和驾驶舱连着',
	blocked: '前面被自己的零件挡住，开不了火',
	exhaust: '后面被堵住，喷不出火',
	power: '电不够，没启动'
};
export interface Report {
	trouble: Map<Piece, Trouble>;
	made: number;
	used: number;
	hp: number;
	mass: number;
	thrust: number;
	dodge: number;
	/** damage a second of what works */
	dps: number;
	shield: number;
	ready: boolean;
	rating: number;
}
export const SHIELD_HOLD = 70;
export const SHIELD_REACH = 2.3;
/** What works and what does not; the order of the pieces is the order they get power in. */
export function inspect(pieces: Piece[], tech: (id: PartId) => number = () => 0): Report {
	const trouble = new Map<Piece, Trouble>();
	const at = new Map<number, Piece>();
	for (const p of pieces) for (const c of cellsOf(p)) at.set(c.y * 16 + c.x, p);
	const cockpit = pieces.find((p) => p.id === 'cockpit');
	const met = new Set<Piece>(cockpit ? [cockpit] : []);
	const queue = cockpit ? [cockpit] : [];
	while (queue.length) {
		for (const c of cellsOf(queue.pop()!)) {
			for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
				const next = c.x + dx < 0 ? undefined : at.get((c.y + dy) * 16 + c.x + dx);
				if (next && !met.has(next)) {
					met.add(next);
					queue.push(next);
				}
			}
		}
	}
	let made = 0;
	for (const p of pieces) {
		if (!met.has(p)) {
			trouble.set(p, 'loose');
			continue;
		}
		const cells = cellsOf(p);
		if (p.id === 'laser' || p.id === 'gatling') {
			const top = Math.min(...cells.map((c) => c.y));
			for (let y = 0; y < top; y++) if (at.has(y * 16 + p.x)) trouble.set(p, 'blocked');
		}
		if (p.id === 'engine' && at.has((Math.max(...cells.map((c) => c.y)) + 1) * 16 + p.x)) trouble.set(p, 'exhaust');
		const power = partOf(p.id)!.power;
		if (power > 0) made += power * techUp(tech(p.id));
	}
	made = Math.floor(made + 0.001);
	let used = 0;
	const thirsty = pieces.filter((p) => partOf(p.id)!.power < 0 && !trouble.has(p));
	// engines first, then shields, then guns in the order they were put down
	const rank = (p: Piece) => (p.id === 'engine' ? 0 : p.id === 'shield' ? 1 : 2);
	for (const p of thirsty.sort((a, b) => rank(a) - rank(b))) {
		const need = -partOf(p.id)!.power;
		if (used + need > made) trouble.set(p, 'power');
		else used += need;
	}
	let [hp, mass, thrust, wings, dps, shield] = [0, 0, 0, 0, 0, 0];
	for (const p of pieces) {
		const kind = partOf(p.id)!;
		if (trouble.get(p) === 'loose') continue;
		const up = techUp(tech(p.id));
		hp += kind.hp * up;
		mass += kind.mass;
		if (trouble.has(p)) continue;
		if (p.id === 'engine') thrust += 7 * up;
		if (p.id === 'wing') wings++;
		if (p.id === 'shield') shield += SHIELD_HOLD * up;
		if (kind.hurt && kind.every) dps += (kind.hurt * up) / kind.every;
	}
	const dodge = Math.min(0.4, (thrust / Math.max(6, mass)) * 0.16 + wings * 0.03);
	return {
		trouble,
		made,
		used,
		hp: Math.round(hp),
		mass: Math.round(mass * 10) / 10,
		thrust,
		dodge,
		dps: Math.round(dps * 10) / 10,
		shield: Math.round(shield),
		ready: !!cockpit && dps > 0,
		rating: cockpit ? Math.round(Math.sqrt(dps * (hp + shield * 1.6)) * (1 + dodge) * 1.6) : 0
	};
}
/** What a ship of one's own adds to 远征. */
export const craftOf = (rating: number) => ({ hurt: Math.min(0.45, rating / 1100), hp: Math.min(90, Math.round(rating / 5.5)), speed: Math.min(0.1, rating / 4500) });

/** Builds with what is given, the way a mechanic would: guns ahead, engines behind, plates in front. */
export function assemble(rand: () => number, n: number, wish: PartId[]): Piece[] {
	const mid = Math.floor((n - 2) / 2);
	const out: Piece[] = [{ id: 'cockpit', x: mid, y: Math.min(n - 3, Math.floor(n / 2)), r: 0 }];
	for (const id of wish) {
		if (id === 'cockpit') continue;
		const spots: Array<{ piece: Piece; w: number }> = [];
		for (let y = 0; y < n; y++) {
			for (let x = 0; x < n; x++) {
				for (const r of partOf(id)!.turns ? [0, 1, 2, 3] : [0]) {
					const piece = { id, x, y, r };
					if (!fits(out, piece, n)) continue;
					const all = [...out, piece];
					const bad = inspect(all).trouble;
					// neither useless itself nor in the way of what works
					if ([...bad.entries()].some(([p, t]) => t !== 'power' || (p !== piece && p.id === 'engine'))) continue;
					const front = id === 'plate' ? n - y : id === 'engine' ? y * 2 : id === 'laser' || id === 'gatling' ? n - y : id === 'core' ? 3 - Math.abs(y - n / 2) : 2;
					const even = out.some((p) => p.id === id && p.y === y && p.x + piece.x === n - 1) ? 6 : 1;
					spots.push({ piece, w: Math.max(0.1, front) * even });
				}
			}
		}
		if (spots.length) out.push(pickWeighted(spots, (s) => s.w * s.w, rand).piece);
	}
	return out;
}
const autoText = FIRST_SHIP;

// ---- the ladder ----
export const foeTitles = ['巡逻艇', '拾荒船', '走私快艇', '护航舰', '流星海盗', '虫巢母舰', '幽灵船', '黑市重炮', '星环卫士', '深空霸主'];
export interface Rival {
	name: string;
	n: number;
	pieces: Piece[];
	/** on its damage and its hulls */
	mul: number;
	boss: boolean;
}
export function rivalOf(stage: number, rand: () => number): Rival {
	const boss = stage % 5 === 0;
	const n = Math.min(8, 5 + Math.floor((stage + (boss ? 5 : 0)) / 7));
	const count = Math.min(26, 5 + Math.floor(stage * 0.75) + (boss ? 3 : 0));
	const guns: PartId[] = stage < 3 ? ['laser'] : stage < 6 ? ['laser', 'gatling'] : ['laser', 'gatling', 'missile', 'drone'];
	const wish: PartId[] = ['core', guns[Math.floor(rand() * guns.length)], 'engine'];
	while (wish.length < count) {
		const power = wish.reduce((sum, id) => sum + partOf(id)!.power, 1);
		wish.push(
			power < 4
				? rand() < 0.5 ? 'cell' : 'core'
				: pickWeighted<PartId>([...guns, 'plate', 'wing', 'engine', ...(stage > 7 ? (['shield', 'repair'] as PartId[]) : [])], (id) => ({ plate: 2.2, wing: 1, engine: 0.8, shield: 1.1, repair: 0.6 } as Partial<Record<PartId, number>>)[id] ?? 1.3, rand)
		);
	}
	return {
		name: (boss ? '头目 · ' : '') + foeTitles[Math.min(foeTitles.length - 1, Math.floor((stage - 1) / 3) + (boss ? 1 : 0))],
		n,
		pieces: assemble(rand, n, wish),
		mul: Math.pow(1.055, stage - 1) * (stage < 4 ? 0.55 + stage * 0.12 : 1),
		boss
	};
}
export const winCoins = (stage: number) => 60 + stage * 14 + (stage % 5 === 0 ? 150 : 0);
