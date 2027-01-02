/** The rules of 小队演武: the shop between rounds, and a fight nobody steers. Plain data, no DOM. */
import { seeded } from './rand';
import {
	BENCH,
	bondBonus,
	bondLevel,
	COLS,
	jobs,
	LEVEL_MAX,
	LIVES,
	members,
	odds,
	pals,
	rankOf,
	REROLL,
	ROUNDS,
	ROWS,
	RUNE_ROUNDS,
	runes,
	SHOP_SIZE,
	squadTools,
	STAR_MOST,
	starUp,
	TOOL_BAG_MAX,
	TOOL_DROP_ROUNDS,
	TOOL_SLOTS,
	XP_COST,
	xpFor,
	type Enemy,
	type Job,
	type RuneId,
	type SquadToolId
} from './squad-data';

export interface Unit {
	id: number;
	who: number;
	star: number;
	/** on the board: column and row (0 is the front); on the bench: x is the seat, y is −1 */
	x: number;
	y: number;
	/** equipped HaloWebUI workbench tools (0..2) */
	tools?: SquadToolId[];
}
export interface Game {
	round: number;
	gold: number;
	level: number;
	xp: number;
	lives: number;
	units: Unit[];
	shop: number[];
	locked: boolean;
	streak: number;
	wins: number;
	ids: number;
	seed: number;
	/** how often chance was asked */
	rolls: number;
	over: '' | 'won' | 'lost';
	/** went on after the last round */
	endless: boolean;
	/** coins handed out already */
	paid: number;
	/** 1…10; a game kept from before there were ranks has none */
	rank?: number;
	runes?: RuneId[];
	offer?: RuneId[] | null;
	/** unequipped HaloWebUI tools waiting in the toolbox */
	bag?: SquadToolId[];
}
export function newGame(seed: number, rank = 1, bonusGold = 0, startTool?: SquadToolId | null): Game {
	const g: Game = {
		rank,
		runes: [],
		offer: null,
		bag: startTool ? [startTool] : [],
		round: 1,
		gold: 5 + Math.max(0, Math.min(3, Math.floor(bonusGold))),
		level: 3,
		xp: 0,
		lives: LIVES,
		units: [],
		shop: [],
		locked: false,
		streak: 0,
		wins: 0,
		ids: 1,
		seed,
		rolls: 0,
		over: '',
		endless: false,
		paid: 0
	};
	stock(g);
	return g;
}
const roll = (g: Game) => seeded(g.seed + g.rolls++ * 7919)();

function stock(g: Game) {
	const chance = odds(g.level);
	g.shop = Array.from({ length: SHOP_SIZE }, () => {
		const r = roll(g);
		let cost = 1;
		for (let rest = r - chance[0]; rest >= 0 && cost < 4; rest -= chance[cost++]);
		const pool = members.map((_, i) => i).filter((i) => members[i].cost === cost);
		return pool[Math.floor(roll(g) * pool.length)];
	});
}
export const onBoard = (g: Game) => g.units.filter((u) => u.y >= 0);
export const benchOf = (g: Game) => g.units.filter((u) => u.y < 0);
export const hasRune = (g: Game, id: RuneId) => (g.runes ?? []).filter((r) => r === id).length;
/** How many may stand on the board. */
export const roomOf = (g: Game) => g.level + hasRune(g, 'room');
export const at = (g: Game, x: number, y: number) => g.units.find((u) => u.x === x && u.y === y);
const freeSeat = (g: Game) => Array.from({ length: BENCH }, (_, i) => i).find((i) => !at(g, i, -1));

