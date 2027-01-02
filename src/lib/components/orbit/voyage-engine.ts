/**
 * 远征: one ship against a swarm. The rules only: no DOM, no clock of its own, all chance from one
 * seed, so a test can fly a whole chapter. The page (Voyage.svelte) calls `step` sixty times a
 * second and draws what is in the Run (voyage-draw.ts).
 */
import { pick, pickWeighted, seeded } from './rand';
import {
	bosses,
	chapters,
	CHIP_MAX,
	CHIP_SLOTS,
	chips,
	foeKinds,
	grades,
	pilots,
	trainOf,
	WEAPON_MAX,
	WEAPON_SLOTS,
	weapons,
	weaponOf,
	type ChipId,
	type Module,
	type MutatorId,
	type WeaponId
} from './voyage-data';
import {
	activeVoyageSynergies,
	synergyWeaponBonus,
	voyageContractOf,
	type VoyageContractId,
	type VoyageSynergy
} from './voyage-synergy';

export type Mode = 'chapter' | 'endless' | 'daily';
export interface Setup {
	mode: Mode;
	chapter: number;
	seed: number;
	pilot: number;
	/** real tasks this pilot has finished make the level */
	pilotLevel: number;
	modules: Partial<Record<Module['id'], number>>;
	training: Partial<Record<WeaponId, number>>;
	arsenal: WeaponId[];
	mutators: MutatorId[];
	/** how hard the chapter is: an index into grades */
	grade?: number;
	/** optional bounded live-duty boosts (chapter/endless only; ignored in daily for fairness) */
	liveRate?: number;
	liveHp?: number;
	/** optional HaloWebUI real-work contract (chapter/endless only; ignored in daily for fairness) */
	contract?: VoyageContractId;
}
const gradeOf = (setup: Setup) => (setup.mode === 'chapter' ? (grades[setup.grade ?? 0] ?? grades[0]) : grades[0]);

export interface Foe {
	id: number;
	k: number;
	boss: number;
	elite: boolean;
	mini: boolean;
	x: number;
	y: number;
	vx: number;
	vy: number;
	hp: number;
	max: number;
	r: number;
	speed: number;
	hurt: number;
	xp: number;
	age: number;
	cd: number;
	flash: number;
	stun: number;
	slow: number;
	orbAt: number;
	phase: number;
	dash: number;
	dead: boolean;
	next: Foe | null;
}
export interface Shot {
	w: WeaponId;
	x: number;
	y: number;
	vx: number;
	vy: number;
	r: number;
	hurt: number;
	life: number;
	left: number;
	big: boolean;
	aim: Foe | null;
	seen: number[];
}
export interface Bullet { x: number; y: number; vx: number; vy: number; r: number; hurt: number; life: number; hue: number }
export interface Gem { x: number; y: number; v: number; kind: 'xp' | 'coin' | 'heart' | 'magnet' | 'chest'; pull: number }
export interface Pool { x: number; y: number; r: number; life: number; hurt: number; slow: boolean; tick: number }
export interface Fall { x: number; y: number; r: number; hurt: number; t: number }
export interface Beam { x: number; y: number; ax: number; ay: number; len: number; w: number; life: number }
export interface Spark { x: number; y: number; vx: number; vy: number; life: number; max: number; r: number; color: string }
export interface Ring { x: number; y: number; r: number; to: number; life: number; max: number; color: string }
export interface Zap { x: number; y: number; r: number; life: number; bend: number }
export interface Label { x: number; y: number; text: string; life: number; big: boolean; color: string }

export type Choice =
	| { kind: 'weapon'; id: WeaponId; level: number }
	| { kind: 'chip'; id: ChipId; level: number }
	| { kind: 'evolve'; id: WeaponId; level: number }
	| { kind: 'heal' | 'coins'; id: ''; level: 0 };

export type Sound =
	| 'hit' | 'kill' | 'boom' | 'zap' | 'gem' | 'coin' | 'level' | 'hurt' | 'boss' | 'win' | 'lose' | 'chest' | 'ult' | 'shoot';

export interface Run {
	setup: Setup;
	rand: () => number;
	state: 'play' | 'pick' | 'chest' | 'won' | 'dead';
	t: number;
	/** half of what is on screen, in world units */
	view: { w: number; h: number };
	x: number;
	y: number;
	vx: number;
	vy: number;
	ax: number;
	ay: number;
	hp: number;
	maxHp: number;
	inv: number;
	shield: number;
	freeze: number;
	shake: number;
	flash: number;
	level: number;
	xp: number;
	need: number;
	gear: Partial<Record<WeaponId, number>>;
	chips: Partial<Record<ChipId, number>>;
	cool: Partial<Record<WeaponId, number>>;
	orbAngle: number;
	foes: Foe[];
	shots: Shot[];
	bullets: Bullet[];
	gems: Gem[];
	pools: Pool[];
	falls: Fall[];
	beams: Beam[];
	sparks: Spark[];
	rings: Ring[];
	zaps: Zap[];
	labels: Label[];
	kills: number;
	coins: number;
	bossKills: number;
	combo: number;
	comboLeft: number;
	charge: number;
	charges: number;
	/** active whole-map loot magnet pulse cooldown in seconds */
	magnetCd: number;
	choices: Choice[];
	loot: Choice[];
	rerolls: number;
	core: number;
	revived: boolean;
	spawnIn: number;
	nextElite: number;
	nextBoss: number;
	nextMimic: number;
	nextFlock: number;
	nextRing: number;
	endIn: number;
	boss: Foe | null;
	sounds: Sound[];
	stats: Stats;
	synergies: VoyageSynergy[];
	mul: number;
	ids: number;
}

interface Stats {
	hurt: number;
	crit: number;
	cool: number;
	speed: number;
	pull: number;
	armor: number;
	regen: number;
	xp: number;
	charge: number;
	density: number;
	foeSpeed: number;
	foeHp: number;
	foeSize: number;
	foeHurt: number;
	fireRate: number;
	drop: number;
}

export const BOSS_AT = 210;
export const ULT_KILLS = 55;
export const MAGNET_CD = 30;
const TAU = Math.PI * 2;
const MAX_FOES = 210;

const has = (run: Run, id: MutatorId) => run.setup.mutators.includes(id);

