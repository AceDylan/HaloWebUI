/**
 * 塔防 rules: no DOM, no clock of its own. The whole round is plain data, so it can be put away as
 * JSON when a report comes in and picked up again.
 */
import {
	CHIP_EVERY,
	CHIP_MOST,
	chips,
	COLS,
	foeRows,
	GOLD_FOE,
	LEVEL_MOST,
	maps,
	power,
	rangeOf,
	researchOf,
	ROWS,
	tiers,
	towerOf,
	waveHp,
	waveOf,
	type ChipId,
	type FoeRow,
	type Mode,
	type Spawn,
	type TowerId
} from './tower-data';
import {
	hasAdjacentKind,
	hasCrossfire,
	sortTargets,
	towerSupportOf,
	type TargetMode,
	type TowerSupportId
} from './tower-synergy';

export interface Setup {
	mode: Mode;
	map: number;
	seed: number;
	pilot: number;
	/** tasks really done make the pilot's level: +1% damage each */
	pilotLevel: number;
	waves: number;
	energy: number;
	research: Partial<Record<TowerId, number>>;
	/** how hard: an index into tiers */
	tier?: number;
	/** scheduled tasks whose last run failed: each makes the swarm sturdier while it stands */
	nests?: number;
	/** turrets there are, so that no chip comes for one there is not */
	arsenal?: TowerId[];
	/** optional HaloWebUI real-work support chosen before launching */
	support?: TowerSupportId;
}
export interface Foe {
	id: number;
	k: number;
	boss: number;
	path: number;
	/** cells walked */
	d: number;
	hp: number;
	max: number;
	speed: number;
	armor: number;
	pay: number;
	slow: number;
	slowBy: number;
	stun: number;
	soft: number;
	/** spotted by a drone: cannon/rocket deal +18% damage */
	marked?: number;
	flash: number;
	x: number;
	y: number;
	small: boolean;
	dead: boolean;
}
export interface Tower {
	id: number;
	k: TowerId;
	x: number;
	y: number;
	lv: number;
	cd: number;
	/** seconds knocked out */
	off: number;
	aim: number;
	heat: number;
	/** where it last fired: for the picture */
	turn: number;
	kick: number;
	/** optional target priority mode; defaults to 'first' */
	target?: TargetMode;
}
export interface Shot {
	kind: 'ball' | 'rocket' | 'drone';
	x: number;
	y: number;
	to: number;
	tx: number;
	ty: number;
	hurt: number;
	speed: number;
	lv: number;
}
export type Mark =
	| { kind: 'beam'; x: number; y: number; tx: number; ty: number; life: number; color: string; w: number }
	| { kind: 'bolt'; dots: Array<[number, number]>; life: number }
	| { kind: 'ring'; x: number; y: number; r: number; life: number; color: string }
	| { kind: 'text'; x: number; y: number; text: string; life: number; color: string };
export interface Burn { x: number; y: number; r: number; left: number; hurt: number }

export interface Round {
	setup: Setup;
	state: 'play' | 'won' | 'lost';
	t: number;
	wave: number;
	/** seconds until the next wave comes by itself */
	wait: number;
	queue: Spawn[];
	since: number;
	energy: number;
	core: number;
	coreMax: number;
	foes: Foe[];
	towers: Tower[];
	shots: Shot[];
	burns: Burn[];
	marks: Mark[];
	bombs: Array<{ x: number; y: number; t: number }>;
	charge: number;
	slowAll: number;
	rush: number;
	kills: number;
	bosses: number;
	merges: number;
	ids: number;
	chance: number;
	sounds: string[];
	chips?: Partial<Record<ChipId, number>>;
	/** three to choose from; nothing moves until one is */
	offer?: ChipId[] | null;
	/** waves behind us, and how many times a chip was offered for them: calling early loses none */
	held?: number;
	dealt?: number;
	/** remaining chip rerolls granted by HaloWebUI real-work support */
	rerolls?: number;
}