/** Three alike become one a star higher, where the first of them stood. */
function combine(g: Game, who: number): Unit | null {
	let made: Unit | null = null;
	for (let star = 1; star < STAR_MOST; star++) {
		const same = g.units.filter((u) => u.who === who && u.star === star).sort((a, b) => b.y - a.y);
		if (same.length < 3) continue;
		const [keep, ...rest] = same.slice(0, 3);
		const allTools = [...(keep.tools ?? []), ...rest.flatMap((u) => u.tools ?? [])];
		keep.tools = allTools.slice(0, TOOL_SLOTS);
		const overflow = allTools.slice(TOOL_SLOTS);
		if (overflow.length) g.bag = [...(g.bag ?? []), ...overflow];
		g.units = g.units.filter((u) => !rest.includes(u));
		keep.star++;
		made = keep;
	}
	return made;
}
export function hire(g: Game, i: number): { ok: boolean; made: Unit | null } {
	const who = g.shop[i];
	if (who < 0 || who === undefined || g.gold < members[who].cost) return { ok: false, made: null };
	const seat = freeSeat(g);
	const pair = g.units.filter((u) => u.who === who && u.star === 1).length === 2;
	if (seat === undefined && !pair) return { ok: false, made: null };
	g.gold -= members[who].cost;
	g.shop[i] = -1;
	g.units.push({ id: g.ids++, who, star: 1, x: seat ?? BENCH, y: -1 });
	return { ok: true, made: combine(g, who) };
}
export const worth = (u: Unit) => members[u.who].cost * 3 ** (u.star - 1);
/** What the one who leaves wore goes to the toolbox, even past its size: nothing is thrown away unasked. */
export function dismiss(g: Game, u: Unit) {
	if (u.tools?.length) g.bag = [...(g.bag ?? []), ...u.tools];
	g.gold += worth(u);
	g.units = g.units.filter((o) => o !== u);
}
export function equip(g: Game, u: Unit, bagIndex: number): boolean {
	const bag = g.bag ?? [];
	const tool = bag[bagIndex];
	const cur = u.tools ?? [];
	if (!tool || cur.length >= TOOL_SLOTS) return false;
	bag.splice(bagIndex, 1);
	g.bag = bag;
	u.tools = [...cur, tool];
	return true;
}
export const bagFull = (g: Game) => (g.bag?.length ?? 0) >= TOOL_BAG_MAX;
export function unequip(g: Game, u: Unit, slotIndex: number): boolean {
	const cur = u.tools ?? [];
	const tool = cur[slotIndex];
	if (!tool || bagFull(g)) return false;
	cur.splice(slotIndex, 1);
	u.tools = cur;
	g.bag = [...(g.bag ?? []), tool];
	return true;
}
export function reroll(g: Game): boolean {
	if (g.gold < REROLL) return false;
	g.gold -= REROLL;
	g.locked = false;
	stock(g);
	return true;
}
function learn(g: Game, xp: number) {
	g.xp += xp;
	while (g.level < LEVEL_MAX && g.xp >= xpFor(g.level)) {
		g.xp -= xpFor(g.level);
		g.level++;
	}
	if (g.level >= LEVEL_MAX) g.xp = 0;
}
export function study(g: Game): boolean {
	if (g.gold < XP_COST || g.level >= LEVEL_MAX) return false;
	g.gold -= XP_COST;
	learn(g, 4);
	return true;
}
/** Move to a place; who stands there changes places. The board holds as many as the level. */
export function put(g: Game, u: Unit, x: number, y: number): boolean {
	if (y >= ROWS || x < 0 || (y >= 0 ? x >= COLS : x >= BENCH)) return false;
	const other = at(g, x, y);
	if (other === u) return true;
	if (y >= 0 && u.y < 0 && !other && onBoard(g).length >= roomOf(g)) return false;
	if (other) {
		other.x = u.x;
		other.y = u.y;
	}
	u.x = x;
	u.y = y;
	return true;
}
/** Fills free places on the board from the bench: brawlers in front. */
export function fill(g: Game) {
	for (const u of benchOf(g).sort((a, b) => worth(b) - worth(a))) {
		if (onBoard(g).length >= roomOf(g)) return;
		const rows = members[u.who].range === 1 ? [0, 1, 2] : [2, 1, 0];
		const spot = rows.flatMap((y) => [2, 1, 3, 0, 4].map((x) => ({ x, y }))).find((s) => !at(g, s.x, s.y));
		if (spot) put(g, u, spot.x, spot.y);
	}
}

export interface Bond {
	kind: 'job' | 'pal';
	id: string;
	name: string;
	count: number;
	steps: Array<[number, string]>;
	/** how many steps are reached */
	on: number;
}
/** Two of the same member count once. */
export function bondsOf(units: Unit[]): Bond[] {
	const kinds = [...new Set(units.map((u) => u.who))].map((i) => members[i]);
	const row = (kind: Bond['kind'], id: string, name: string, steps: Bond['steps'], count: number): Bond => ({ kind, id, name, steps, count, on: steps.filter(([n]) => count >= n).length });
	return [
		...(Object.keys(jobs) as Job[]).map((j) => row('job', j, jobs[j].name, jobs[j].steps, kinds.filter((m) => m.job === j).length)),
		...pals.map((p, i) => row('pal', String(i), p.name, p.steps, kinds.filter((m) => m.pal === i).length))
	]
		.filter((b) => b.count)
		.sort((a, b) => b.on - a.on || b.count - a.count);
}