/** All the numbers that come from the hangar, the pilot, the day's twist and the chips. */
function reckon(run: Run) {
	const { modules, pilot, pilotLevel, mode } = run.setup;
	const chip = (id: ChipId) => run.chips[id] ?? 0;
	const mod = (id: Module['id']) => modules[id] ?? 0;
	const glass = has(run, 'glass');
	const giant = has(run, 'giant');
	const liveRate = mode === 'daily' ? 0 : Math.max(0, Math.min(0.1, run.setup.liveRate ?? 0));
	const liveHp = mode === 'daily' ? 0 : Math.max(0, Math.min(20, Math.floor(run.setup.liveHp ?? 0)));
	const contract = mode === 'daily' ? null : voyageContractOf(run.setup.contract);
	const syns = activeVoyageSynergies(run.gear);
	run.synergies = syns;
	let synCrit = 0;
	let synCool = 1;
	let synPull = 1;
	let synCharge = 1;
	let synRegen = 0;
	for (const s of syns) {
		synCrit += s.crit ?? 0;
		if (s.coolMul) synCool *= s.coolMul;
		if (s.pullMul) synPull *= s.pullMul;
		if (s.chargeMul) synCharge *= s.chargeMul;
		synRegen += s.regen ?? 0;
	}
	run.stats = {
		hurt: (1 + 0.12 * chip('sword')) * (1 + 0.06 * mod('atk')) * (1 + 0.015 * pilotLevel) * (1 + (contract?.hurt ?? 0)) * (glass ? 2 : 1),
		crit: 0.05 + 0.06 * chip('clover') + 0.02 * mod('aim') + synCrit + (contract?.crit ?? 0),
		cool: Math.pow(0.93, chip('glass')) * synCool * (contract?.coolMul ?? 1),
		speed: 205 * (1 + 0.08 * chip('boot')) * (1 + 0.03 * mod('engine')) * (pilot === 2 ? 1.1 : 1) * (has(run, 'rush') ? 1.3 : 1) * (contract?.speedMul ?? 1),
		pull: 74 * (1 + 0.3 * chip('magnet')) * (1 + 0.14 * mod('pull')) * synPull * (contract?.pullMul ?? 1),
		armor: 1.5 * chip('armor'),
		regen: 0.45 * chip('heart') + synRegen + (contract?.regen ?? 0),
		xp: (1 + 0.1 * chip('book')) * (contract?.xpMul ?? 1),
		charge: (1 + 0.1 * mod('ult')) * (has(run, 'surge') ? 2 : 1) * synCharge,
		density: has(run, 'swarm') ? 1.5 : 1,
		foeSpeed: has(run, 'rush') ? 1.3 : 1,
		foeHp: giant ? 1.7 : 1,
		foeSize: giant ? 1.35 : 1,
		foeHurt: 1 + Math.min(run.mul - 1, 6.5) * 0.16 + Math.max(0, run.mul - 7.5) * 0.05,
		fireRate: (has(run, 'hail') ? 2 : 1) * (1 + liveRate),
		drop: giant ? 2 : 1
	};
	const max = Math.round(
		(100 + 20 * chip('heart') + 10 * mod('hull') + pilotLevel + (pilot === 1 ? 25 : 0) + liveHp) * (glass ? 0.5 : 1)
	);
	if (max > run.maxHp) run.hp += max - run.maxHp;
	run.maxHp = max;
	run.hp = Math.min(run.hp, max);
}

const needFor = (level: number) => Math.round(5 + level * 4.2 + level * level * 0.36);

export function start(setup: Setup, view = { w: 260, h: 260 }): Run {
	const contract = setup.mode === 'daily' ? null : voyageContractOf(setup.contract);
	const run: Run = {
		setup,
		rand: seeded(setup.seed),
		state: 'play',
		t: 0,
		view,
		x: 0,
		y: 0,
		vx: 0,
		vy: 0,
		ax: 0,
		ay: -1,
		hp: 0,
		maxHp: 0,
		inv: 1,
		shield: 0,
		freeze: 0,
		shake: 0,
		flash: 0,
		level: 1,
		xp: 0,
		need: needFor(1),
		gear: { [pilots[setup.pilot].weapon]: 1 },
		chips: {},
		cool: {},
		orbAngle: 0,
		foes: [],
		shots: [],
		bullets: [],
		gems: [],
		pools: [],
		falls: [],
		beams: [],
		sparks: [],
		rings: [],
		zaps: [],
		labels: [],
		kills: 0,
		coins: 0,
		bossKills: 0,
		combo: 0,
		comboLeft: 0,
		charge: contract?.startCharge ?? 0,
		charges: 0,
		magnetCd: 0,
		choices: [],
		loot: [],
		rerolls: (setup.modules.reroll ?? 0) + (contract?.rerolls ?? 0),
		core: setup.modules.core ?? 0,
		revived: false,
		spawnIn: 0,
		nextElite: 45,
		nextBoss: BOSS_AT,
		nextMimic: 40,
		nextFlock: 25,
		nextRing: 80,
		endIn: 0,
		boss: null,
		sounds: [],
		stats: {} as Stats,
		synergies: [],
		mul: setup.mode === 'chapter' ? chapters[setup.chapter].mul * gradeOf(setup).mul : setup.mode === 'daily' ? 2 : 1.5,
		ids: 1
	};
	reckon(run);
	run.hp = run.maxHp;
	return run;
}

// ---- finding who is near: a grid of linked lists, no garbage ----
const CELL = 90;
const SIDE = 64;
const heads: Array<Foe | null> = new Array(SIDE * SIDE).fill(null);
const slot = (v: number) => ((Math.floor(v / CELL) % SIDE) + SIDE) % SIDE;

function index(run: Run) {
	heads.fill(null);
	for (const foe of run.foes) {
		const at = slot(foe.y) * SIDE + slot(foe.x);
		foe.next = heads[at];
		heads[at] = foe;
	}
}

/** Every living foe touching the circle; the visitor returns true to stop. */
function around(x: number, y: number, r: number, visit: (foe: Foe) => boolean | void) {
	const reach = r + 70;
	for (let cy = y - reach; cy < y + reach + CELL; cy += CELL) {
		for (let cx = x - reach; cx < x + reach + CELL; cx += CELL) {
			for (let foe = heads[slot(cy) * SIDE + slot(cx)]; foe; foe = foe.next) {
				if (foe.dead) continue;
				const dx = foe.x - x;
				const dy = foe.y - y;
				const d = r + foe.r;
				if (dx * dx + dy * dy < d * d && visit(foe)) return;
			}
		}
	}
}

/** Each foe once: `around` may meet one twice when the circle spans cells. */
function sweep(x: number, y: number, r: number, visit: (foe: Foe) => void) {
	const met = new Set<number>();
	around(x, y, r, (foe) => {
		if (met.has(foe.id)) return;
		met.add(foe.id);
		visit(foe);
	});
}

function nearest(run: Run, x: number, y: number, reach: number, skip?: number[]): Foe | null {
	let best: Foe | null = null;
	let least = reach * reach;
	for (const foe of run.foes) {
		if (foe.dead || skip?.includes(foe.id)) continue;
		const d = (foe.x - x) ** 2 + (foe.y - y) ** 2;
		if (d < least) {
			least = d;
			best = foe;
		}
	}
	return best;
}

// ---- show ----
export function burst(run: Run, x: number, y: number, color: string, n: number, speed = 150) {
	for (let i = 0; i < n && run.sparks.length < 170; i++) {
		const a = Math.random() * TAU;
		const v = speed * (0.35 + Math.random() * 0.8);
		const life = 0.25 + Math.random() * 0.35;
		run.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, r: 2 + Math.random() * 3.4, color });
	}
}
const ring = (run: Run, x: number, y: number, to: number, color: string, life = 0.35) =>
	run.rings.push({ x, y, r: 8, to, life, max: life, color });