export const CORE = 20;
export const SKILL_KILLS = 32;
export const WAIT = 7;
export const BOSS_EVERY = 4;
const bossEvery = (round: Round) => (round.setup.mode === 'quick' ? BOSS_EVERY : 5);

export function start(setup: Setup): Round {
	const sup = towerSupportOf(setup.support);
	const coreMax = CORE + (sup?.core ?? 0);
	return {
		setup,
		state: 'play',
		t: 0,
		wave: 0,
		wait: 12,
		queue: [],
		since: 0,
		energy: setup.energy + (sup?.energy ?? 0),
		core: coreMax,
		coreMax,
		foes: [],
		towers: [],
		shots: [],
		burns: [],
		marks: [],
		bombs: [],
		charge: sup?.charge ?? 0,
		slowAll: 0,
		rush: 0,
		kills: 0,
		bosses: 0,
		merges: 0,
		ids: 1,
		chance: setup.seed % 2147483647 || 1,
		sounds: [],
		chips: {},
		offer: null,
		rerolls: sup?.rerolls ?? 0
	};
}
const chipped = (round: Round, id: ChipId) => round.chips?.[id] ?? 0;
export const NEST_HP = 0.08;
const toughness = (round: Round) => waveHp(round.wave, round.setup.mode === 'campaign' ? maps[round.setup.map].mul : 1) * (tiers[round.setup.tier ?? 0] ?? tiers[0]).hp * (1 + NEST_HP * (round.setup.nests ?? 0));
/** Chance kept as a number in the round, so a round picked up again goes on as it would have. */
function chance(round: Round): number {
	round.chance = (round.chance * 48271) % 2147483647;
	return round.chance / 2147483647;
}

// ---- the road ----
const lengths = new Map<string, number[]>();
function legsOf(map: number, path: number): number[] {
	const key = `${map}.${path}`;
	let legs = lengths.get(key);
	if (!legs) {
		const dots = maps[map].paths[path];
		legs = [0];
		for (let i = 1; i < dots.length; i++) legs.push(legs[i - 1] + Math.abs(dots[i][0] - dots[i - 1][0]) + Math.abs(dots[i][1] - dots[i - 1][1]));
		lengths.set(key, legs);
	}
	return legs;
}
export const roadLength = (map: number, path: number) => legsOf(map, path).at(-1)!;
export function spotAt(map: number, path: number, d: number): { x: number; y: number } {
	const legs = legsOf(map, path);
	const dots = maps[map].paths[path];
	let i = 1;
	while (i < legs.length - 1 && d > legs[i]) i++;
	const k = Math.max(0, Math.min(1, (d - legs[i - 1]) / (legs[i] - legs[i - 1] || 1)));
	return { x: dots[i - 1][0] + (dots[i][0] - dots[i - 1][0]) * k + 0.5, y: dots[i - 1][1] + (dots[i][1] - dots[i - 1][1]) * k + 0.5 };
}
const roads = new Map<number, Set<number>>();
export function roadCells(map: number): Set<number> {
	let set = roads.get(map);
	if (!set) {
		set = new Set();
		maps[map].paths.forEach((_, p) => {
			for (let d = 0; d <= roadLength(map, p); d += 0.5) {
				const s = spotAt(map, p, d);
				if (s.x > 0 && s.y > 0 && s.x < COLS && s.y < ROWS) set!.add(Math.floor(s.y) * COLS + Math.floor(s.x));
			}
		});
		roads.set(map, set);
	}
	return set;
}
export const canStand = (round: Round, x: number, y: number) =>
	x >= 0 &&
	y >= 0 &&
	x < COLS &&
	y < ROWS &&
	!roadCells(round.setup.map).has(y * COLS + x) &&
	!maps[round.setup.map].rocks.some(([rx, ry]) => rx === x && ry === y) &&
	!round.towers.some((t) => t.x === x && t.y === y);