function offerRunes(g: Game) {
	const left = runes.map((r) => r.id).filter((id) => hasRune(g, id) < (id === 'school' ? 9 : id === 'room' ? 1 : 2) && (id !== 'school' || g.level < LEVEL_MAX));
	g.offer = [0, 1, 2].map(() => left.splice(Math.floor(roll(g) * left.length), 1)[0]);
}
export function takeRune(g: Game, id: RuneId): boolean {
	if (!g.offer?.includes(id)) return false;
	g.runes = [...(g.runes ?? []), id];
	g.offer = null;
	if (id === 'bounty') g.gold += 4;
	if (id === 'school') learn(g, 10);
	return true;
}

export function enemiesOf(round: number, seed: number, rank = 1): Enemy[] {
	const hard = rankOf(rank);
	const rand = seeded(seed + round * 104729);
	const boss = round % 5 === 0;
	const mul = hard.foe * Math.pow(1.17, round - 1) * (1 + Math.max(0, round - 15) * 0.12);
	const n = Math.min(boss ? 5 : 9, 2 + Math.floor(round * 0.62)) + (round > 2 ? hard.more : 0);
	const out: Enemy[] = [];
	const free = Array.from({ length: COLS * ROWS }, (_, i) => ({ x: i % COLS, y: Math.floor(i / COLS) })).sort(() => rand() - 0.5);
	const take = (rows: number[]) => {
		const i = free.findIndex((s) => rows.includes(s.y));
		return free.splice(i < 0 ? 0 : i, 1)[0];
	};
	if (boss) out.push({ k: (round / 5 - 1) % 4, boss: true, hp: 2100 * mul, hurt: 74 * mul, every: 1.35, range: 2, x: 2, y: 1 });
	if (boss) free.splice(free.findIndex((s) => s.x === 2 && s.y === 1), 1);
	const front = [0, 3, 5, 7, 8, 2];
	const back = [1, 6, 9, 4];
	for (let i = 0; i < n - (boss ? 1 : 0); i++) {
		const far = i % 3 === 2;
		const k = (far ? back : front)[Math.floor(rand() * Math.min((far ? back : front).length, 2 + Math.floor(round / 3)))];
		out.push({ k, boss: false, hp: (far ? 300 : 470) * mul, hurt: (far ? 36 : 32) * mul, every: far ? 1.1 : 1, range: far ? 3 : 1, ...take(far ? [2, 1] : [0, 1]) });
	}
	return out;
}

/** After a fight: pay, interest, optional tool drop, a new shop. Returns dropped tool id if any. */
export function advance(g: Game, won: boolean): SquadToolId | null {
	g.streak = won ? Math.max(1, g.streak + 1) : Math.min(-1, g.streak - 1);
	if (won) g.wins++;
	else g.lives--;
	const interest = Math.min(3, Math.floor(g.gold / 10));
	g.gold += 5 + interest + hasRune(g, 'bounty') * 2 + (won ? 1 : 0) + (Math.abs(g.streak) >= 3 ? 1 : 0) + (won && g.round % 5 === 0 ? 3 : 0);
	learn(g, 2);
	let drop: SquadToolId | null = null;
	if (won && (TOOL_DROP_ROUNDS.includes(g.round) || (g.round > ROUNDS && g.round % 5 === 0))) {
		const bag = g.bag ?? [];
		if (!bagFull(g)) {
			const idx = Math.floor(seeded(g.seed + g.round * 3571)() * squadTools.length);
			drop = squadTools[idx].id;
			g.bag = [...bag, drop];
		}
	}
	if (g.lives <= 0) {
		g.over = 'lost';
		return drop;
	}
	if (g.round === ROUNDS && !g.endless) {
		g.over = 'won';
		return drop;
	}
	if (RUNE_ROUNDS.includes(g.round) || (g.round > ROUNDS && g.round % 5 === 1)) offerRunes(g);
	g.round++;
	if (!g.locked) stock(g);
	g.locked = false;
	return drop;
}
export function goOn(g: Game) {
	g.paid += payOf(g);
	g.over = '';
	g.endless = true;
	g.round++;
	stock(g);
}