const say = (run: Run, x: number, y: number, text: string, big = false, color = '#fff') => {
	if (run.labels.length > 46) run.labels.shift();
	run.labels.push({ x: x + (Math.random() - 0.5) * 16, y, text, life: big ? 0.9 : 0.6, big, color });
};
const hear = (run: Run, one: Sound) => {
	if (run.sounds.length < 12) run.sounds.push(one);
};

// ---- hurting ----
const FOE_COLORS = ['#ef4444', '#a7f3d0', '#facc15', '#84cc16', '#a855f7', '#60a5fa', '#f472b6', '#fb923c', '#9ca3af', '#67e8f9', '#4b5563', '#fbbf24'];

function drop(run: Run, x: number, y: number, kind: Gem['kind'], v = 1) {
	if (kind === 'xp' && run.gems.length > 240) {
		const old = run.gems.find((g) => g.kind === 'xp');
		if (old) {
			old.v += v;
			return;
		}
	}
	run.gems.push({ x: x + (run.rand() - 0.5) * 22, y: y + (run.rand() - 0.5) * 22, v, kind, pull: 0 });
}

function die(run: Run, foe: Foe) {
	foe.dead = true;
	run.kills++;
	run.combo++;
	run.comboLeft = 1.6;
	run.charge = Math.min(1, run.charge + run.stats.charge / (ULT_KILLS * (1 + run.charges * 0.25)));
	burst(run, foe.x, foe.y, FOE_COLORS[foe.k] ?? '#fff', foe.boss >= 0 ? 60 : foe.elite ? 24 : 7, foe.boss >= 0 ? 330 : 150);
	hear(run, foe.boss >= 0 || foe.elite ? 'boom' : 'kill');
	const kind = foeKinds[foe.k];
	if (foe.boss >= 0) {
		run.bossKills++;
		run.boss = null;
		run.bullets = [];
		run.shake = 22;
		run.flash = 0.5;
		ring(run, foe.x, foe.y, 420, '#fff7d6', 0.8);
		run.coins += 60;
		if (run.setup.mode === 'chapter' || run.setup.mode === 'daily') {
			for (const one of run.foes) if (!one.dead) { one.dead = true; burst(run, one.x, one.y, '#fde68a', 4); }
			run.endIn = 1.5;
			run.inv = 5;
		} else drop(run, foe.x, foe.y, 'chest');
		return;
	}
	if (foe.elite) {
		run.shake = Math.max(run.shake, 8);
		ring(run, foe.x, foe.y, 130, '#fde047', 0.45);
		drop(run, foe.x, foe.y, 'chest');
	}
	if (foe.k === 11) {
		for (let i = 0; i < 12; i++) drop(run, foe.x, foe.y, 'coin', 2);
		return;
	}
	const drops = run.stats.drop;
	drop(run, foe.x, foe.y, 'xp', foe.xp * drops);
	const roll = run.rand();
	if (roll < 0.03) drop(run, foe.x, foe.y, 'coin', drops);
	else if (roll < 0.038) drop(run, foe.x, foe.y, 'heart');
	else if (roll < 0.042) drop(run, foe.x, foe.y, 'magnet');
	if (kind.splits && !foe.mini) {
		for (const s of [-1, 1]) {
			const small = spawn(run, foe.k, foe.x + s * 14, foe.y, { mini: true });
			if (small) small.vx = s * 120;
		}
	}
	if (kind.bursts) {
		for (let i = 0; i < 7; i++) fireBullet(run, foe.x, foe.y, (i / 7) * TAU + foe.phase, 120, 9);
	}
}

function wound(run: Run, foe: Foe, base: number, w: WeaponId | '', kx = 0, ky = 0) {
	if (foe.dead) return;
	const trained = w ? 1 + trainOf(run.setup.training[w] ?? 0) : 1;
	const synMul = 1 + synergyWeaponBonus(run.synergies, w);
	const crit = run.rand() < run.stats.crit;
	const hurt = base * run.stats.hurt * trained * synMul * (crit ? 2 : 1) * (0.9 + run.rand() * 0.2);
	foe.hp -= hurt;
	foe.flash = 0.09;
	if (foe.boss < 0) {
		const weight = foe.elite ? 0.25 : foe.r > 22 ? 0.5 : 1;
		foe.vx += kx * weight;
		foe.vy += ky * weight;
	}
	say(run, foe.x, foe.y - foe.r, String(Math.max(1, Math.round(hurt))), crit, crit ? '#fde047' : '#fff');
	hear(run, 'hit');
	if (foe.hp <= 0) die(run, foe);
}

function blast(run: Run, x: number, y: number, r: number, hurt: number, w: WeaponId | '', color: string) {
	ring(run, x, y, r, color);
	burst(run, x, y, color, 8, r * 2);
	hear(run, 'boom');
	sweep(x, y, r, (foe) => {
		const d = Math.hypot(foe.x - x, foe.y - y) || 1;
		wound(run, foe, hurt, w, ((foe.x - x) / d) * 130, ((foe.y - y) / d) * 130);
	});
}

function struck(run: Run, hurt: number) {
	if (run.inv > 0 || run.shield > 0 || run.state !== 'play' || run.endIn > 0) return;
	const dealt = Math.max(1, hurt * run.stats.foeHurt - run.stats.armor);
	run.hp -= dealt;
	run.inv = 0.55;
	run.shake = Math.max(run.shake, 9);
	run.flash = -0.25;
	say(run, run.x, run.y - 26, `-${Math.round(dealt)}`, true, '#fb7185');
	hear(run, 'hurt');
	if (run.hp > 0) return;
	if (run.core > 0) {
		run.core--;
		run.revived = true;
		run.hp = run.maxHp * 0.6;
		run.inv = 3;
		run.bullets = [];
		blast(run, run.x, run.y, 260, 120, '', '#fde68a');
		say(run, run.x, run.y - 40, '备用核心启动', true, '#fde047');
		return;
	}
	run.hp = 0;
	run.state = 'dead';
	burst(run, run.x, run.y, '#fb923c', 40, 260);
	hear(run, 'lose');
}

// ---- foes ----
function spawn(run: Run, k: number, x: number, y: number, how: { elite?: boolean; mini?: boolean; boss?: number } = {}): Foe | null {
	if (run.foes.length >= MAX_FOES && how.boss === undefined && !how.elite) return null;
	const kind = foeKinds[k];
	const { stats, mul, t } = run;
	const boss = how.boss ?? -1;
	// The first minute is for arming up, however deep the chapter.
	const tough = 1 + (mul - 1) * Math.min(1, 0.1 + t / 170);
	const size = boss >= 0 ? 66 : kind.r * stats.foeSize * (how.elite ? 1.75 : how.mini ? 0.7 : 1);
	const hp =
		boss >= 0
			? 5200 * (1 + (mul - 1) * 0.85) * stats.foeHp * (1 + run.bossKills * 0.55)
			: kind.hp * tough * stats.foeHp * (1 + t / 80) * (how.elite ? 16 : how.mini ? 0.4 : 1);
	const foe: Foe = {
		id: run.ids++,
		k,
		boss,
		elite: !!how.elite,
		mini: !!how.mini,
		x,
		y,
		vx: 0,
		vy: 0,
		hp,
		max: hp,
		r: size,
		speed: (boss >= 0 ? 58 : kind.speed * (0.9 + run.rand() * 0.2)) * stats.foeSpeed,
		hurt: boss >= 0 ? 24 : kind.hurt * (how.elite ? 1.6 : 1),
		xp: how.mini ? 1 : kind.xp,
		age: 0,
		cd: 1.2 + run.rand() * 2,
		flash: 0,
		stun: 0,
		slow: 0,
		orbAt: 0,
		phase: run.rand() * TAU,
		dash: 0,
		dead: false,
		next: null
	};
	run.foes.push(foe);
	return foe;
}