// ---- what the player does ----
function offer(round: Round, held = round.held ?? 0) {
	round.held = held;
	if (Math.floor(held / CHIP_EVERY) <= (round.dealt ?? 0)) return;
	round.dealt = (round.dealt ?? 0) + 1;
	const { arsenal } = round.setup;
	const left = chips.filter((c) => chipped(round, c.id) < CHIP_MOST && (!c.needs || !arsenal || arsenal.includes(c.needs))).map((c) => c.id);
	const out: ChipId[] = [];
	while (out.length < 3 && left.length) out.push(left.splice(Math.floor(chance(round) * left.length), 1)[0]);
	round.offer = out.length ? out : null;
	if (round.offer) round.sounds.push('gem');
}
/** One chip more to pick, beside those of every third wave: what a 真事卡 brings. */
export function extraOffer(round: Round) {
	if (round.offer || round.state !== 'play') return;
	const { held, dealt } = round;
	round.dealt = 0;
	offer(round, CHIP_EVERY);
	round.held = held;
	round.dealt = dealt;
}
export function choose(round: Round, id: ChipId): boolean {
	if (!round.offer?.includes(id)) return false;
	round.chips = { ...round.chips, [id]: chipped(round, id) + 1 };
	round.offer = null;
	if (id === 'core') {
		round.coreMax += 4;
		round.core = Math.min(round.coreMax, round.core + 6);
	}
	round.sounds.push('level');
	offer(round);
	return true;
}
export function rerollOffer(round: Round): boolean {
	if (!round.offer || round.state !== 'play' || (round.rerolls ?? 0) <= 0) return false;
	const prev = new Set(round.offer);
	const { arsenal } = round.setup;
	const eligible = chips
		.filter((c) => chipped(round, c.id) < CHIP_MOST && (!c.needs || !arsenal || arsenal.includes(c.needs)))
		.map((c) => c.id);
	const fresh = eligible.filter((id) => !prev.has(id));
	const pool = fresh.length >= 3 ? [...fresh] : [...eligible];
	const out: ChipId[] = [];
	while (out.length < 3 && pool.length) out.push(pool.splice(Math.floor(chance(round) * pool.length), 1)[0]);
	if (!out.length) return false;
	round.rerolls = (round.rerolls ?? 0) - 1;
	round.offer = out;
	round.sounds.push('tap');
	return true;
}
export function setTarget(tower: Tower, mode: TargetMode) {
	tower.target = mode;
	// a beam holds on to what it has: let go, so that the new order counts at once
	tower.aim = 0;
}
export const costOf = (round: Round, k: TowerId) => Math.round(towerOf(k).cost * Math.pow(0.85, chipped(round, 'thrift')));
export function place(round: Round, k: TowerId, x: number, y: number): Tower | null {
	const cost = costOf(round, k);
	if (round.state !== 'play' || round.energy < cost || !canStand(round, x, y)) return null;
	round.energy -= cost;
	const tower: Tower = { id: round.ids++, k, x, y, lv: 1, cd: 0.3, off: 0, aim: 0, heat: 0, turn: 0, kick: 0 };
	round.towers.push(tower);
	round.sounds.push('snap');
	return tower;
}
export const canMerge = (a: Tower, b: Tower) => a !== b && a.k === b.k && a.lv === b.lv && a.lv < LEVEL_MOST;
export function merge(round: Round, from: Tower, into: Tower): boolean {
	if (!canMerge(from, into)) return false;
	into.lv++;
	into.cd = 0;
	round.towers = round.towers.filter((t) => t !== from);
	round.merges++;
	round.marks.push({ kind: 'ring', x: into.x + 0.5, y: into.y + 0.5, r: 1.3, life: 0.5, color: '#ffc83d' });
	round.sounds.push('match');
	return true;
}
export function shift(round: Round, tower: Tower, x: number, y: number): boolean {
	if (!canStand(round, x, y)) return false;
	tower.x = x;
	tower.y = y;
	tower.off = Math.max(tower.off, 1);
	round.sounds.push('snap');
	return true;
}
export const refund = (t: Tower, round?: Round) => Math.round((round ? costOf(round, t.k) : towerOf(t.k).cost) * 2 ** (t.lv - 1) * 0.7);
export function sell(round: Round, tower: Tower) {
	round.energy += refund(tower, round);
	round.towers = round.towers.filter((t) => t !== tower);
	round.sounds.push('coin');
}
/** The next wave now: each second not waited for is worth energy. */
export function callWave(round: Round) {
	if (round.state !== 'play' || round.offer || round.queue.length || (round.setup.waves && round.wave >= round.setup.waves)) return;
	if (round.wave) round.energy += Math.round(Math.max(0, round.wait) * 2);
	round.energy += Math.min(60, Math.round(round.energy * 0.12 * chipped(round, 'interest')));
	round.wave++;
	round.queue = waveOf(round.setup.seed, round.wave, maps[round.setup.map], bossEvery(round));
	round.since = 0;
	round.wait = WAIT;
	offer(round, round.wave - 1);
	round.sounds.push(round.queue.some((s) => s.boss >= 0) ? 'boss' : 'bite');
}
export function skill(round: Round): boolean {
	if (round.charge < 1 || round.state !== 'play') return false;
	round.charge = 0;
	round.sounds.push('ult');
	if (round.setup.pilot === 0) round.slowAll = 6;
	else if (round.setup.pilot === 1) {
		round.core = Math.min(round.coreMax, round.core + 4);
		round.rush = 6;
	} else {
		const front = [...round.foes].sort((a, b) => b.d - a.d);
		for (let i = 0; i < 6; i++) {
			const f = front[Math.min(front.length - 1, i * 2)];
			if (f) round.bombs.push({ x: f.x + (chance(round) - 0.5) * 0.8, y: f.y + (chance(round) - 0.5) * 0.8, t: 0.4 + i * 0.22 });
		}
	}
	return true;
}