// ---- the fight ----
export interface Fighter {
	id: number;
	side: 0 | 1;
	art: string;
	who: number;
	star: number;
	boss: boolean;
	x: number;
	y: number;
	hp: number;
	max: number;
	hurt: number;
	every: number;
	range: number;
	armor: number;
	cd: number;
	mana: number;
	need: number;
	shield: number;
	stun: number;
	mark: number;
	/** seconds of: throwing damage back, doing more, being quicker */
	spikes: number;
	might: number;
	haste: number;
	aim: number;
	flash: number;
	lunge: number;
	dead: boolean;
	dealt: number;
	taken: number;
	healed: number;
	critBonus: number;
	spellBonus: number;
	regenRate: number;
	manaOnHit: number;
	manaOnKill: number;
	markOnCast: boolean;
	toolCount: number;
}
export interface Fx { kind: 'shot' | 'hit' | 'ring' | 'word' | 'star' | 'heal'; x: number; y: number; tx: number; ty: number; life: number; max: number; text: string; color: string; r: number }
export interface Fight {
	t: number;
	over: 0 | 1 | 2;
	all: Fighter[];
	fx: Fx[];
	sounds: string[];
	rand: () => number;
	team: { crit: number; regen: number; spell: number; soak: number; dodge: number; dodgePal: number; leech: number; giant: number };
}
export const FIGHT_SECONDS = 40;

/** `won`: fights each member has won with this player, ever. `palBonus`: optional per-pal live boost. */
export function startFight(
	units: Unit[],
	enemies: Enemy[],
	seed: number,
	carried: RuneId[] = [],
	won: Record<number, number> = {},
	palBonus: readonly number[] = []
): Fight {
	const rune = (id: RuneId) => carried.filter((r) => r === id).length;
	const few = units.length <= enemies.length ? 1 + rune('fury') * 0.28 : 1;
	const on = Object.fromEntries(bondsOf(units).map((b) => [b.id, b.on]));
	const all: Fighter[] = units.map((u) => {
		const m = members[u.who];
		const tools = u.tools ?? [];
		const hasT = (id: SquadToolId) => tools.filter((t) => t === id).length;
		const liveMul = 1 + Math.max(0, Math.min(0.1, palBonus[m.pal] ?? 0));
		const up = starUp(u.star) * (1 + bondBonus(bondLevel(won[u.who] ?? 0))) * (1 + (u.star === 1 ? rune('rookie') : u.star === 3 ? rune('elite') : 0) * 0.35) * liveMul;
		const life = m.hp * up * (1 + rune('vigor') * 0.2 + hasT('context') * 0.28 + hasT('vault') * 0.15);
		const dev = on.dev ?? 0;
		const speedMul =
			((on['1'] ?? 0) >= 2 ? [1.4, 1.65][on['1'] - 2] : (on['1'] ?? 0) === 1 && m.pal === 1 ? 1.25 : 1) *
			(1 + rune('haste') * 0.15 + hasT('search') * 0.18 + hasT('router') * 0.28);
		return {
			id: u.id,
			side: 0,
			art: `squad-${u.who}`,
			who: u.who,
			star: u.star,
			boss: false,
			x: u.x + 0.5,
			y: ROWS + u.y + 0.5,
			hp: life,
			max: life,
			hurt: m.hurt * up * few * (1 + rune('might') * 0.18 + hasT('review') * 0.22 + hasT('wrench') * 0.18) * [1, 1, 1, 1.45, 1.8][dev] * (m.job === 'dev' ? 1 + Math.min(2, dev) * 0.25 : 1),
			every: m.every / speedMul,
			range: m.range + hasT('search'),
			armor: m.armor + rune('armor') * 9 + hasT('retry') * 10,
			cd: 0.4 + (u.id % 5) * 0.08,
			mana: [0, 30, 55, 100][on.plan ?? 0] + rune('spark') * 25 + hasT('answer') * 35,
			need: m.mana,
			shield: life * (0.2 * rune('shield') + hasT('context') * 0.18),
			stun: 0,
			mark: 0,
			spikes: 0,
			might: 0,
			haste: 0,
			aim: 0,
			flash: 0,
			lunge: 0,
			dead: false,
			dealt: 0,
			taken: 0,
			healed: 0,
			critBonus: hasT('review') * 0.2,
			spellBonus: 1 + hasT('answer') * 0.3,
			regenRate: hasT('retry') * 0.025,
			manaOnHit: hasT('router') * 5,
			manaOnKill: hasT('wrench') * 30,
			markOnCast: hasT('vault') > 0,
			toolCount: tools.length
		};
	});
	enemies.forEach((e, i) =>
		all.push({
			id: 10000 + i,
			side: 1,
			art: e.boss ? `boss-${e.k}` : `foe-${e.k}`,
			who: -1,
			star: 0,
			boss: e.boss,
			x: e.x + 0.5,
			y: ROWS - 1 - e.y + 0.5,
			hp: e.hp,
			max: e.hp,
			hurt: e.hurt,
			every: e.every,
			range: e.range,
			armor: e.boss ? 8 : 3,
			cd: 0.6 + (i % 4) * 0.1,
			mana: 0,
			need: e.boss ? 90 : Infinity,
			shield: 0,
			stun: 0,
			mark: 0,
			spikes: 0,
			might: 0,
			haste: 0,
			aim: 0,
			flash: 0,
			lunge: 0,
			dead: false,
			dealt: 0,
			taken: 0,
			healed: 0,
			critBonus: 0,
			spellBonus: 1,
			regenRate: 0,
			manaOnHit: 0,
			manaOnKill: 0,
			markOnCast: false,
			toolCount: 0
		})
	);
	const agy = on['2'] ?? 0;
	return {
		t: 0,
		over: 0,
		all,
		fx: [],
		sounds: [],
		rand: seeded(seed),
		team: {
			crit: [0.06, 0.25, 0.4][on.qa ?? 0] + rune('crit') * 0.15,
			regen: [0, 0.02, 0.035][on.ops ?? 0],
			spell: [1, 1.4, 1.7, 2][on.art ?? 0] * (1 + rune('spell') * 0.3),
			soak: [0, 0.12, 0.28, 0.42][on['0'] ?? 0],
			dodge: [0, 0, 0.3, 0.45][agy],
			dodgePal: agy === 1 ? 0.2 : 0,
			leech: rune('leech') * 0.12,
			giant: 1 + rune('giant') * 0.45
		}
	};
}
const far = (a: Fighter, b: Fighter) => Math.hypot(a.x - b.x, a.y - b.y);
const spark = (f: Fight, fx: Partial<Fx> & Pick<Fx, 'kind' | 'x' | 'y'>) => f.fx.push({ tx: fx.x, ty: fx.y, life: 0.4, max: 0.4, text: '', color: '#fff', r: 0.5, ...fx });