const edge = (run: Run) => Math.hypot(run.view.w, run.view.h) + 50;
function atEdge(run: Run, a = run.rand() * TAU): [number, number] {
	const d = edge(run);
	return [run.x + Math.cos(a) * d, run.y + Math.sin(a) * d];
}

function fireBullet(run: Run, x: number, y: number, a: number, speed: number, hurt: number, hue = 340) {
	if (run.bullets.length > 260) return;
	run.bullets.push({ x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, r: 7, hurt, life: 5, hue });
}

function chapterFoes(run: Run): number[] {
	const { mode, chapter, seed } = run.setup;
	if (mode === 'chapter') return chapters[chapter].foes;
	if (mode === 'daily') return chapters[seed % chapters.length].foes;
	return chapters[(run.bossKills + 2) % chapters.length].foes;
}

function direct(run: Run, dt: number) {
	const { t, rand } = run;
	if (run.endIn > 0) return;
	run.spawnIn -= dt;
	if (run.spawnIn <= 0) {
		run.spawnIn = 0.5;
		const pool = chapterFoes(run);
		const open = pool.slice(0, Math.min(pool.length, 2 + Math.floor(t / 40)));
		const calm = run.boss ? 0.45 : 1;
		const cap = Math.min(MAX_FOES - 20, (20 + t * 0.6) * run.stats.density) * calm;
		const wave = Math.ceil((1.5 + t / 36) * run.stats.density * calm);
		const side = rand() * TAU;
		for (let i = 0; i < wave && run.foes.length < cap; i++) {
			const k = pickWeighted(open, (one) => 1 / Math.sqrt(foeKinds[one].xp), rand);
			const [x, y] = atEdge(run, rand() < 0.55 ? side + (rand() - 0.5) * 1.4 : rand() * TAU);
			const foe = spawn(run, k, x, y);
			if (foe && foeKinds[k].way === 'dive') aimDive(run, foe);
		}
	}
	if (t >= run.nextElite) {
		run.nextElite = t + (has(run, 'elite') ? 22 : 48);
		const [x, y] = atEdge(run);
		spawn(run, pick(chapterFoes(run).slice(0, 3), rand), x, y, { elite: true });
	}
	if (t >= run.nextMimic) {
		run.nextMimic = t + (has(run, 'feast') ? 22 : 66);
		const [x, y] = atEdge(run);
		spawn(run, 11, run.x + (x - run.x) * 0.62, run.y + (y - run.y) * 0.62);
	}
	if (t >= run.nextFlock && !run.boss) {
		run.nextFlock = t + 38;
		const a = rand() * TAU;
		const [x, y] = atEdge(run, a);
		for (let i = 0; i < 12 + t / 20; i++) {
			const foe = spawn(run, 4, x + (rand() - 0.5) * 150, y + (rand() - 0.5) * 150);
			if (foe) aimDive(run, foe);
		}
	}
	if (t >= run.nextRing && !run.boss) {
		run.nextRing = t + 75;
		const n = 26;
		const k = chapterFoes(run)[0];
		const d = Math.min(edge(run), 330);
		for (let i = 0; i < n; i++) {
			const a = (i / n) * TAU;
			spawn(run, k, run.x + Math.cos(a) * d, run.y + Math.sin(a) * d);
		}
		say(run, run.x, run.y - 70, '被包围了！', true, '#fda4af');
	}
	if (t >= run.nextBoss && !run.boss) {
		run.nextBoss = run.setup.mode === 'endless' ? t + 120 : Infinity;
		const which =
			run.setup.mode === 'chapter' ? chapters[run.setup.chapter].boss : (run.setup.seed + run.bossKills) % bosses.length;
		const [x, y] = atEdge(run, -Math.PI / 2);
		run.boss = spawn(run, [0, 9, 7, 8][which], x, y, { boss: which });
		run.shake = 14;
		hear(run, 'boss');
	}
}

function aimDive(run: Run, foe: Foe) {
	const a = Math.atan2(run.y - foe.y, run.x - foe.x) + (run.rand() - 0.5) * 0.5;
	foe.dash = a;
}

function bossActs(run: Run, foe: Foe, dt: number, dx: number, dy: number, d: number) {
	const hot = foe.hp < foe.max * 0.4 ? 0.68 : 1;
	const a = Math.atan2(dy, dx);
	foe.cd -= dt * run.stats.fireRate;
	const shoot = (angle: number, speed: number, hue: number) => fireBullet(run, foe.x, foe.y, angle, speed, 13, hue);
	if (foe.boss === 0) {
		// charges; between two charges she calls her swarm
		if (foe.dash > 0) {
			foe.dash -= dt;
			foe.x += Math.cos(foe.phase) * 430 * dt;
			foe.y += Math.sin(foe.phase) * 430 * dt;
			return;
		}
		if (foe.cd < 0.7 && foe.stun <= 0 && foe.cd + dt >= 0.7) foe.phase = a;
		if (foe.cd <= 0) {
			foe.cd = 3 * hot;
			foe.dash = 0.85;
			for (let i = 0; i < 4; i++) spawn(run, 0, foe.x + (run.rand() - 0.5) * 120, foe.y + (run.rand() - 0.5) * 120);
			for (let i = 0; i < 10; i++) shoot((i / 10) * TAU, 120, 0);
		}
		if (foe.cd < 0.7) return;
	} else if (foe.boss === 1) {
		// a spiral, then a ring
		if (foe.dash > 0) {
			foe.dash -= dt;
			foe.phase += dt * 3.4;
			if (Math.floor((foe.dash + dt) / 0.1) !== Math.floor(foe.dash / 0.1)) {
				for (let i = 0; i < 3; i++) shoot(foe.phase + (i / 3) * TAU, 140, 175);
			}
		} else if (foe.cd <= 0) {
			foe.cd = 4.4 * hot;
			foe.dash = 2;
			for (let i = 0; i < 14; i++) shoot((i / 14) * TAU + foe.phase, 105, 190);
		}
	} else if (foe.boss === 2) {
		// two heads take turns
		if (foe.cd <= 0) {
			foe.cd = 1.5 * hot;
			foe.phase = foe.phase > 0 ? -1 : 1;
			const red = foe.phase > 0;
			for (let i = -2; i <= 2; i++) shoot(a + i * 0.2 + (red ? 0.1 : -0.1), red ? 175 : 130, red ? 5 : 215);
		}
	} else {
		// pulls, and rings with a way out
		if (d < 460 && run.shield <= 0) {
			run.x -= (dx / d) * 52 * dt;
			run.y -= (dy / d) * 52 * dt;
		}
		if (foe.cd <= 0) {
			foe.cd = 2.7 * hot;
			const gap = run.rand() * TAU;
			for (let i = 0; i < 20; i++) {
				const angle = (i / 20) * TAU;
				if (Math.abs(((angle - gap + Math.PI * 3) % TAU) - Math.PI) > 0.45) shoot(angle, 118, 285);
			}
			if (run.rand() < 0.5) spawn(run, 8, foe.x + 60, foe.y + 40);
		}
	}
	foe.x += (dx / d) * foe.speed * dt;
	foe.y += (dy / d) * foe.speed * dt;
}