// ---- time ----
const rowOf = (k: number): FoeRow => (k === GOLD_FOE.k ? GOLD_FOE : foeRows.find((f) => f.k === k)!);
function spawn(round: Round, s: Spawn, at = 0, small = false) {
	const row = rowOf(s.k);
	const { map } = round.setup;
	const boss = s.boss >= 0;
	const hp = toughness(round) * (boss ? 17 : row.hp) * (small ? 0.35 : 1);
	const spot = spotAt(map, s.path, at);
	round.foes.push({
		id: round.ids++,
		k: s.k,
		boss: s.boss,
		path: s.path,
		d: at,
		hp,
		max: hp,
		speed: boss ? 0.42 : row.speed * (small ? 1.25 : 1),
		armor: (boss ? 3 : row.armor) * (1 + round.wave * 0.12),
		pay: boss ? 60 : small ? 2 : row.pay,
		slow: 0,
		slowBy: 0,
		stun: 0,
		soft: 0,
		marked: 0,
		flash: 0,
		x: spot.x,
		y: spot.y,
		small,
		dead: false
	});
}
const traitOf = (f: Foe) => (f.boss >= 0 ? undefined : rowOf(f.k).trait);

function wound(
	round: Round,
	foe: Foe,
	hurt: number,
	how: { pierce?: boolean; quiet?: boolean; shatter?: boolean; spotter?: boolean } = {}
) {
	if (foe.dead) return;
	const sup = towerSupportOf(round.setup.support);
	const armor = how.pierce ? 0 : foe.armor * Math.pow(0.6, chipped(round, 'pierce'));
	const lucky = !how.quiet && chipped(round, 'crit') && chance(round) < 0.08 * chipped(round, 'crit') ? 3 : 1;
	const shatterMul = how.shatter && (foe.slow > 0 || foe.stun > 0) ? 1.2 : 1;
	const spotterMul = how.spotter && (foe.marked ?? 0) > 0 ? 1.18 : 1;
	const vipMul = foe.boss >= 0 || traitOf(foe) === 'gold' ? 1 + (sup?.bossDmg ?? 0) : 1;
	const real =
		Math.max(hurt * 0.15, hurt - armor) *
		lucky *
		(foe.boss >= 0 ? 1 + 0.35 * chipped(round, 'boss') : 1) *
		(foe.soft > 0 ? 1.2 : 1) *
		shatterMul *
		spotterMul *
		vipMul;
	foe.hp -= real;
	if (!how.quiet) foe.flash = 0.08;
	if (foe.hp > 0) return;
	foe.dead = true;
	round.kills++;
	round.energy += foe.pay * (1 + 0.25 * chipped(round, 'bounty'));
	round.charge = Math.min(1, round.charge + (foe.boss >= 0 ? 0.4 : 1 / SKILL_KILLS) * (1 + 0.4 * chipped(round, 'charge')));
	round.sounds.push(foe.boss >= 0 ? 'boom' : 'kill');
	round.marks.push({ kind: 'ring', x: foe.x, y: foe.y, r: foe.boss >= 0 ? 1.8 : 0.5, life: 0.3, color: '#fff3c4' });
	if (foe.pay >= 20) round.marks.push({ kind: 'text', x: foe.x, y: foe.y - 0.4, text: `+${foe.pay}`, life: 1, color: '#ffe066' });
	if (foe.boss >= 0) round.bosses++;
	const trait = traitOf(foe);
	if (trait === 'split' && !foe.small) for (const back of [0, 0.35]) spawn(round, { at: 0, k: foe.k, boss: -1, path: foe.path }, Math.max(0, foe.d - back), true);
	if (trait === 'burst') {
		for (const t of round.towers) if (Math.hypot(t.x + 0.5 - foe.x, t.y + 0.5 - foe.y) < 1.7) t.off = Math.max(t.off, 1.6);
		round.marks.push({ kind: 'ring', x: foe.x, y: foe.y, r: 1.7, life: 0.4, color: '#ff8a6a' });
	}
}
function blast(
	round: Round,
	x: number,
	y: number,
	r: number,
	hurt: number,
	how: { shatter?: boolean; spotter?: boolean } = {}
) {
	for (const f of round.foes) if (Math.hypot(f.x - x, f.y - y) < r + (f.boss >= 0 ? 0.5 : 0.2)) wound(round, f, hurt, how);
	round.marks.push({ kind: 'ring', x, y, r, life: 0.35, color: '#ffb347' });
	round.sounds.push('boom');
}