function strike(f: Fight, from: Fighter | null, to: Fighter, hurt: number, spell = false) {
	if (to.dead) return;
	if (to.side === 0 && !spell) {
		const slip = Math.max(f.team.dodge, members[to.who]?.pal === 2 ? f.team.dodgePal : 0);
		if (f.rand() < slip) return spark(f, { kind: 'word', x: to.x, y: to.y - 0.5, text: '躲开', color: '#bfe9ff', life: 0.6, max: 0.6 });
	}
	const crit = from?.side === 0 && f.rand() < f.team.crit + from.critBonus;
	let real = hurt * (crit ? 1.8 : 1) * (from?.side === 0 && to.boss ? f.team.giant : 1) * (to.mark > 0 ? 1.35 : 1) * (from && from.might > 0 ? 1.25 : 1) * (to.side === 0 ? 1 - f.team.soak : 1) * (spell ? 1 : 30 / (30 + to.armor)) * (1 + Math.max(0, f.t - 22) * 0.07);
	if (to.spikes > 0 && from && from !== to) {
		const back = real * 0.5;
		real -= back;
		from.hp -= back;
		from.flash = 0.1;
	}
	const soaked = Math.min(to.shield, real);
	to.shield -= soaked;
	to.hp -= real - soaked;
	to.taken += real;
	to.flash = 0.09;
	to.mana += 6;
	if (from) from.dealt += real;
	if (from?.side === 0 && f.team.leech && !from.dead) {
		const beforeHp = from.hp;
		from.hp = Math.min(from.max, from.hp + real * f.team.leech);
		from.healed += Math.max(0, from.hp - beforeHp);
	}
	if (crit) spark(f, { kind: 'word', x: to.x, y: to.y - 0.5, text: String(Math.round(real)), color: '#ffd25e', life: 0.6, max: 0.6 });
	for (const one of [to, from]) if (one && one.hp <= 0 && !one.dead) {
		one.dead = true;
		spark(f, { kind: 'ring', x: one.x, y: one.y, color: '#fff3c4', r: 0.7 });
		f.sounds.push('kill');
		if (one === to && from && !from.dead && from.manaOnKill > 0) from.mana = Math.min(from.need, from.mana + from.manaOnKill);
	}
}
function cast(f: Fight, u: Fighter) {
	const foes = f.all.filter((o) => !o.dead && o.side !== u.side);
	const pals_ = f.all.filter((o) => !o.dead && o.side === u.side);
	if (!foes.length) return;
	const near = [...foes].sort((a, b) => far(a, u) - far(b, u));
	const crowd = [...foes].sort((a, b) => foes.filter((o) => far(o, b) < 1.4).length - foes.filter((o) => far(o, a) < 1.4).length)[0];
	const power = starUp(Math.max(1, u.star)) * f.team.spell * u.spellBonus;
	const area = (x: number, y: number, r: number, hurt: number, color: string) => {
		spark(f, { kind: 'ring', x, y, r, color, life: 0.5, max: 0.5 });
		for (const o of foes) if (Math.hypot(o.x - x, o.y - y) < r) strike(f, u, o, hurt, true);
	};
	f.sounds.push('ult');
	if (u.boss) {
		area(near[0].x, near[0].y, 1.5, u.hurt * 1.5, '#ff7a6a');
		return;
	}
	if (u.markOnCast && near[0]) near[0].mark = Math.max(near[0].mark, 4);
	spark(f, { kind: 'word', x: u.x, y: u.y - 0.8, text: members[u.who].skill, color: '#fff', life: 0.9, max: 0.9 });
	switch (u.who) {
		case 0:
			for (const o of pals_) o.might = 6;
			break;
		case 1:
			for (let i = 0; i < 3; i++) strike(f, u, near[0], u.hurt * 1.15 * f.team.spell, true);
			spark(f, { kind: 'ring', x: near[0].x, y: near[0].y, color: '#ff8a50', r: 0.8 });
			break;
		case 2:
			[...foes].sort((a, b) => b.hp - a.hp)[0].mark = 6;
			strike(f, u, near[0], 110 * power, true);
			break;
		case 3:
			u.spikes = 4;
			u.shield += 120 * power;
			u.healed += 120 * power;
			break;
		case 4: {
			const hurt = pals_.sort((a, b) => a.hp / a.max - b.hp / b.max)[0];
			const beforeHp = hurt.hp;
			hurt.hp = Math.min(hurt.max, hurt.hp + 230 * power);
			u.healed += Math.max(0, hurt.hp - beforeHp);
			spark(f, { kind: 'heal', x: hurt.x, y: hurt.y, color: '#7be08a', life: 0.7, max: 0.7 });
			break;
		}
		case 5:
			area(crowd.x, crowd.y, 1.4, 90 * power, '#ff8ac0');
			for (const o of foes) if (far(o, crowd) < 1.4) o.stun = o.boss ? 0.8 : 1.6;
			break;
		case 6:
			for (const o of pals_) if (far(o, u) < 1.7) {
				o.shield += 190 * power;
				u.healed += 190 * power;
			}
			spark(f, { kind: 'ring', x: u.x, y: u.y, color: '#9fc4ff', r: 1.7, life: 0.5, max: 0.5 });
			break;
		case 7: {
			let from = u;
			for (const o of near.slice(0, 4)) {
				spark(f, { kind: 'shot', x: from.x, y: from.y, tx: o.x, ty: o.y, color: '#6ad8ff', life: 0.3, max: 0.3 });
				strike(f, u, o, 125 * power, true);
				from = o;
			}
			break;
		}
		case 8:
			for (const o of pals_) o.haste = 5;
			break;
		case 9:
			spark(f, { kind: 'star', x: crowd.x, y: crowd.y, life: 0.6, max: 0.6 });
			area(crowd.x, crowd.y, 1.7, 230 * power, '#c79bff');
			break;
		case 10:
			for (const o of near.slice(0, 3)) {
				spark(f, { kind: 'shot', x: u.x, y: u.y, tx: o.x, ty: o.y, color: '#ffb347', life: 0.25, max: 0.25 });
				strike(f, u, o, 105 * power, true);
			}
			break;
		case 12:
			area(near[0].x, near[0].y, 1.2, 60 * power, '#9fe870');
			for (const o of foes) if (far(o, near[0]) < 1.2) o.stun = o.boss ? 0.6 : 1.2;
			break;
		case 13: {
			const worst = [...foes].sort((a, b) => b.dealt - a.dealt)[0];
			spark(f, { kind: 'shot', x: u.x, y: u.y, tx: worst.x, ty: worst.y, color: '#ffe066', life: 0.3, max: 0.3 });
			strike(f, u, worst, 190 * power, true);
			worst.mark = 4;
			break;
		}
		case 14: {
			const weak = [...foes].sort((a, b) => a.hp - b.hp)[0];
			spark(f, { kind: 'ring', x: weak.x, y: weak.y, color: '#6affc0', r: 0.8 });
			strike(f, u, weak, 270 * power, true);
			if (weak.dead) u.mana = u.need;
			break;
		}
		case 15:
			for (const o of pals_) {
				const beforeHp = o.hp;
				o.hp = Math.min(o.max, o.hp + 100 * power);
				u.healed += Math.max(0, o.hp - beforeHp);
				spark(f, { kind: 'heal', x: o.x, y: o.y, color: '#7be08a', life: 0.6, max: 0.6 });
			}
			break;
		case 16:
			for (const o of near.slice(0, 2)) {
				spark(f, { kind: 'shot', x: u.x, y: u.y, tx: o.x, ty: o.y, color: '#ff9be0', life: 0.25, max: 0.25 });
				strike(f, u, o, 130 * power, true);
				o.stun = o.boss ? 0.4 : 0.9;
			}
			break;
		case 17:
			u.haste = 5;
			u.shield += 110 * power;
			u.healed += 110 * power;
			break;
		case 18:
			for (const o of pals_) {
				o.might = Math.max(o.might, 5);
				o.haste = Math.max(o.haste, 5);
				if (o !== u) o.mana += 20 * f.team.spell;
			}
			spark(f, { kind: 'ring', x: u.x, y: u.y, color: '#ffd25e', r: 2.2, life: 0.6, max: 0.6 });
			break;
		case 19:
			spark(f, { kind: 'star', x: crowd.x, y: crowd.y, life: 0.6, max: 0.6 });
			for (const o of foes) {
				strike(f, u, o, 180 * power, true);
				o.mark = 4;
			}
			break;
		default:
			area(near[0].x, near[0].y, 1.3, u.max * 0.16 * f.team.spell, '#8f9bff');
	}
}
export function stepFight(f: Fight, dt: number) {
	if (f.over) return;
	f.t += dt;
	for (const x of f.fx) x.life -= dt;
	f.fx = f.fx.filter((x) => x.life > 0);
	for (const u of f.all) {
		if (u.dead) continue;
		for (const key of ['flash', 'mark', 'spikes', 'might', 'haste', 'lunge'] as const) u[key] = Math.max(0, u[key] - dt);
		const regen = (u.side === 0 ? f.team.regen : 0) + u.regenRate;
		if (regen) u.hp = Math.min(u.max, u.hp + u.max * regen * dt);
		if (u.stun > 0) {
			u.stun -= dt;
			continue;
		}
		let aim = f.all.find((o) => o.id === u.aim && !o.dead);
		if (!aim || far(aim, u) > u.range + 0.6) {
			aim = f.all.filter((o) => !o.dead && o.side !== u.side).sort((a, b) => far(a, u) - far(b, u))[0];
			u.aim = aim?.id ?? 0;
		}
		if (!aim) continue;
		const d = far(aim, u);
		const reach = u.range + 0.15 + (aim.boss ? 0.25 : 0);
		if (d > reach) {
			const go = 1.7 * dt;
			let vx = (aim.x - u.x) / d;
			let vy = (aim.y - u.y) / d;
			for (const o of f.all) {
				if (o === u || o.dead) continue;
				const gap = far(o, u);
				if (gap < 0.75 && gap > 0.01) {
					vx += ((u.x - o.x) / gap) * 0.9;
					vy += ((u.y - o.y) / gap) * 0.6;
				}
			}
			u.x = Math.max(0.3, Math.min(COLS - 0.3, u.x + vx * go));
			u.y = Math.max(0.3, Math.min(ROWS * 2 - 0.3, u.y + vy * go));
			continue;
		}
		if (u.mana >= u.need) {
			u.mana = 0;
			cast(f, u);
			continue;
		}
		u.cd -= dt * (u.haste > 0 ? 1.4 : 1);
		if (u.cd > 0) continue;
		u.cd = u.every;
		u.mana += 12 + u.manaOnHit;
		u.lunge = 0.18;
		if (u.range > 1) spark(f, { kind: 'shot', x: u.x, y: u.y - 0.2, tx: aim.x, ty: aim.y - 0.1, color: u.side ? '#ff8a7a' : '#ffe066', life: 0.18, max: 0.18 });
		else spark(f, { kind: 'hit', x: (u.x + aim.x) / 2, y: (u.y + aim.y) / 2, life: 0.15, max: 0.15 });
		f.sounds.push(u.range > 1 ? 'shoot' : 'hit');
		strike(f, u, aim, u.hurt);
	}
	const alive = (side: number) => f.all.some((u) => u.side === side && !u.dead);
	if (!alive(1)) f.over = 1;
	else if (!alive(0) || f.t > FIGHT_SECONDS) f.over = 2;
	if (f.over) f.sounds.push(f.over === 1 ? 'level' : 'lose');
}