function moveFoes(run: Run, dt: number) {
	const far = edge(run) * 1.7;
	for (const foe of run.foes) {
		if (foe.dead) continue;
		foe.age += dt;
		foe.flash = Math.max(0, foe.flash - dt);
		foe.stun = Math.max(0, foe.stun - dt);
		foe.slow = Math.max(0, foe.slow - dt);
		foe.orbAt = Math.max(0, foe.orbAt - dt);
		foe.x += foe.vx * dt;
		foe.y += foe.vy * dt;
		foe.vx *= 1 - Math.min(1, dt * 7);
		foe.vy *= 1 - Math.min(1, dt * 7);
		const dx = run.x - foe.x;
		const dy = run.y - foe.y;
		const d = Math.hypot(dx, dy) || 1;
		if (d < foe.r * 0.82 + 13) {
			struck(run, foe.hurt);
			if (foe.boss < 0 && foeKinds[foe.k].way === 'fuse') {
				foe.dead = true;
				ring(run, foe.x, foe.y, 70, '#fb923c');
				burst(run, foe.x, foe.y, '#fb923c', 16, 220);
				hear(run, 'boom');
				continue;
			}
		}
		if (run.freeze > 0 || foe.stun > 0) continue;
		if (foe.boss >= 0) {
			bossActs(run, foe, dt, dx, dy, d);
			continue;
		}
		const kind = foeKinds[foe.k];
		if (d > far) {
			if (foe.k === 11 || kind.way === 'dive') {
				foe.dead = true;
				continue;
			}
			// left behind: comes back from the front
			const a = Math.atan2(run.vy, run.vx) + (run.rand() - 0.5) * 1.6;
			[foe.x, foe.y] = atEdge(run, a);
			continue;
		}
		const speed = foe.speed * (foe.slow > 0 ? 0.5 : 1) * dt;
		let mx = dx / d;
		let my = dy / d;
		if (kind.way === 'weave') {
			const s = Math.sin(foe.age * 4 + foe.phase) * 0.9;
			[mx, my] = [mx - my * s, my + mx * s];
		} else if (kind.way === 'circle') {
			const s = foe.phase > Math.PI ? 1 : -1;
			const w = d < 190 ? 1.25 : 0.3;
			[mx, my] = [mx * 0.55 - my * s * w, my * 0.55 + mx * s * w];
		} else if (kind.way === 'dive') {
			mx = Math.cos(foe.dash);
			my = Math.sin(foe.dash);
		} else if (kind.way === 'side') {
			const s = Math.sin(foe.age * 1.6 + foe.phase) > 0 ? 1 : -1;
			[mx, my] = [mx * 0.7 - my * s, my * 0.7 + mx * s];
		} else if (kind.way === 'flee') {
			const s = Math.sin(foe.age * 1.2 + foe.phase) * 1.1;
			const away = d < 230 ? -1 : 0.25;
			[mx, my] = [mx * away - my * s, my * away + mx * s];
		} else if (kind.way === 'shoot') {
			if (d < 210) {
				mx *= -0.4;
				my *= -0.4;
			}
			foe.cd -= dt * run.stats.fireRate;
			if (foe.cd <= 0 && d < edge(run)) {
				foe.cd = 3.4;
				const a = Math.atan2(dy, dx);
				const n = kind.shots ?? 1;
				for (let i = 0; i < n; i++) fireBullet(run, foe.x, foe.y, a + (i - (n - 1) / 2) * 0.22, 135, 9, foe.k === 9 ? 190 : 330);
			}
		}
		foe.x += mx * speed;
		foe.y += my * speed;
	}
	// a crowd, not a pile
	for (const foe of run.foes) {
		if (foe.dead || foe.boss >= 0) continue;
		let met = 0;
		for (let other = heads[slot(foe.y) * SIDE + slot(foe.x)]; other && met < 5; other = other.next) {
			if (other === foe || other.dead) continue;
			met++;
			const dx = foe.x - other.x;
			const dy = foe.y - other.y;
			const want = (foe.r + other.r) * 0.8;
			const d2 = dx * dx + dy * dy;
			if (d2 >= want * want || d2 === 0) continue;
			const d = Math.sqrt(d2);
			const push = Math.min(3, (want - d) * 0.22);
			foe.x += (dx / d) * push;
			foe.y += (dy / d) * push;
		}
	}
}

// ---- weapons ----
const level = (run: Run, id: WeaponId) => run.gear[id] ?? 0;
const EVOLVED = WEAPON_MAX + 1;

function shootAt(run: Run, w: WeaponId, a: number, speed: number, part: Partial<Shot>) {
	run.shots.push({
		w,
		x: run.x,
		y: run.y,
		vx: Math.cos(a) * speed,
		vy: Math.sin(a) * speed,
		r: 12,
		hurt: 10,
		life: 2.2,
		left: 1,
		big: false,
		aim: null,
		seen: [],
		...part
	});
}

const cooldowns: Record<WeaponId, number> = { petal: 0.8, bolt: 1.45, star: 1.2, orb: 0, rocket: 1.9, bubble: 2.6, laser: 2, comet: 3.2 };