function fire(round: Round, tower: Tower, dt: number) {
	const kind = towerOf(tower.k);
	const sup = towerSupportOf(round.setup.support);
	const { pilotLevel, research } = round.setup;
	const hasFrost = round.towers.some((t) => t.k === 'frost');
	const might = kind.hurt * power(tower.lv) * (1 + researchOf(research[tower.k] ?? 0)) * (1 + pilotLevel * 0.01) * (1 + 0.15 * chipped(round, 'might')) * (round.core < round.coreMax / 2 ? 1 + 0.4 * chipped(round, 'last') : 1);
	const range = rangeOf(tower.k, tower.lv) + chipped(round, 'reach') / 3 + (sup?.range ?? 0);
	const cx = tower.x + 0.5;
	const cy = tower.y + 0.5;
	const near = round.foes.filter((f) => !f.dead && f.d > 0.3 && Math.hypot(f.x - cx, f.y - cy) <= range);
	const quick =
		(round.rush > 0 ? 1.7 : 1) *
		(1 + 0.12 * chipped(round, 'quick')) *
		(hasCrossfire(round.towers, tower) ? 1.1 : 1);
	tower.kick = Math.max(0, tower.kick - dt * 5);
	if (tower.k === 'laser') {
		let aim = near.find((f) => f.id === tower.aim);
		if (!aim) {
			aim = tower.target
				? sortTargets(near, tower.target, traitOf)[0]
				: near.sort((a, b) => b.hp - a.hp || b.d - a.d)[0];
			tower.aim = aim?.id ?? 0;
			tower.heat = 0;
		}
		if (!aim) return;
		const overcharge = hasAdjacentKind(round.towers, tower, 'tesla') ? 1.35 : 1;
		tower.heat = Math.min(1, tower.heat + dt * (tower.lv >= 3 ? 0.7 : 0.35) * (1 + chipped(round, 'heat')) * overcharge);
		const hurt = might * (1 + 0.2 * chipped(round, 'heat')) * (1 + tower.heat * 2) * dt * quick;
		// a beam is thousands of small hits: armour takes its share of each second, not of each
		const eats = 1 - Math.min(0.6, aim.armor / (might + aim.armor * 2));
		wound(round, aim, hurt * eats, { pierce: true, quiet: true, shatter: hasFrost });
		if (tower.lv >= 5) {
			const next = near.filter((f) => f !== aim && !f.dead).sort((a, b) => Math.hypot(a.x - aim!.x, a.y - aim!.y) - Math.hypot(b.x - aim!.x, b.y - aim!.y))[0];
			if (next) {
				wound(round, next, hurt * 0.6, { pierce: true, quiet: true, shatter: hasFrost });
				round.marks.push({ kind: 'beam', x: aim.x, y: aim.y, tx: next.x, ty: next.y, life: 0.02, color: kind.color, w: 2 });
			}
		}
		tower.turn = Math.atan2(aim.y - cy, aim.x - cx);
		round.marks.push({ kind: 'beam', x: cx, y: cy - 0.35, tx: aim.x, ty: aim.y, life: 0.02, color: kind.color, w: 2 + tower.heat * 3 + tower.lv * 0.4 });
		return;
	}
	tower.cd -= dt * quick;
	if (tower.cd > 0 || !near.length) return;
	const ordered = sortTargets(near, tower.target, traitOf);
	const first = ordered[0];
	tower.cd = kind.every;
	tower.kick = 1;
	tower.turn = Math.atan2(first.y - cy, first.x - cx);
	if (tower.k === 'cannon') {
		for (let i = 0; i < (tower.lv >= 3 ? 2 : 1) + chipped(round, 'shells'); i++) {
			const aim = ordered[i] ?? first;
			const lucky = tower.lv >= 5 && chance(round) < 0.15;
			round.shots.push({ kind: 'ball', x: cx + (i ? 0.15 : -0.05), y: cy - 0.3, to: aim.id, tx: aim.x, ty: aim.y, hurt: might * (lucky ? 3 : 1), speed: 11, lv: tower.lv });
		}
		round.sounds.push('shoot');
	} else if (tower.k === 'frost') {
		for (const f of ordered) {
			if (traitOf(f) === 'fly') continue;
			f.slow = 1.6;
			f.slowBy = Math.max(f.slow > 0 ? f.slowBy : 0, Math.min(0.68 + chipped(round, 'chill') * 0.04, 0.32 + tower.lv * 0.07 + chipped(round, 'chill') * 0.08)) * (f.boss >= 0 ? 0.6 : 1);
			if (tower.lv >= 3) f.soft = 1.6;
			if (tower.lv >= 5 && f.boss < 0 && chance(round) < 0.14) f.stun = 0.8;
			wound(round, f, might * (1 + chipped(round, 'chill')), { pierce: true });
		}
		round.marks.push({ kind: 'ring', x: cx, y: cy, r: range, life: 0.4, color: '#bfe4ff' });
	} else if (tower.k === 'drone') {
		for (let i = 0; i < (tower.lv >= 3 ? 2 : 1) + chipped(round, 'swarm'); i++) {
			const aim = ordered[i] ?? first;
			const hurt = might * (traitOf(aim) === 'fly' ? 2 : 1) * (tower.lv >= 5 ? 1.5 : 1);
			round.shots.push({ kind: 'drone', x: cx, y: cy - 0.5, to: aim.id, tx: aim.x, ty: aim.y, hurt, speed: 7, lv: tower.lv });
		}
	} else if (tower.k === 'rocket') {
		// where the crowd is, or follow player's explicit target priority
		const crowd = tower.target && tower.target !== 'first'
			? first
			: ordered.slice(0, 8).map((f) => ({ f, n: ordered.filter((o) => Math.hypot(o.x - f.x, o.y - f.y) < 1.1).length })).sort((a, b) => b.n - a.n)[0].f;
		round.shots.push({ kind: 'rocket', x: cx, y: cy - 0.4, to: crowd.id, tx: crowd.x, ty: crowd.y, hurt: might, speed: 5.5, lv: tower.lv });
		round.sounds.push('shoot');
	} else {
		const hops = 3 + (tower.lv >= 3 ? 2 : 0) + chipped(round, 'storm') * 2;
		const dots: Array<[number, number]> = [[cx, cy - 0.6]];
		const met = new Set<Foe>();
		let at: Foe | undefined = first;
		for (let i = 0; at && i < hops; i++) {
			met.add(at);
			dots.push([at.x, at.y]);
			const superc: boolean = hasFrost && (at.slow > 0 || at.stun > 0);
			wound(round, at, might * Math.pow(0.88, i) * (superc ? 1.18 : 1), { pierce: true });
			if (tower.lv >= 5 && at.boss < 0) at.stun = Math.max(at.stun, 0.35);
			const from: Foe = at;
			const hopDist: number = superc ? 2.3 : 1.9;
			at = round.foes.filter((f) => !f.dead && !met.has(f) && Math.hypot(f.x - from.x, f.y - from.y) < hopDist).sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y))[0];
		}
		round.marks.push({ kind: 'bolt', dots, life: 0.16 });
		round.sounds.push('zap');
	}
}