export const payOf = (g: Game) => (g.wins ? Math.round((20 + g.wins * 13 + (g.round >= ROUNDS ? 160 : 0)) * rankOf(g.rank ?? 1).pay) : 0) - g.paid;

export interface ShopHint {
	starUp: 0 | 2 | 3;
	pair: boolean;
	bondLabel: string;
	badge: string;
}

/** Highlights shop offers that immediately merge to 2★/3★, activate/upgrade a board bond, or make a pair. */
export function shopHintOf(g: Game, who: number): ShopHint {
	if (who < 0 || !members[who]) return { starUp: 0, pair: false, bondLabel: '', badge: '' };
	const star1 = g.units.filter((u) => u.who === who && u.star === 1).length;
	const star2 = g.units.filter((u) => u.who === who && u.star === 2).length;
	const starUp: 0 | 2 | 3 = star1 >= 2 && star2 >= 2 ? 3 : star1 >= 2 ? 2 : 0;
	const pair = starUp === 0 && star1 === 1;
	let bondLabel = '';
	const board = onBoard(g);
	if (!board.some((u) => u.who === who)) {
		const before = new Map(bondsOf(board).map((b) => [b.id, b.on]));
		const after = bondsOf([...board, { id: -1, who, star: 1, x: 0, y: 0 }]);
		const gained = after.find((b) => b.on > (before.get(b.id) ?? 0));
		if (gained) {
			const prev = before.get(gained.id) ?? 0;
			const shortName = gained.name.endsWith('小队') ? gained.name.slice(0, -2) : gained.name;
			bondLabel = `${prev > 0 ? '升' : '亮'}${shortName}`;
		}
	}
	const badge =
		starUp === 3 ? '升3★!' : starUp === 2 ? '升2★' : bondLabel ? bondLabel : pair ? '成对' : '';
	return { starUp, pair, bondLabel, badge };
}