function use(run: Run, w: WeaponId) {
	const n = level(run, w);
	const top = n >= EVOLVED;
	const { rand } = run;
	if (w === 'petal') {
		const aim = nearest(run, run.x, run.y, 520);
		if (!aim) return 0.2;
		const count = top ? 6 : 1 + (n >= 2 ? 1 : 0) + (n >= 4 ? 1 : 0);
		const hurt = 13 + (n >= 3 ? 7 : 0) + (n >= 5 ? 9 : 0) + (top ? 8 : 0);
		const a = Math.atan2(aim.y - run.y, aim.x - run.x);
		for (let i = 0; i < count; i++)
			shootAt(run, w, a + (i - (count - 1) / 2) * 0.34, 430, { hurt, left: top ? 3 : 1, aim, big: top });
		hear(run, 'shoot');
	} else if (w === 'bolt') {
		const count = top ? 8 : 1 + (n >= 3 ? 1 : 0) + (n >= 5 ? 1 : 0);
		const hurt = 26 + (n >= 2 ? 14 : 0) + (top ? 24 : 0);
		const r = n >= 4 ? 74 : 52;
		const near = run.foes.filter((f) => !f.dead && Math.abs(f.x - run.x) < run.view.w && Math.abs(f.y - run.y) < run.view.h);
		if (!near.length) return 0.3;
		for (let i = 0; i < count; i++) {
			const foe = pick(near, rand);
			run.zaps.push({ x: foe.x, y: foe.y, r, life: 0.22, bend: rand() });
			sweep(foe.x, foe.y, r, (one) => {
				wound(run, one, hurt, w);
				if (top && one.boss < 0) one.stun = 0.7;
			});
		}
		hear(run, 'zap');
	} else if (w === 'star') {
		const aim = nearest(run, run.x, run.y, 480);
		if (!aim) return 0.2;
		const count = 1 + (n >= 2 ? 1 : 0) + (n >= 4 ? 1 : 0);
		const left = top ? 14 : 3 + (n >= 3 ? 1 : 0) + (n >= 5 ? 1 : 0);
		const a = Math.atan2(aim.y - run.y, aim.x - run.x);
		for (let i = 0; i < count; i++)
			shootAt(run, w, a + i * 0.6 * (i % 2 ? 1 : -1), 470, { hurt: 15 + n * 3, left, life: 4, r: top ? 24 : 14, big: top });
		hear(run, 'shoot');
	} else if (w === 'rocket') {
		const count = top ? 5 : 1 + (n >= 3 ? 1 : 0);
		const hurt = 30 + (n >= 4 ? 18 : 0) + (top ? 12 : 0);
		for (let i = 0; i < count; i++)
			shootAt(run, w, rand() * TAU, 150, { hurt, life: 3, aim: nearest(run, run.x + (rand() - 0.5) * 300, run.y + (rand() - 0.5) * 300, 620), big: top });
		hear(run, 'shoot');
	} else if (w === 'bubble') {
		const count = top ? 5 : 1 + (n >= 3 ? 1 : 0);
		const r = 58 + (n >= 2 ? 14 : 0) + (n >= 5 ? 16 : 0) + (top ? 16 : 0);
		for (let i = 0; i < count; i++) {
			const foe = run.foes.length ? pick(run.foes, rand) : null;
			const near = foe && Math.hypot(foe.x - run.x, foe.y - run.y) < 340 ? foe : null;
			run.pools.push({
				x: near ? near.x : run.x + (rand() - 0.5) * 320,
				y: near ? near.y : run.y + (rand() - 0.5) * 320,
				r,
				life: 3.6,
				hurt: 7 + (n >= 4 ? 5 : 0) + (top ? 4 : 0),
				slow: top,
				tick: 0
			});
		}
	} else if (w === 'laser') {
		const aim = nearest(run, run.x, run.y, 420);
		const moving = Math.hypot(run.vx, run.vy) > 30;
		const a = !moving && aim ? Math.atan2(aim.y - run.y, aim.x - run.x) : Math.atan2(run.ay, run.ax);
		const width = 17 + (n >= 2 ? 7 : 0) + (n >= 4 ? 8 : 0) + (top ? 6 : 0);
		const hurt = 32 + (n >= 3 ? 16 : 0) + (n >= 5 ? 20 : 0);
		for (let i = 0; i < (top ? 4 : 1); i++) {
			const angle = a + (i * Math.PI) / 2;
			const [ax, ay] = [Math.cos(angle), Math.sin(angle)];
			run.beams.push({ x: run.x, y: run.y, ax, ay, len: 620, w: width, life: 0.3 });
			for (const foe of run.foes) {
				if (foe.dead) continue;
				const dx = foe.x - run.x;
				const dy = foe.y - run.y;
				const along = dx * ax + dy * ay;
				if (along > -foe.r && along < 620 && Math.abs(dx * ay - dy * ax) < width + foe.r) wound(run, foe, hurt, w, ax * 60, ay * 60);
			}
		}
		hear(run, 'zap');
	} else if (w === 'comet') {
		const count = top ? 7 : 1 + (n >= 2 ? 1 : 0) + (n >= 4 ? 1 : 0);
		const hurt = 55 + (n >= 3 ? 35 : 0) + (top ? 20 : 0);
		for (let i = 0; i < count; i++) {
			const foe = run.foes.length ? pick(run.foes, rand) : null;
			const near = foe && Math.hypot(foe.x - run.x, foe.y - run.y) < 380;
			run.falls.push({
				x: near ? foe.x : run.x + (rand() - 0.5) * run.view.w * 1.6,
				y: near ? foe.y : run.y + (rand() - 0.5) * run.view.h * 1.6,
				r: n >= 5 ? 112 : 86,
				hurt,
				t: 0.55 + i * 0.12
			});
		}
	}
	return cooldowns[w] * run.stats.cool;
}

export const orbsOf = (run: Run) => {
	const n = level(run, 'orb');
	if (!n) return null;
	const top = n >= EVOLVED;
	return { n: top ? 7 : 2 + (n >= 3 ? 1 : 0) + (n >= 5 ? 1 : 0), r: 78 + (n >= 4 ? 26 : 0) + (top ? 10 : 0), size: top ? 19 : 15, top };
};

function moveShots(run: Run, dt: number) {
	for (const shot of run.shots) {
		shot.life -= dt;
		if (shot.aim && !shot.aim.dead && (shot.w === 'petal' || shot.w === 'rocket')) {
			const a = Math.atan2(shot.aim.y - shot.y, shot.aim.x - shot.x);
			const v = shot.w === 'rocket' ? Math.min(520, Math.hypot(shot.vx, shot.vy) + 620 * dt) : 440;
			const turn = Math.min(1, dt * (shot.w === 'rocket' ? 6 : 7));
			shot.vx += (Math.cos(a) * v - shot.vx) * turn;
			shot.vy += (Math.sin(a) * v - shot.vy) * turn;
		} else if (shot.aim?.dead) {
			shot.aim = nearest(run, shot.x, shot.y, 260, shot.seen);
		}
		shot.x += shot.vx * dt;
		shot.y += shot.vy * dt;
		around(shot.x, shot.y, shot.r, (foe) => {
			if (shot.seen.includes(foe.id)) return;
			const v = Math.hypot(shot.vx, shot.vy) || 1;
			if (shot.w === 'rocket') {
				blast(run, shot.x, shot.y, shot.big ? 92 : 66 + (level(run, 'rocket') >= 2 ? 12 : 0) + (level(run, 'rocket') >= 5 ? 14 : 0), shot.hurt, 'rocket', '#fb923c');
				if (shot.big) run.falls.push({ x: shot.x + (run.rand() - 0.5) * 90, y: shot.y + (run.rand() - 0.5) * 90, r: 58, hurt: shot.hurt * 0.6, t: 0.18 });
				shot.life = 0;
				return true;
			}
			wound(run, foe, shot.hurt, shot.w, (shot.vx / v) * 70, (shot.vy / v) * 70);
			shot.left--;
			if (shot.left <= 0) {
				shot.life = 0;
				return true;
			}
			if (shot.w === 'star') {
				shot.seen = [foe.id];
				const next = nearest(run, shot.x, shot.y, 300, shot.seen);
				if (next) {
					const a = Math.atan2(next.y - shot.y, next.x - shot.x);
					shot.vx = Math.cos(a) * 470;
					shot.vy = Math.sin(a) * 470;
				}
				return true;
			}
			shot.seen.push(foe.id);
			if (shot.w === 'petal') shot.aim = nearest(run, shot.x, shot.y, 260, shot.seen);
		});
	}
	run.shots = run.shots.filter((s) => s.life > 0);
}