export function step(round: Round, dt: number) {
	if (round.state !== 'play' || round.offer) return;
	round.t += dt;
	round.slowAll = Math.max(0, round.slowAll - dt);
	round.rush = Math.max(0, round.rush - dt);
	for (const m of round.marks) m.life -= dt;
	round.marks = round.marks.filter((m) => m.life > 0);

	if (round.queue.length) {
		round.since += dt;
		while (round.queue.length && round.queue[0].at <= round.since) spawn(round, round.queue.shift()!);
	} else if (!round.setup.waves || round.wave < round.setup.waves) {
		if (!round.foes.length || !round.wave) round.wait -= dt;
		else round.wait -= dt * 0.35;
		if (round.wait <= 0) callWave(round);
	}

	for (const f of round.foes) {
		f.flash = Math.max(0, f.flash - dt);
		f.slow = Math.max(0, f.slow - dt);
		f.soft = Math.max(0, f.soft - dt);
		if (f.marked) f.marked = Math.max(0, f.marked - dt);
		if (!f.slow) f.slowBy = 0;
		if (f.stun > 0) {
			f.stun -= dt;
			continue;
		}
		f.d += f.speed * (1 - f.slowBy) * (round.slowAll > 0 ? 0.3 : 1) * dt;
		const spot = spotAt(round.setup.map, f.path, f.d);
		f.x = spot.x;
		f.y = spot.y;
		if (traitOf(f) === 'heal') for (const o of round.foes) if (o !== f && o.hp < o.max && Math.hypot(o.x - f.x, o.y - f.y) < 1.2) o.hp = Math.min(o.max, o.hp + o.max * 0.05 * dt);
		if (f.d >= roadLength(round.setup.map, f.path)) {
			f.dead = true;
			if (traitOf(f) === 'gold') continue;
			round.core = Math.max(0, round.core - (f.boss >= 0 ? 8 : 1));
			round.sounds.push('hurt');
		}
	}
	for (const t of round.towers) {
		if (t.off > 0) t.off -= dt;
		else fire(round, t, dt);
	}
	for (const s of round.shots) {
		const aim = round.foes.find((f) => f.id === s.to && !f.dead);
		if (aim) {
			s.tx = aim.x;
			s.ty = aim.y;
		}
		const d = Math.hypot(s.tx - s.x, s.ty - s.y);
		const go = s.speed * dt;
		if (d > go) {
			s.x += ((s.tx - s.x) / d) * go;
			s.y += ((s.ty - s.y) / d) * go;
			continue;
		}
		s.speed = 0;
		if (s.kind === 'rocket') {
			const r = (s.lv >= 3 ? 1.35 : 1.05) * (1 + 0.3 * chipped(round, 'nova'));
			const hasFrost = round.towers.some((t) => t.k === 'frost');
			blast(round, s.tx, s.ty, r, s.hurt, { shatter: hasFrost, spotter: true });
			if (s.lv >= 5) round.burns.push({ x: s.tx, y: s.ty, r, left: 2.5, hurt: s.hurt * 0.22 });
		} else if (aim) {
			if (s.kind === 'drone') {
				aim.marked = Math.max(aim.marked ?? 0, 2.5);
				wound(round, aim, s.hurt);
			} else {
				wound(round, aim, s.hurt, { spotter: true });
				if (round.burns.some((b) => Math.hypot(aim.x - b.x, aim.y - b.y) < b.r)) {
					for (const other of round.foes) {
						if (other !== aim && !other.dead && Math.hypot(other.x - aim.x, other.y - aim.y) < 0.85) {
							wound(round, other, s.hurt * 0.25, { pierce: true, quiet: true });
						}
					}
					round.marks.push({ kind: 'ring', x: aim.x, y: aim.y, r: 0.7, life: 0.22, color: '#ff8a3c' });
				}
			}
			round.sounds.push('hit');
		}
	}
	round.shots = round.shots.filter((s) => s.speed > 0);
	for (const b of round.burns) {
		b.left -= dt;
		for (const f of round.foes) if (Math.hypot(f.x - b.x, f.y - b.y) < b.r) wound(round, f, b.hurt * dt, { pierce: true, quiet: true });
	}
	round.burns = round.burns.filter((b) => b.left > 0);
	for (const b of round.bombs) {
		b.t -= dt;
		if (b.t <= 0) blast(round, b.x, b.y, 1.4, toughness(round) * 1.6);
	}
	round.bombs = round.bombs.filter((b) => b.t > 0);

	const had = round.foes.length;
	round.foes = round.foes.filter((f) => !f.dead);
	if (had && !round.foes.length && !round.queue.length) {
		round.energy += 24 + round.wave * 4;
		if (round.core > 0 && round.wave !== round.setup.waves) offer(round, round.wave);
	}

	if (round.core <= 0) {
		round.state = 'lost';
		round.sounds.push('lose');
	} else if (round.setup.waves && round.wave >= round.setup.waves && !round.queue.length && !round.foes.length) {
		round.state = 'won';
		round.sounds.push('win');
	}
}