export interface FightReportRow {
	id: number;
	who: number;
	name: string;
	star: number;
	dealt: number;
	taken: number;
	healed: number;
	sharePct: number;
	alive: boolean;
	mvp: boolean;
}

/** Post-round ally damage/tank/heal breakdown so auto-battler rounds give clear tactical feedback. */
export function fightReportOf(f: Fight): FightReportRow[] {
	const allies = f.all.filter((u) => u.side === 0);
	if (!allies.length) return [];
	const totalDealt = allies.reduce((sum, u) => sum + Math.max(0, u.dealt), 0);
	const sorted = [...allies].sort(
		(a, b) => b.dealt - a.dealt || b.healed - a.healed || b.taken - a.taken || a.id - b.id
	);
	return sorted.map((u, idx) => ({
		id: u.id,
		who: u.who,
		name: members[u.who]?.name ?? `队员`,
		star: u.star,
		dealt: Math.round(Math.max(0, u.dealt)),
		taken: Math.round(Math.max(0, u.taken)),
		healed: Math.round(Math.max(0, u.healed)),
		sharePct: totalDealt > 0 ? Math.round((Math.max(0, u.dealt) / totalDealt) * 100) : 0,
		alive: !u.dead,
		mvp: idx === 0 && (u.dealt > 0 || u.healed > 0)
	}));
}