function arms(run: Run, dt: number) {
	for (const id of Object.keys(run.gear) as WeaponId[]) {
		if (id === 'orb') continue;
		run.cool[id] = (run.cool[id] ?? 0.3) - dt;
		if (run.cool[id]! <= 0) run.cool[id] = use(run, id);
	}
	const orbs = orbsOf(run);
	if (orbs) {
		run.orbAngle += dt * (orbs.top ? 2.9 : 2.4);
		const hurt = 12 + (level(run, 'orb') >= 2 ? 8 : 0) + (orbs.top ? 12 : 0);
		for (let i = 0; i < orbs.n; i++) {
			const a = run.orbAngle + (i / orbs.n) * TAU;
			const x = run.x + Math.cos(a) * orbs.r;
			const y = run.y + Math.sin(a) * orbs.r;
			around(x, y, orbs.size, (foe) => {
				if (foe.orbAt > 0) return;
				foe.orbAt = 0.42;
				wound(run, foe, hurt, 'orb', Math.cos(a) * 150, Math.sin(a) * 150);
			});
			if (orbs.top) {
				for (const b of run.bullets) if ((b.x - x) ** 2 + (b.y - y) ** 2 < 420) b.life = 0;
			}
		}
	}
	for (const pool of run.pools) {
		pool.life -= dt;
		pool.tick -= dt;
		if (pool.tick <= 0) {
			pool.tick = 0.4;
			sweep(pool.x, pool.y, pool.r, (foe) => {
				wound(run, foe, pool.hurt, 'bubble');
				if (pool.slow) foe.slow = 0.6;
			});
		}
	}
	run.pools = run.pools.filter((p) => p.life > 0);
	for (const fall of run.falls) {
		fall.t -= dt;
		if (fall.t <= 0) {
			blast(run, fall.x, fall.y, fall.r, fall.hurt, 'comet', '#f97316');
			run.shake = Math.max(run.shake, 5);
		}
	}
	run.falls = run.falls.filter((f) => f.t > 0);
}

// ---- growing ----
export const canUlt = (run: Run) => run.charge >= 1 && run.state === 'play' && run.endIn <= 0;

export function ult(run: Run): boolean {
	if (!canUlt(run)) return false;
	run.charge = 0;
	run.charges++;
	run.shake = 12;
	hear(run, 'ult');
	ring(run, run.x, run.y, 320, ['#fdba74', '#ddd6fe', '#a5b4fc'][run.setup.pilot], 0.6);
	if (run.setup.pilot === 0) {
		run.hp = Math.min(run.maxHp, run.hp + run.maxHp * 0.25);
		for (let i = 0; i < 40; i++)
			shootAt(run, 'petal', (i / 40) * TAU, 420, { hurt: 34 + run.level * 2, left: 3, life: 3, big: true, aim: run.foes.length ? pick(run.foes, run.rand) : null });
	} else if (run.setup.pilot === 1) {
		run.shield = 4;
	} else {
		run.freeze = 4;
		for (const gem of run.gems) if (gem.kind !== 'chest') gem.pull = 1;
	}
	return true;
}

export function ready(run: Run): WeaponId[] {
	return weapons
		.filter((w) => run.gear[w.id] === WEAPON_MAX && (run.chips[w.with] ?? 0) > 0)
		.map((w) => w.id);
}

function deal(run: Run) {
	const { rand } = run;
	const list: Array<{ one: Choice; w: number }> = [];
	const guns = Object.keys(run.gear).length;
	const held = Object.keys(run.chips).length;
	for (const w of weapons) {
		const n = run.gear[w.id] ?? 0;
		if (n > 0 && n < WEAPON_MAX) list.push({ one: { kind: 'weapon', id: w.id, level: n + 1 }, w: 3 });
		else if (!n && guns < WEAPON_SLOTS && run.setup.arsenal.includes(w.id)) list.push({ one: { kind: 'weapon', id: w.id, level: 1 }, w: guns < 3 ? 2.6 : 1.4 });
	}
	for (const c of chips) {
		const n = run.chips[c.id] ?? 0;
		// a chip one of the weapons in hand is waiting for turns up more often
		const wanted = weapons.some((w) => w.with === c.id && run.gear[w.id]) ? 1.6 : 1;
		if (n > 0 && n < CHIP_MAX) list.push({ one: { kind: 'chip', id: c.id, level: n + 1 }, w: 1.7 });
		else if (!n && held < CHIP_SLOTS) list.push({ one: { kind: 'chip', id: c.id, level: 1 }, w: 1.5 * wanted });
	}
	const choices: Choice[] = ready(run).slice(0, 1).map((id) => ({ kind: 'evolve', id, level: EVOLVED }));
	const count = run.setup.pilot === 0 && rand() < 0.3 ? 4 : 3;
	while (choices.length < count && list.length) {
		const got = pickWeighted(list, (l) => l.w, rand);
		list.splice(list.indexOf(got), 1);
		choices.push(got.one);
	}
	while (choices.length < 3) choices.push({ kind: choices.some((c) => c.kind === 'heal') ? 'coins' : 'heal', id: '', level: 0 });
	run.choices = choices;
}

function take(run: Run, one: Choice) {
	if (one.kind === 'weapon' || one.kind === 'evolve') run.gear[one.id] = one.level;
	else if (one.kind === 'chip') run.chips[one.id] = one.level;
	else if (one.kind === 'heal') run.hp = Math.min(run.maxHp, run.hp + run.maxHp * 0.4);
	else run.coins += 25;
	reckon(run);
}

function grow(run: Run) {
	if (run.xp < run.need || run.state !== 'play' || run.endIn > 0) return;
	run.xp -= run.need;
	run.level++;
	run.need = needFor(run.level);
	deal(run);
	run.state = 'pick';
	ring(run, run.x, run.y, 170, '#fde047', 0.5);
	hear(run, 'level');
}

export function choose(run: Run, i: number) {
	const one = run.choices[i];
	if (run.state !== 'pick' || !one) return;
	take(run, one);
	run.choices = [];
	run.state = 'play';
	run.inv = Math.max(run.inv, 0.5);
	grow(run);
}

export function reroll(run: Run) {
	if (run.state !== 'pick' || run.rerolls <= 0) return;
	run.rerolls--;
	deal(run);
}

/** A chest gives one upgrade of what is carried (sometimes three), an evolution first. */
function openChest(run: Run) {
	const { rand } = run;
	const n = rand() < 0.18 ? 3 : 1;
	run.loot = [];
	for (let i = 0; i < n; i++) {
		const [evolve] = ready(run);
		const guns = (Object.keys(run.gear) as WeaponId[]).filter((id) => run.gear[id]! < WEAPON_MAX);
		const held = (Object.keys(run.chips) as ChipId[]).filter((id) => run.chips[id]! < CHIP_MAX);
		const one: Choice = evolve
			? { kind: 'evolve', id: evolve, level: EVOLVED }
			: guns.length && (rand() < 0.7 || !held.length)
				? ((id) => ({ kind: 'weapon', id, level: run.gear[id]! + 1 }) as Choice)(pick(guns, rand))
				: held.length
					? ((id) => ({ kind: 'chip', id, level: run.chips[id]! + 1 }) as Choice)(pick(held, rand))
					: { kind: 'coins', id: '', level: 0 };
		take(run, one);
		run.loot.push(one);
	}
	run.coins += 15;
	run.state = 'chest';
	hear(run, 'chest');
}