export function settle(round: Round, bonus = 0) {
	const { mode, map } = round.setup;
	const won = round.state === 'won';
	const stars = !won ? 0 : round.core >= round.coreMax ? 3 : round.core >= round.coreMax / 2 ? 2 : 1;
	const cleared = won ? round.wave : Math.max(0, round.wave - 1);
	const base = mode === 'campaign' ? cleared * 9 + (won ? 60 + map * 22 + stars * 20 : 0) : mode === 'quick' ? cleared * 10 + (won ? 50 : 0) : cleared * 14 + round.bosses * 25;
	return { won, stars, waves: cleared, coins: Math.round(base * (tiers[round.setup.tier ?? 0] ?? tiers[0]).pay * (1 + bonus)) };
}

/** Find a same-kind, same-level partner tower on the board that can merge into `into`. */
export function mergePartnerOf(round: Round, into: Tower): Tower | null {
	return round.towers.find((t) => canMerge(t, into)) ?? null;
}

/** Total number of mergeable same-kind, same-level pairs currently on the board. */
export function mergePairsCount(round: Round): number {
	const counts = new Map<string, number>();
	for (const t of round.towers) {
		if (t.lv >= LEVEL_MOST) continue;
		const key = `${t.k}.${t.lv}`;
		counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	let pairs = 0;
	for (const n of counts.values()) pairs += Math.floor(n / 2);
	return pairs;
}

/** Merge the highest-priority mergeable pair on the board in one tap, returning the upgraded tower. */
export function mergeBestPair(round: Round): Tower | null {
	const sorted = [...round.towers]
		.filter((t) => t.lv < LEVEL_MOST)
		.sort((a, b) => b.lv - a.lv || towerOf(b.k).cost - towerOf(a.k).cost || a.id - b.id);
	for (const into of sorted) {
		const from = round.towers.find((t) => canMerge(t, into));
		if (from && merge(round, from, into)) return into;
	}
	return null;
}