export function closeChest(run: Run) {
	if (run.state !== 'chest') return;
	run.loot = [];
	run.state = 'play';
	run.inv = Math.max(run.inv, 0.6);
	grow(run);
}

function collect(run: Run, dt: number) {
	const reach = run.stats.pull;
	for (const gem of run.gems) {
		const dx = run.x - gem.x;
		const dy = run.y - gem.y;
		const d = Math.hypot(dx, dy) || 1;
		if (!gem.pull && d < reach) gem.pull = 0.01;
		if (gem.pull) {
			gem.pull += dt;
			const v = Math.min(d, (190 + gem.pull * 900) * dt);
			gem.x += (dx / d) * v;
			gem.y += (dy / d) * v;
		}
		if (d > 24) continue;
		if (gem.kind === 'xp') {
			run.xp += gem.v * run.stats.xp;
			hear(run, 'gem');
		} else if (gem.kind === 'coin') {
			run.coins += gem.v;
			hear(run, 'coin');
		} else if (gem.kind === 'heart') {
			run.hp = Math.min(run.maxHp, run.hp + 25);
			say(run, run.x, run.y - 26, '+25', true, '#86efac');
		} else if (gem.kind === 'magnet') {
			for (const one of run.gems) if (one.kind !== 'chest') one.pull = Math.max(one.pull, 0.2);
		}
		if (gem.kind === 'chest') openChest(run);
		gem.v = -1;
	}
	run.gems = run.gems.filter((g) => g.v >= 0);
}

const fade = <T extends { life: number }>(list: T[], dt: number, move?: (one: T) => void): T[] => {
	let kept = 0;
	for (const one of list) {
		one.life -= dt;
		if (one.life <= 0) continue;
		move?.(one);
		list[kept++] = one;
	}
	list.length = kept;
	return list;
};

/** One tick. `move` is where the stick points, at most 1 long. */
export function step(run: Run, dt: number, move: { x: number; y: number }) {
	fade(run.sparks, dt, (s) => {
		s.x += s.vx * dt;
		s.y += s.vy * dt;
		s.vx *= 0.94;
		s.vy *= 0.94;
	});
	fade(run.rings, dt, (r) => (r.r += (r.to - r.r) * Math.min(1, dt * 12)));
	fade(run.zaps, dt);
	fade(run.beams, dt);
	fade(run.labels, dt, (l) => (l.y -= 42 * dt));
	run.shake = Math.max(0, run.shake - dt * 34);
	run.flash = run.flash > 0 ? Math.max(0, run.flash - dt) : Math.min(0, run.flash + dt);
	if (run.state !== 'play') return;

	run.t += dt;
	run.inv = Math.max(0, run.inv - dt);
	run.freeze = Math.max(0, run.freeze - dt);
	run.magnetCd = Math.max(0, run.magnetCd - dt);
	run.comboLeft -= dt;
	if (run.comboLeft <= 0) run.combo = 0;
	if (run.stats.regen) run.hp = Math.min(run.maxHp, run.hp + run.stats.regen * dt);

	const { speed } = run.stats;
	run.vx += (move.x * speed - run.vx) * Math.min(1, dt * 13);
	run.vy += (move.y * speed - run.vy) * Math.min(1, dt * 13);
	run.x += run.vx * dt;
	run.y += run.vy * dt;
	if (Math.hypot(move.x, move.y) > 0.15) {
		run.ax = move.x;
		run.ay = move.y;
	}

	if (run.endIn > 0) {
		run.endIn -= dt;
		for (const gem of run.gems) gem.pull ||= 0.3;
		collect(run, dt);
		if (run.endIn <= 0) {
			run.state = 'won';
			hear(run, 'win');
		}
		return;
	}

	direct(run, dt);
	index(run);
	moveFoes(run, dt);
	index(run);
	if (run.shield > 0) {
		const before = run.shield;
		run.shield = Math.max(0, run.shield - dt);
		if (Math.floor(before / 0.5) !== Math.floor(run.shield / 0.5)) blast(run, run.x, run.y, 190, 40 + run.level * 3, '', '#c4b5fd');
		for (const b of run.bullets) if ((b.x - run.x) ** 2 + (b.y - run.y) ** 2 < 6400) b.life = 0;
	}
	arms(run, dt);
	moveShots(run, dt);
	run.bullets = fade(run.bullets, dt, (b) => {
		if (run.freeze > 0) return;
		b.x += b.vx * dt;
		b.y += b.vy * dt;
		if ((b.x - run.x) ** 2 + (b.y - run.y) ** 2 < (b.r + 11) ** 2) {
			struck(run, b.hurt);
			b.life = 0;
		}
	});
	run.foes = run.foes.filter((f) => !f.dead);
	if (run.state === 'play') collect(run, dt);
	grow(run);
}

/** What the run was worth: stars of a chapter, a score for the daily and the endless one. */
export function settle(run: Run, bonus = 0) {
	const { mode, chapter } = run.setup;
	const won = run.state === 'won';
	const stars =
		mode === 'chapter' && won
			? 1 + (run.hp >= run.maxHp / 2 && !run.revived ? 1 : 0) + (run.kills >= chapters[chapter].kills ? 1 : 0)
			: 0;
	const base = run.coins + run.kills * 0.14 + run.t * 0.2 + (won ? 60 + (mode === 'chapter' ? chapter * 12 : 40) : 0);
	return {
		won,
		stars,
		coins: Math.round(base * gradeOf(run.setup).pay * (1 + bonus)),
		score: run.kills * 10 + Math.floor(run.t) * 5 + run.bossKills * 600 + (won ? Math.round((run.hp / run.maxHp) * 500) : 0)
	};
}

export const weaponName = (id: WeaponId, lv: number) => (lv > WEAPON_MAX ? weaponOf(id).evolved : weaponOf(id).name);

/** Active whole-map loot pulse: pulls every XP gem, coin, and heart straight to the ship on a 30s cooldown. */
export function pulseMagnet(run: Run): number {
	if (run.state !== 'play' || run.magnetCd > 0) return 0;
	let pulled = 0;
	for (const gem of run.gems) {
		if (gem.kind === 'chest') continue;
		gem.pull = Math.max(gem.pull, 0.25);
		pulled++;
	}
	if (!pulled) return 0;
	run.magnetCd = MAGNET_CD;
	ring(run, run.x, run.y, 260, '#67e8f9');
	say(run, run.x, run.y - 34, `吸星脉冲 ×${pulled}`, true, '#67e8f9');
	hear(run, 'gem');
	return pulled;
}
