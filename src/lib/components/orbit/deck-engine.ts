/**
 * 星牌秘境: the rules. A climb is one plain object, chance included (`rng`), so it can be put away at
 * any moment and taken up again. What happens in a fight is also told beat by beat for the picture.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import {
	affixes, bossAt, bossCount, cardOf, cardOpen, cards, costOf, curseNote, fxOf, goneOf, HEAT_MAX, heroLevel, heroLife, LIVES, mateLevel, mateOf, relicOpen, relics, SLOTS, snackOf, snacks, SNACKS_MOST, START_DECK, talentOf, turrets, twists,
	wayAt, ways, worldIds,
	type Act, type Card, type Fx, type Relic, type RelicId, type St, type StatusId, type TurretId, type TwistId
} from './deck-data';
import type { WorkBoonId } from './deck-boons';
import { hash, pick, pickWeighted, shuffle } from './rand';
import { add, addToday, atLeast, earn, num } from './save';
import { styleOf, type StyleId } from './styles';
import { steady, YARD_GOLD } from './base-data';
import { masterBonus } from './mastery';

export interface Held {
	u: number;
	id: string;
	up: boolean;
	/** costs nothing this turn */
	free?: boolean;
}
export type NodeKind = 'fight' | 'elite' | 'event' | 'shop' | 'rest' | 'chest' | 'boss';
export interface Stop {
	kind: NodeKind;
	/** lanes of the next row it leads to */
	to: number[];
}
export interface FoeIn {
	u: number;
	art: string;
	name: string;
	/** how 图鉴 counts it */
	key: string;
	kind: 'foe' | 'elite' | 'boss';
	acts: Act[];
	order: number[][];
	hp: number;
	max: number;
	block: number;
	/** times what its blows are in the table */
	pow: number;
	st: St;
	step: number;
	/** the act it is about to do */
	next: number;
	/** halves, sizes: 1 is as drawn */
	size: number;
	splits?: boolean;
	rage?: St;
	tip?: string;
}
export interface Fight {
	kind: 'fight' | 'elite' | 'boss';
	turn: number;
	/** whose move: mine, or what is left of theirs */
	phase: 'me' | 'foes';
	queue: number[];
	foes: FoeIn[];
	energy: number;
	block: number;
	st: St;
	pages: number;
	turrets: TurretId[];
	draw: Held[];
	hand: Held[];
	pile: Held[];
	gone: Held[];
	played: number;
	attacks: number;
	total: number;
	later: { draw: number; energy: number };
	firstHit: boolean;
	struck: boolean;
	boonSkillUsed?: boolean;
	boonEnergyTurn?: boolean;
}
export interface Offer {
	id: string;
	up: boolean;
	price?: number;
	sold?: boolean;
}
export type Room =
	| { kind: 'fight' }
	| { kind: 'prize'; gold: number; offers: Offer[]; relic: RelicId | ''; snack: string; from: Fight['kind'] }
	| { kind: 'gift'; relics: RelicId[]; why: 'chest' | 'boss' | 'start' }
	| { kind: 'shop'; cards: Offer[]; relics: Array<{ id: RelicId; price: number; sold?: boolean }>; snacks: Offer[]; drop: number; dropped?: boolean }
	| { kind: 'event'; id: string; said: string }
	| { kind: 'rest'; done: string }
	| { kind: 'won' };
export interface Run {
	v: 1;
	rng: number;
	mode: 'climb' | 'daily';
	day: string;
	hero: 0 | 1 | 2;
	mate: string;
	mateLv: number;
	heat: number;
	twists: TwistId[];
	act: number;
	worlds: StyleId[];
	map: Array<Array<Stop | null>>;
	row: number;
	lane: number;
	hp: number;
	max: number;
	gold: number;
	deck: Held[];
	relics: RelicId[];
	snacks: string[];
	room: Room | null;
	fight: Fight | null;
	/** a card to choose: for what */
	ask: { what: 'drop' | 'up' | 'copy' | 'morph'; n: number } | null;
	/** optional real-work HaloWebUI boon carried for this climb */
	boon?: WorkBoonId;
	u: number;
	drops: number;
	again: number;
	/** how many worlds a 真事卡 has brought something in */
	helped?: number;
	revived: boolean;
	won: boolean;
	over: boolean;
	tal: Record<string, number>;
	/** ids that can turn up */
	pool: string[];
	rpool: RelicId[];
	shards: number;
	floors: number;
	elites: number;
	bosses: number;
	best: number;
	seen: Record<string, number>;
	beaten: Record<string, number>;
	at: number;
}
export type Beat =
	| { k: 'hit'; who: number; n: number; held: number }
	| { k: 'burn'; who: number; n: number }
	| { k: 'block'; who: number; n: number }
	| { k: 'heal'; who: number; n: number }
	| { k: 'st'; who: number; id: StatusId; n: number }
	| { k: 'act'; who: number; name: string; hit: boolean }
	| { k: 'fire'; i: number; who: number }
	| { k: 'die'; who: number }
	| { k: 'page'; n: number }
	| { k: 'say'; who: number; text: string };
/** who: the foe's `u`; this is oneself */
export const ME = -1;
export const ROWS = 9;
export const LANES = 4;
export const HAND_MOST = 10;

// ---- chance, kept with the climb ----
export const dice = (run: { rng: number }) => () => {
	run.rng = (run.rng + 0x6d2b79f5) >>> 0;
	let t = run.rng;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (rand: () => number, a: number, b: number) => a + Math.floor(rand() * (b - a + 1));
export const has = (run: Run, id: RelicId) => run.relics.includes(id);
const twist = (run: Run, id: TwistId) => run.twists.includes(id);
const mate = (run: Run, id: string) => (run.mate === id ? run.mateLv : 0);
const held = (run: Run, id: string, up = false): Held => ({ u: ++run.u, id, up: up && Object.keys(cardOf(id).up).length > 0 });

// ---- setting out ----
export interface Start {
	hero: 0 | 1 | 2;
	mate: string;
	heat: number;
	mode: 'climb' | 'daily';
	day: string;
	seed: number;
	/** Optional bounded live-duty boosts (climb mode only; ignored in daily for fairness). */
	liveHp?: number;
	liveGold?: number;
	/** Optional HaloWebUI work boon unlocked by today's real work (climb mode only). */
	boon?: WorkBoonId | '';
}
export const dailyOf = (day: string) => {
	const rng = { rng: hash(`deck.${day}`) };
	const rand = dice(rng);
	return { hero: Math.floor(rand() * 3) as 0 | 1 | 2, twists: shuffle(twists, rand).slice(0, 2).map((t) => t.id), seed: hash(`deck.seed.${day}`) };
};
export function setOut(s: OrbitSave, go: Start): Run {
	const daily = go.mode === 'daily' ? dailyOf(go.day) : null;
	const hero = daily?.hero ?? go.hero;
	const m = mateOf(go.mate);
	const run: Run = {
		v: 1, rng: daily?.seed ?? go.seed, mode: go.mode, day: go.day, hero, mate: m && mateLevel(s, m) ? m.id : '', mateLv: m ? mateLevel(s, m) : 0, heat: daily ? 3 : Math.min(HEAT_MAX, go.heat), twists: daily?.twists ?? [],
		act: 0, worlds: [], map: [], row: -1, lane: -1, hp: 0, max: 0, gold: 99, deck: [], relics: [], snacks: [], room: null, fight: null, ask: null, u: 0, drops: 0, again: talentOf(s, 'again'), revived: false, won: false, over: false,
		tal: Object.fromEntries(['mend', 'luck', 'sell', 'study'].map((id) => [id, talentOf(s, id)])),
		// what is not open yet cannot turn up; the day's climb is the same for everybody
		pool: cards.filter((one) => one.rare > 0 && (one.by === hero || one.by === 3) && (daily || cardOpen(s, one))).map((one) => one.id),
		rpool: relics.filter((r) => r.rare < 4 && (r.by === undefined || r.by === hero) && (daily || relicOpen(s, r))).map((r) => r.id),
		shards: 0, floors: 0, elites: 0, bosses: 0, best: 0, seen: {}, beaten: {}, at: Date.now(),
		...(daily || !go.boon ? {} : { boon: go.boon })
	};
	const rand = dice(run);
	run.worlds = shuffle(worldIds, rand);
	const liveHp = daily ? 0 : Math.max(0, Math.min(8, Math.floor(go.liveHp ?? 0)));
	const liveGold = daily ? 0 : Math.max(0, Math.min(35, Math.floor(go.liveGold ?? 0)));
	run.max = LIVES[hero] + heroLife(heroLevel(s, hero).level) + talentOf(s, 'life') * 2 + mate(run, 'halo') * 4 + liveHp;
	if (twist(run, 'glass')) run.max = Math.round(run.max * 0.7);
	run.hp = run.heat >= 12 ? Math.round(run.max * 0.9) : run.max;
	run.gold += talentOf(s, 'gold') * 15 + steady(num(s, 'lv.yard')) * YARD_GOLD + liveGold + (twist(run, 'rich') ? 300 : 0);
	const start = twist(run, 'thin') ? START_DECK[hero].filter((_, i) => i < 2 || (i > 3 && i < 6) || i > 7) : START_DECK[hero];
	run.deck = start.map((id) => held(run, id));
	for (const one of shuffle(run.deck, rand).slice(0, talentOf(s, 'drill'))) one.up = true;
	if (run.heat >= 6) run.deck.push(held(run, 'z-bug'));
	const packed = twist(run, 'hungry') ? SNACKS_MOST : talentOf(s, 'bento');
	for (let i = 0; i < packed; i++) gainSnack(run, pick(snacks, rand).id);
	if (twist(run, 'gifted')) for (let i = 0; i < 3; i++) gainRelic(run, rollRelic(run, [1, 2]));
	const bond = daily ? 0 : talentOf(s, 'bond');
	if (bond) run.room = { kind: 'gift', why: 'start', relics: rollRelics(run, bond + 1, [1]) };
	run.map = drawMap(run);
	return run;
}

export function drawMap(run: Run): Run['map'] {
	const rand = dice(run);
	const map: Run['map'] = Array.from({ length: ROWS }, () => Array(LANES).fill(null));
	for (let walk = 0; walk < 5; walk++) {
		let lane = walk < 2 ? walk * 2 + Math.floor(rand() * 2) : Math.floor(rand() * LANES);
		for (let r = 0; r < ROWS; r++) {
			const here = (map[r][lane] ??= { kind: 'fight', to: [] });
			if (r === ROWS - 1) break;
			let next = Math.max(0, Math.min(LANES - 1, lane + Math.floor(rand() * 3) - 1));
			// two roads never cross
			if (next !== lane && map[r][next]?.to.includes(lane)) next = lane;
			if (!here.to.includes(next)) here.to.push(next);
			lane = next;
		}
	}
	const elite = 13 * (run.heat >= 1 ? 1.4 : 1) * (twist(run, 'elite') ? 2 : 1);
	for (let r = 0; r < ROWS; r++) {
		map[r].forEach((stop, lane) => {
			if (!stop) return;
			stop.to.sort((p, q) => p - q);
			if (r === 0) stop.kind = 'fight';
			else if (r === 4) stop.kind = 'chest';
			else if (r === ROWS - 1) stop.kind = 'rest';
			else {
				const before = map[r - 1].filter((p) => p?.to.includes(lane)).map((p) => p!.kind);
				const may: Array<[NodeKind, number]> = [['fight', 44], ['event', 24], ['elite', r >= 3 ? elite : 0], ['shop', r >= 2 ? 11 : 0], ['rest', r >= 3 && r < ROWS - 2 ? 10 : 0]];
				stop.kind = pickWeighted(may, ([kind, w]) => (kind !== 'fight' && kind !== 'event' && before.includes(kind) ? 0 : w), rand)[0];
			}
		});
	}
	return map;
}
/** The lanes one can go to now; on the last row, the boss. */
export const waysOn = (run: Run): number[] => (run.row < 0 ? run.map[0].flatMap((stop, i) => (stop ? [i] : [])) : run.row >= ROWS - 1 ? [-1] : (run.map[run.row][run.lane]?.to ?? []));
export const styleNow = (run: Run) => styleOf(run.worlds[run.act % run.worlds.length]);

/** Go to a lane of the next row, or to the boss behind the last. */
export function enter(run: Run, lane: number) {
	if (run.room || run.over || !waysOn(run).includes(lane)) return;
	run.row++;
	run.lane = lane;
	run.floors++;
	const rand = dice(run);
	let kind: NodeKind = lane < 0 ? 'boss' : run.map[run.row][lane]!.kind;
	if (kind === 'event') {
		const roll = rand();
		if (roll < 0.12) kind = 'fight';
		else if (roll < 0.18) kind = 'shop';
	}
	if (kind === 'fight' || kind === 'elite' || kind === 'boss') beginFight(run, kind);
	else if (kind === 'chest') run.room = { kind: 'gift', why: 'chest', relics: rollRelics(run, 2, [1, 2, 3]) };
	else if (kind === 'rest') run.room = { kind: 'rest', done: '' };
	else if (kind === 'shop') run.room = openShop(run);
	else run.room = { kind: 'event', id: pick(eventIds.filter((id) => !run.seen[`e.${id}`]).length ? eventIds.filter((id) => !run.seen[`e.${id}`]) : eventIds, rand), said: '' };
	if (run.room?.kind === 'event') run.seen[`e.${run.room.id}`] = 1;
}
/** filled in by deck-events.ts, which knows the stories */
export let eventIds: string[] = [];
export const setEvents = (ids: string[]) => (eventIds = ids);

// ---- who stands there ----
const actHp = (run: Run) => [0.84, 1.45, 2.1][run.act] ?? 2.1 * Math.pow(1.38, run.act - 2);
const actHit = (run: Run) => [0.86, 1.2, 1.52][run.act] ?? 1.52 * Math.pow(1.2, run.act - 2);
const hpMul = (run: Run) => actHp(run) * (1 + Math.max(0, run.row) * 0.02) * (run.heat >= 7 ? 1.08 : 1) * (run.heat >= 15 ? 1.1 : 1) * (twist(run, 'horde') ? 1.25 : 1);
const hitMul = (run: Run, boss: boolean) => actHit(run) * (run.heat >= 2 ? 1.08 : 1) * (run.heat >= 9 ? 1.08 : 1) * (run.heat >= 19 ? 1.1 : 1) * (boss && run.heat >= 10 ? 1.12 : 1);
const nextAct = (foe: FoeIn, rand: () => number) => pick(foe.order[foe.step % foe.order.length], rand);

function foeAt(run: Run, i: number, kind: 'foe' | 'elite', rand: () => number): FoeIn {
	const world = styleNow(run);
	const way = wayAt(world.id, i);
	const t = ways[way];
	const big = kind === 'elite';
	const hp = Math.round((big ? between(rand, 64, 74) * (run.heat >= 3 ? 1.15 : 1) : between(rand, ...t.hp)) * hpMul(run));
	const st: St = { ...t.st };
	if (big) for (const fix of shuffle(affixes, rand).slice(0, run.heat >= 14 ? 2 : 1)) for (const [id, v] of Object.entries(fix.st)) st[id as StatusId] = (st[id as StatusId] ?? 0) + v;
	const foe: FoeIn = {
		u: ++run.u, art: `foe-${world.id === 'space' ? '' : `${world.id}-`}${i}`, name: (big ? '精英 · ' : '') + world.foes[i], key: `foe.${world.id}.f${i}`, kind, acts: t.acts, order: t.order,
		hp, max: hp, block: 0, pow: hitMul(run, false) * (big ? 1.3 : 1), st, step: Math.floor(rand() * t.order.length), next: 0, size: big ? 1.3 : 1, splits: way === 'split'
	};
	if (way === 'brute' || way === 'bomb') foe.step = 0;
	if (run.heat >= 16) foe.st.str = (foe.st.str ?? 0) + 1;
	foe.next = nextAct(foe, rand);
	return foe;
}
function bossIn(run: Run, i: number, rand: () => number, share = 1): FoeIn {
	const world = styleNow(run);
	const t = bossAt(world.id, i);
	const hp = Math.round(t.hp * hpMul(run) * share * (run.heat >= 4 ? 1.15 : 1));
	const foe: FoeIn = {
		u: ++run.u, art: `boss-${world.id === 'space' ? '' : `${world.id}-`}${i}`, name: world.bosses[i], key: `foe.${world.id}.b${i}`, kind: 'boss', acts: t.acts, order: t.order,
		hp, max: hp, block: 0, pow: hitMul(run, true), st: { ...t.st }, step: 0, next: 0, size: 1.6, rage: t.rage, tip: t.tip
	};
	if (run.heat >= 16) foe.st.str = (foe.st.str ?? 0) + 1;
	if (run.heat >= 18) foe.st.scale = (foe.st.scale ?? 0) + 4;
	foe.next = nextAct(foe, rand);
	return foe;
}
export function beginFight(run: Run, kind: Fight['kind'], log: Beat[] = []) {
	const rand = dice(run);
	const foes: FoeIn[] = [];
	const n = styleNow(run).foes.length;
	if (kind === 'boss') {
		const first = Math.floor(rand() * bossCount(styleNow(run).id));
		const two = run.heat >= 20 && run.act === 2;
		foes.push(bossIn(run, first, rand, two ? 0.68 : 1));
		if (two) foes.push(bossIn(run, (first + 1) % bossCount(styleNow(run).id), rand, 0.68));
	} else if (kind === 'elite') foes.push(foeAt(run, Math.floor(rand() * n), 'elite', rand));
	else {
		// so much of them in all, whoever they are
		let left = run.row < 3 ? 38 : 58;
		while (left > 10 && foes.length < 3) {
			const fitting = Array.from({ length: n }, (_, i) => i).filter((i) => ways[wayAt(styleNow(run).id, i)].hp[0] <= left + 6);
			if (!fitting.length) break;
			const i = pick(fitting, rand);
			const t = ways[wayAt(styleNow(run).id, i)];
			for (let k = between(rand, ...t.n); k > 0 && foes.length < 3 && left > t.hp[0] - 12; k--) {
				foes.push(foeAt(run, i, 'foe', rand));
				left -= t.hp[0];
			}
		}
	}
	const me: St = {};
	const give = (id: StatusId, v: number) => v > 0 && (me[id] = (me[id] ?? 0) + v);
	if (has(run, 'cactus')) give('thorns', 3);
	if (has(run, 'dumb')) give('str', 1);
	if (has(run, 'scarf')) give('dex', 1);
	if (has(run, 'dice')) {
		const [id, v] = pick([['str', 2], ['dex', 2], ['scale', 4], ['regen', 2]] as Array<[StatusId, number]>, rand);
		give(id, v);
	}
	if (twist(run, 'glass')) give('str', 3);
	if (mate(run, 'glm')) give('thorns', 1 + Math.ceil(mate(run, 'glm') / 2));
	if (mate(run, 'gemini')) give('dex', 1);
	if (mate(run, 'grok')) give('str', 1);
	if (run.boon === 'paper') give('dex', 1);
	for (const foe of foes) {
		if (has(run, 'lens') || run.boon === 'ask') foe.st.vul = (foe.st.vul ?? 0) + 1;
		if (has(run, 'fan')) foe.st.weak = 1;
		if (has(run, 'anchor')) foe.st.str = (foe.st.str ?? 0) + 1;
		if (has(run, 'compass') && foe.kind !== 'foe') foe.hp = Math.round(foe.hp * 0.8);
	}
	const deck = shuffle(run.deck, rand).map((one) => ({ ...one }));
	run.fight = {
		kind, turn: 0, phase: 'me', queue: [], foes, energy: 0, block: 0, st: me, pages: (has(run, 'ink') ? 3 : 0) + (run.boon === 'paper' ? 2 : 0), turrets: has(run, 'toolbox') ? ['laser'] : [],
		draw: deck, hand: [], pile: [], gone: [], played: 0, attacks: 0, total: 0, later: { draw: 0, energy: 0 }, firstHit: true, struck: false, boonSkillUsed: false, boonEnergyTurn: false
	};
	run.room = { kind: 'fight' };
	openTurn(run, log);
}

// ---- blows ----
const change = (st: St, id: StatusId, v: number) => {
	const now = (st[id] ?? 0) + v;
	if (now === 0 || (now < 0 && id !== 'str' && id !== 'dex')) delete st[id];
	else st[id] = now;
};
/** A printed number as it lands on this foe (on nobody in particular: null). */
export function blowOf(run: Run, base: number, id: string, foe: FoeIn | null): number {
	const f = run.fight!;
	let v = base + (f.st.str ?? 0) + (id === 'a-dart' ? (f.st.dartup ?? 0) : 0);
	if (f.firstHit && id) v += (has(run, 'clip') ? 8 : 0) + mate(run, 'minimax') * 4;
	if (f.st.weak) v *= 0.75;
	if (foe?.st.vul) v *= 1.5;
	if (foe?.kind === 'boss' && mate(run, 'grok')) v *= 1 + mate(run, 'grok') * 0.04;
	return Math.max(0, Math.floor(v + 0.001));
}
export const guardOf = (run: Run, base: number) => Math.max(0, base + (run.fight?.st.dex ?? 0));
/** What a foe means to do to me now, one blow of it. */
export function threatOf(run: Run, foe: FoeIn, act = foe.acts[foe.next]): number {
	let v = Math.round((act.hit ?? 0) * foe.pow) + (foe.st.str ?? 0);
	if (foe.st.weak) v *= 0.75;
	if (run.fight?.st.vul) v *= 1.5;
	return Math.max(0, Math.floor(v + 0.001));
}
/** All that is coming at the end of this turn. */
export const threatAll = (run: Run) => alive(run).reduce((sum, foe) => sum + (foe.acts[foe.next].hit && !foe.st.stun ? threatOf(run, foe) * (foe.acts[foe.next].times ?? 1) : 0), 0);
export const alive = (run: Run) => run.fight?.foes.filter((foe) => foe.hp > 0) ?? [];

function wound(run: Run, foe: FoeIn, n: number, log: Beat[], through = false) {
	if (foe.hp <= 0) return;
	const kept = through ? 0 : Math.min(foe.block, n);
	foe.block -= kept;
	foe.hp = Math.max(0, foe.hp - (n - kept));
	log.push(through ? { k: 'burn', who: foe.u, n } : { k: 'hit', who: foe.u, n: n - kept, held: kept });
	run.best = Math.max(run.best, n);
	if (foe.hp <= 0) {
		log.push({ k: 'die', who: foe.u });
		run.beaten[foe.key] = (run.beaten[foe.key] ?? 0) + 1;
		if (has(run, 'domino')) for (const other of alive(run)) wound(run, other, 10, log);
	} else if (foe.splits && foe.hp <= foe.max / 2) {
		foe.splits = false;
		foe.size = 0.78;
		foe.max = foe.hp;
		if (alive(run).length < 4) {
			const twin: FoeIn = { ...foe, u: ++run.u, st: { ...foe.st }, block: 0, step: foe.step + 1 };
			twin.next = nextAct(twin, dice(run));
			run.fight!.foes.push(twin);
			log.push({ k: 'say', who: twin.u, text: '分成两个了！' });
		}
	} else if (foe.rage && foe.hp <= foe.max / 2) {
		for (const [id, v] of Object.entries(foe.rage)) change(foe.st, id as StatusId, v);
		foe.rage = undefined;
		log.push({ k: 'say', who: foe.u, text: '发怒了！' });
	}
}
function strike(run: Run, foe: FoeIn, n: number, log: Beat[]) {
	if (foe.hp <= 0) return;
	wound(run, foe, n, log);
	if (foe.st.thorns) suffer(run, foe.st.thorns, log);
}
/** What is done to me; `through` what no guard stops. */
function suffer(run: Run, n: number, log: Beat[], through = false) {
	const f = run.fight!;
	const kept = through ? 0 : Math.min(f.block, n);
	f.block -= kept;
	let left = n - kept;
	if (left > 0 && !through && has(run, 'mirror') && !f.struck) {
		f.struck = true;
		left = Math.max(0, left - 4);
	}
	run.hp -= left;
	log.push(through ? { k: 'burn', who: ME, n: left } : { k: 'hit', who: ME, n: left, held: kept });
	if (run.hp > 0) return;
	if (f.st.life) {
		change(f.st, 'life', -1);
		run.hp = Math.min(run.max, 25);
		log.push({ k: 'say', who: ME, text: '还有一条命！' });
	} else if (has(run, 'phoenix') && !run.revived) {
		run.revived = true;
		run.hp = Math.round(run.max * 0.4);
		log.push({ k: 'say', who: ME, text: '凤凰羽烧起来了！' });
	} else {
		run.hp = 0;
		run.over = true;
	}
}
function mend(run: Run, n: number, log: Beat[]) {
	const v = Math.min(run.max - run.hp, Math.round(n));
	if (v <= 0) return;
	run.hp += v;
	log.push({ k: 'heal', who: ME, n: v });
}
function guard(run: Run, n: number, log: Beat[]) {
	if (n <= 0) return;
	run.fight!.block += n;
	log.push({ k: 'block', who: ME, n });
}
function giveMe(run: Run, id: StatusId, n: number, log: Beat[]) {
	change(run.fight!.st, id, n);
	log.push({ k: 'st', who: ME, id, n });
}
function giveFoe(run: Run, foe: FoeIn, id: StatusId, n: number, log: Beat[]) {
	if (foe.hp <= 0) return;
	const v = id === 'burn' && has(run, 'jar') ? n + 1 : n;
	change(foe.st, id, v);
	log.push({ k: 'st', who: foe.u, id, n: v });
}
function gainPages(run: Run, n: number, log: Beat[]) {
	const f = run.fight!;
	f.pages += n;
	log.push({ k: 'page', n });
	if (f.st.margin) guard(run, f.st.margin * n, log);
}
function takeCards(run: Run, n: number) {
	const f = run.fight!;
	for (let i = 0; i < n && f.hand.length < HAND_MOST; i++) {
		if (!f.draw.length) {
			if (!f.pile.length) return;
			f.draw = shuffle(f.pile, dice(run));
			f.pile = [];
		}
		f.hand.push(f.draw.pop()!);
	}
}
function shoot(run: Run, log: Beat[]) {
	const f = run.fight!;
	f.turrets.forEach((id, i) => {
		const live = alive(run);
		const n = turrets[id].n + (f.st.focus ?? 0);
		if (id === 'shield') {
			log.push({ k: 'fire', i, who: ME });
			guard(run, n, log);
		} else if (id === 'repair') {
			log.push({ k: 'fire', i, who: ME });
			mend(run, n, log);
		} else if (live.length) {
			const target = pick(live, dice(run));
			log.push({ k: 'fire', i, who: target.u });
			for (const foe of id === 'tesla' ? live : [target]) wound(run, foe, n, log);
		}
	});
}

function resolve(run: Run, fx: readonly Fx[], id: string, target: FoeIn | null, log: Beat[]) {
	const f = run.fight!;
	const rand = dice(run);
	// what it counts is counted before it begins: a card that spends its pages twice would else count none
	const pages = f.pages;
	let spent = false;
	for (const x of fx) {
		if (run.over) return;
		if ('hit' in x) {
			let times = x.times ?? 1;
			if (x.per === 'page') times = pages;
			if (x.per === 'played') times = f.played;
			const base = x.per === 'block' ? f.block : x.hit;
			if (x.spend) spent = true;
			for (let i = 0; i < times; i++) {
				const live = alive(run);
				if (!live.length || run.over) break;
				const on = x.all ? live : x.random ? [pick(live, rand)] : [target && target.hp > 0 ? target : live[0]];
				for (const foe of on) strike(run, foe, blowOf(run, base, id, foe) * (x.hurtMore === 'burn' && foe.st.burn ? 2 : 1), log);
			}
		} else if ('block' in x) guard(run, x.per === 'page' ? guardOf(run, x.block) * pages : guardOf(run, x.block), log);
		else if ('draw' in x) takeCards(run, x.draw);
		else if ('energy' in x) f.energy += x.energy;
		else if ('page' in x) gainPages(run, x.page, log);
		else if ('pages' in x) gainPages(run, f.pages, log);
		else if ('turret' in x) {
			for (let i = 0; i < (x.n ?? 1); i++) {
				// no room left: the oldest goes off once more and makes way
				if (f.turrets.length >= SLOTS) f.turrets.shift();
				f.turrets.push(x.turret);
			}
		} else if ('fire' in x) for (let i = 0; i < x.fire; i++) shoot(run, log);
		else if ('tear' in x) {
			const n = f.turrets.length;
			f.turrets = [];
			for (let i = 0; i < n; i++) {
				const live = alive(run);
				if (live.length) {
					const foe = target && target.hp > 0 ? target : pick(live, rand);
					strike(run, foe, blowOf(run, x.tear, id, foe), log);
				}
				takeCards(run, 1);
			}
		} else if ('me' in x) giveMe(run, x.me, x.n, log);
		else if ('foe' in x) for (const foe of x.all ? alive(run) : target ? [target] : alive(run).slice(0, 1)) giveFoe(run, foe, x.foe, x.n, log);
		else if ('heal' in x) mend(run, x.heal, log);
		else if ('lose' in x) suffer(run, x.lose, log, true);
		else if ('gold' in x) run.gold += x.gold;
		else if ('add' in x) for (let i = 0; i < x.n; i++) x.to === 'hand' && f.hand.length < HAND_MOST ? f.hand.push(held(run, x.add)) : f.pile.push(held(run, x.add));
		else if ('copy' in x) {
			const from = f.hand.filter((h) => cardOf(h.id).cost >= 0 && cardOf(h.id).kind !== 'curse');
			if (from.length && f.hand.length < HAND_MOST) f.hand.push({ ...pick(from, rand), u: ++run.u, free: true });
		} else if ('redraw' in x) {
			f.pile.push(...f.hand);
			f.hand = [];
			takeCards(run, x.redraw);
		} else if ('cleanse' in x) for (const bad of ['vul', 'weak', 'burn'] as const) delete f.st[bad];
		else if ('later' in x) {
			f.later.draw += x.later.draw ?? 0;
			f.later.energy += x.later.energy ?? 0;
		} else if ('boil' in x) {
			if (target?.st.burn) giveFoeExact(target, target.st.burn * (x.boil - 1), log);
		} else if ('pop' in x) for (let i = 0; i < x.pop; i++) for (const foe of alive(run)) if (foe.st.burn) wound(run, foe, foe.st.burn, log, true);
	}
	if (spent) f.pages = 0;
}
const giveFoeExact = (foe: FoeIn, n: number, log: Beat[]) => {
	change(foe.st, 'burn', n);
	log.push({ k: 'st', who: foe.u, id: 'burn', n });
};

export const priceNow = (one: Held) => (one.free ? 0 : costOf(cardOf(one.id), one.up));
export const canPlay = (run: Run, one: Held) => !!run.fight && run.fight.phase === 'me' && !run.over && cardOf(one.id).cost >= 0 && priceNow(one) <= run.fight.energy;

/** Play a card from the hand on a foe (by `u`; the first one standing when it does not say). */
export function playCard(run: Run, u: number, foeU: number | null, log: Beat[] = []): boolean {
	const f = run.fight;
	const one = f?.hand.find((h) => h.u === u);
	if (!f || !one || !canPlay(run, one)) return false;
	const card = cardOf(one.id);
	const target = alive(run).find((foe) => foe.u === foeU) ?? alive(run)[0] ?? null;
	f.energy -= priceNow(one);
	f.hand = f.hand.filter((h) => h !== one);
	f.played++;
	f.total++;
	run.seen[card.id] = (run.seen[card.id] ?? 0) + 1;
	const attack = card.kind === 'attack';
	let rounds = 1;
	if (attack) {
		f.attacks++;
		if (f.st.echo) {
			change(f.st, 'echo', -1);
			rounds++;
		}
		if (f.firstHit && has(run, 'prism')) rounds++;
	}
	for (let i = 0; i < rounds && !run.over; i++) resolve(run, fxOf(card, one.up), card.id, target, log);
	if (attack) {
		f.firstHit = false;
		if (f.st.toxin && target) giveFoe(run, target, 'burn', f.st.toxin, log);
		if (has(run, 'duck') && f.attacks % 3 === 0) giveMe(run, 'str', 1, log);
	}
	if (has(run, 'metro') && f.total % 8 === 0) f.energy++;
	if (run.boon === 'draw' && card.kind === 'skill' && !f.boonSkillUsed) {
		f.boonSkillUsed = true;
		takeCards(run, 1);
	}
	if (run.boon === 'discuss' && f.played === 4 && !f.boonEnergyTurn) {
		f.boonEnergyTurn = true;
		f.energy++;
		log.push({ k: 'say', who: ME, text: '圆桌共振 +1 能量' });
	}
	// a power stays in the air; what is used up is gone for this fight
	if (card.kind !== 'power') (goneOf(card, one.up) ? f.gone : f.pile).push({ u: one.u, id: one.id, up: one.up });
	settle(run, log);
	return true;
}
export function eat(run: Run, i: number, foeU: number | null, log: Beat[] = []): boolean {
	const id = run.snacks[i];
	if (!id || run.over) return false;
	const snack = snackOf(id);
	if (!run.fight) {
		// between fights only what heals is of use
		const fx = snack.fx.find((x) => 'heal' in x);
		if (!fx || !('heal' in fx) || run.hp >= run.max) return false;
		run.hp = Math.min(run.max, run.hp + fx.heal);
	} else {
		if (run.fight.phase !== 'me') return false;
		resolve(run, snack.fx, '', alive(run).find((foe) => foe.u === foeU) ?? null, log);
	}
	run.snacks.splice(i, 1);
	if (run.fight) settle(run, log);
	return true;
}

// ---- the turn ----
export function openTurn(run: Run, log: Beat[] = []) {
	const f = run.fight!;
	f.turn++;
	f.phase = 'me';
	f.queue = [];
	if (f.turn > 1 && !f.st.keep) f.block = 0;
	const most = 3 + (['sun', 'moon', 'anchor', 'star'] as const).filter((id) => has(run, id)).length + (twist(run, 'horde') ? 1 : 0);
	f.energy = most + f.later.energy + (has(run, 'battery') ? f.energy : 0) + (f.turn === 1 && has(run, 'boots') ? 1 : 0);
	f.played = f.attacks = 0;
	f.struck = false;
	f.boonEnergyTurn = false;
	if (f.st.burn) {
		const n = f.st.burn;
		change(f.st, 'burn', -1);
		suffer(run, n, log, true);
		if (run.over) return;
	}
	if (f.st.ritual) giveMe(run, 'str', f.st.ritual, log);
	if (f.st.scribe) gainPages(run, f.st.scribe, log);
	if (f.st.hive) resolve(run, [{ turret: 'laser', n: f.st.hive }], '', null, log);
	if (has(run, 'clock') && f.turn >= 4) giveMe(run, 'str', 2, log);
	let n = 5 + (f.st.more ?? 0) + f.later.draw + (has(run, 'book') ? 1 : 0) - (has(run, 'moon') ? 1 : 0) + (twist(run, 'library') ? 2 : 0);
	if (f.turn === 1) {
		n += (has(run, 'sticky') ? 2 : 0) + (mate(run, 'mistral') ? (mate(run, 'mistral') >= 4 ? 2 : 1) : 0) + (run.boon === 'task' ? 1 : 0);
		guard(run, (has(run, 'cushion') ? 8 : 0) + (run.boon === 'task' ? 5 : 0) + (mate(run, 'deepseek') ? 3 + mate(run, 'deepseek') * 2 : 0) + mate(run, 'mistral') + (mate(run, 'gemini') > 1 ? mate(run, 'gemini') * 2 : 0), log);
		if (has(run, 'bell')) f.hand.push(held(run, 'a-dart'), held(run, 'a-dart'));
	}
	f.later = { draw: 0, energy: 0 };
	takeCards(run, n);
}
/** My turn is over: turrets, guard, the hand goes down; then it is theirs, one after another. */
export function closeTurn(run: Run, log: Beat[] = []) {
	const f = run.fight;
	if (!f || f.phase !== 'me' || run.over) return;
	for (let i = 0; i < 1 + (f.st.twice ?? 0); i++) shoot(run, log);
	if (f.st.scale) guard(run, f.st.scale, log);
	if (f.st.regen) mend(run, f.st.regen, log);
	if (!f.block && has(run, 'umbrella')) guard(run, 7, log);
	for (const one of f.hand) if (one.id === 'z-ember' && !run.over) suffer(run, 2, log, true);
	if (run.over) return;
	f.pile.push(...f.hand.map(({ u, id, up }) => ({ u, id, up })));
	f.hand = [];
	if (f.st.weak) change(f.st, 'weak', -1);
	settle(run, log);
	if (!run.fight) return;
	f.phase = 'foes';
	f.queue = alive(run).map((foe) => foe.u);
	// a hurt that was there before their turn is a round older after it
	if (f.st.vul) f.queue.push(0);
}
/** The next of them acts; false once all have and it is my turn again. */
export function foeStep(run: Run, log: Beat[] = []): boolean {
	const f = run.fight;
	if (!f || f.phase !== 'foes' || run.over) return false;
	const u = f.queue.shift();
	if (u === undefined) {
		openTurn(run, log);
		return false;
	}
	if (u === 0) {
		change(f.st, 'vul', -1);
		return true;
	}
	const foe = f.foes.find((one) => one.u === u);
	if (!foe || foe.hp <= 0) return true;
	foe.block = 0;
	if (foe.st.burn) {
		const n = foe.st.burn;
		change(foe.st, 'burn', -1);
		wound(run, foe, n, log, true);
		settle(run, log);
		if (foe.hp <= 0) return !!run.fight;
	}
	if (foe.st.stun) {
		change(foe.st, 'stun', -1);
		log.push({ k: 'say', who: u, text: '动不了' });
	} else {
		act(run, foe, log);
		foe.step++;
		foe.next = nextAct(foe, dice(run));
	}
	if (run.over) return false;
	if (foe.hp > 0) {
		if (foe.st.scale) {
			foe.block += foe.st.scale;
			log.push({ k: 'block', who: u, n: foe.st.scale });
		}
		if (foe.st.regen) healFoe(foe, foe.st.regen, log);
		if (foe.st.ritual) change(foe.st, 'str', foe.st.ritual);
		if (foe.st.vul) change(foe.st, 'vul', -1);
		if (foe.st.weak) change(foe.st, 'weak', -1);
	}
	settle(run, log);
	return !!run.fight;
}
const healFoe = (foe: FoeIn, n: number, log: Beat[]) => {
	const v = Math.min(foe.max - foe.hp, n);
	if (v <= 0) return;
	foe.hp += v;
	log.push({ k: 'heal', who: foe.u, n: v });
};
function act(run: Run, foe: FoeIn, log: Beat[]) {
	const f = run.fight!;
	const a = foe.acts[foe.next];
	const friends = a.all ? alive(run) : [foe];
	log.push({ k: 'act', who: foe.u, name: a.name, hit: !!a.hit });
	if (a.hit) {
		for (let i = 0; i < (a.times ?? 1) && foe.hp > 0 && !run.over; i++) {
			if (f.st.dodge) {
				change(f.st, 'dodge', -1);
				log.push({ k: 'say', who: ME, text: '躲开了' });
				continue;
			}
			suffer(run, threatOf(run, foe, a), log);
			if (f.st.thorns && !run.over) wound(run, foe, f.st.thorns, log);
		}
	}
	if (run.over) return;
	if (a.block) {
		foe.block += Math.round(a.block * foe.pow);
		log.push({ k: 'block', who: foe.u, n: Math.round(a.block * foe.pow) });
	}
	if (a.str) for (const one of friends) {
		change(one.st, 'str', a.str);
		log.push({ k: 'st', who: one.u, id: 'str', n: a.str });
	}
	if (a.heal) for (const one of friends) healFoe(one, Math.round(a.heal * actHp(run)), log);
	for (const [id, v] of Object.entries(a.you ?? {})) giveMe(run, id as StatusId, v, log);
	if (a.junk) {
		f.pile.push(held(run, a.junk));
		log.push({ k: 'say', who: ME, text: `多了一张「${cardOf(a.junk).name}」` });
	}
	if (a.call) {
		const world = styleNow(run);
		const small = world.foes.map((_, i) => i).filter((i) => wayAt(world.id, i) === 'swarm');
		for (let i = 0; i < a.call && alive(run).length < 4; i++) {
			const one = foeAt(run, small[0] ?? 0, 'foe', dice(run));
			one.hp = one.max = Math.round(one.max * 0.8);
			one.size = 0.85;
			f.foes.push(one);
			log.push({ k: 'say', who: one.u, text: '来了！' });
		}
	}
	if (a.boom && foe.hp > 0) {
		foe.hp = 0;
		log.push({ k: 'die', who: foe.u });
	}
}
/** Nobody left standing: the fight is won. */
function settle(run: Run, log: Beat[]) {
	const f = run.fight;
	if (!f || run.over || alive(run).length) return;
	const kind = f.kind;
	run.fight = null;
	const back = (has(run, 'tea') ? 5 : 0) + (run.boon === 'gateway' ? 2 : 0) + (run.tal.mend ?? 0) + (mate(run, 'qwen') ? mate(run, 'qwen') + 1 : 0);
	mend(run, back, log);
	run.shards += Math.round((kind === 'boss' ? 24 : kind === 'elite' ? 8 : 2) * (1 + run.act * 0.25));
	if (kind === 'elite') run.elites++;
	if (kind === 'boss') run.bosses++;
	run.room = prizeOf(run, kind);
}
/** Theirs all at once: for the tests, and for who does not want to look. */
export function endTurn(run: Run, log: Beat[] = []) {
	closeTurn(run, log);
	while (foeStep(run, log));
}

// ---- what one finds ----
export function offersOf(run: Run, n: number, kind: Fight['kind'] | 'shop', rand = dice(run), only?: (card: Card) => boolean): Offer[] {
	const luck = (run.tal.luck ?? 0) * 0.04;
	const odds = kind === 'boss' ? [0, 0, 1] : kind === 'elite' ? [0.48, 0.38, 0.14] : [0.62, 0.31, 0.07];
	const [two, three] = [odds[1] * (1 + luck), odds[2] * (1 + luck)];
	const out: Offer[] = [];
	for (let guard_ = 0; out.length < n && guard_ < 80; guard_++) {
		const roll = rand();
		const rare = roll < three ? 3 : roll < three + two ? 2 : 1;
		const own = rand() > 0.2;
		const from = run.pool.map(cardOf).filter((one) => one.rare === rare && (one.by === 3) === !own && !out.some((o) => o.id === one.id) && (only?.(one) ?? true));
		if (!from.length) continue;
		const up = run.heat < 17 && rand() < run.act * 0.12 + mate(run, 'gpt') * 0.06;
		out.push({ id: pick(from, rand).id, up });
	}
	return out;
}
const offerCount = (run: Run) => (twist(run, 'library') ? 2 : 3) + (mate(run, 'gpt') ? 1 : 0);
export function rollRelic(run: Run, rares: number[]): RelicId | '' {
	const rand = dice(run);
	const weight = (r: Relic) => [0, 60, 30, 12, 20][r.rare];
	const free = (ok: (r: Relic) => boolean) => relics.filter((r) => ok(r) && !run.relics.includes(r.id) && (r.rare === 4 || run.rpool.includes(r.id)));
	const from = free((r) => rares.includes(r.rare));
	const any = from.length ? from : free((r) => r.rare < 4);
	return any.length ? pickWeighted(any, weight, rand).id : '';
}
export function rollRelics(run: Run, n: number, rares: number[]): RelicId[] {
	const out: RelicId[] = [];
	for (let i = 0; i < n * 6 && out.length < n; i++) {
		const id = rollRelic(run, rares);
		if (id && !out.includes(id)) out.push(id);
	}
	return out;
}
export function gainRelic(run: Run, id: RelicId | '') {
	if (!id || run.relics.includes(id)) return;
	run.relics.push(id);
	const more = id === 'apple' ? 10 : id === 'whale' ? 20 : 0;
	run.max += more;
	run.hp += more;
}
export const snackRoom = (run: Run) => (run.heat >= 11 ? SNACKS_MOST - 1 : SNACKS_MOST);
export function gainSnack(run: Run, id: string): boolean {
	if (!id || run.snacks.length >= snackRoom(run)) return false;
	run.snacks.push(id);
	return true;
}
export const gainCard = (run: Run, id: string, up = false) => void run.deck.push(held(run, id, up));
export const gainGold = (run: Run, n: number) => void (run.gold = Math.max(0, run.gold + Math.round(n)));

function prizeOf(run: Run, kind: Fight['kind']): Room {
	const rand = dice(run);
	const coin = (kind === 'boss' ? 90 : kind === 'elite' ? between(rand, 28, 38) : between(rand, 12, 20)) * (1 + run.act * 0.15);
	const gold = has(run, 'star') ? 0 : Math.round(coin * (has(run, 'coin') ? 1.4 : 1) * (1 + mate(run, 'hermes') * 0.12) * (run.heat >= 8 ? 0.8 : 1)) + (run.boon === 'gateway' ? 8 : 0);
	const food = twist(run, 'hungry') || rand() < 0.34 + mate(run, 'image') * 0.08;
	return { kind: 'prize', from: kind, gold, offers: offersOf(run, offerCount(run), kind, rand), relic: kind === 'elite' ? rollRelic(run, [1, 2, 3]) : '', snack: food ? pick(snacks, rand).id : '' };
}
/** What the room still has is left there when one goes on. */
/** Once in every world a 真事卡 brings one of two things to take along; not on the climb of the day, which is the
 * same for everyone. */
export const mayHelp = (run: Run) => run.mode === 'climb' && !run.room && !run.fight && !run.ask && !run.over && (run.helped ?? 0) <= run.act;
export function helped(run: Run) {
	if (!mayHelp(run)) return;
	run.helped = run.act + 1;
	const found = rollRelics(run, 2, [1, 2, 3]);
	if (found.length) run.room = { kind: 'gift', why: 'chest', relics: found };
	else gainGold(run, 60);
}
export function takePrize(run: Run, what: 'gold' | 'relic' | 'snack') {
	const room = run.room;
	if (room?.kind !== 'prize') return;
	if (what === 'gold') {
		gainGold(run, room.gold);
		room.gold = 0;
	} else if (what === 'relic') {
		gainRelic(run, room.relic);
		room.relic = '';
	} else if (gainSnack(run, room.snack)) room.snack = '';
}
/** Collect all currently claimable non-card battle rewards (gold, relic, and snack if bag has room) in one tap. */
export function takeAllPrizes(run: Run): number {
	const room = run.room;
	if (room?.kind !== 'prize') return 0;
	let taken = 0;
	if (room.gold > 0) {
		takePrize(run, 'gold');
		taken++;
	}
	if (room.relic) {
		takePrize(run, 'relic');
		taken++;
	}
	if (room.snack && run.snacks.length < snackRoom(run)) {
		takePrize(run, 'snack');
		taken++;
	}
	return taken;
}
/** Summarize deck composition by card kind and upgrade count so players can plan shop removals / campfire upgrades. */
export function deckMixOf(deck: readonly Pick<Held, 'id' | 'up'>[]) {
	let attack = 0;
	let skill = 0;
	let power = 0;
	let curse = 0;
	let upgraded = 0;
	for (const one of deck) {
		const kind = cardOf(one.id).kind;
		if (kind === 'attack') attack++;
		else if (kind === 'skill') skill++;
		else if (kind === 'power') power++;
		else curse++;
		if (one.up) upgraded++;
	}
	return { total: deck.length, attack, skill, power, curse, upgraded };
}
export function takeOffer(run: Run, i: number) {
	const room = run.room;
	if (room?.kind !== 'prize' || !room.offers[i]) return;
	gainCard(run, room.offers[i].id, room.offers[i].up);
	room.offers = [];
}
export function lookAgain(run: Run) {
	const room = run.room;
	if (room?.kind !== 'prize' || !room.offers.length || run.again < 1) return;
	run.again--;
	room.offers = offersOf(run, offerCount(run), room.from);
}
/** On: out of the room, back to the map; after a boss, to what it guarded and the next world. */
export function leaveRoom(run: Run) {
	const room = run.room;
	if (!room || room.kind === 'fight' || run.ask) return;
	if (room.kind === 'prize' && room.from === 'boss') {
		if (run.act === 2 && !run.won) {
			run.won = true;
			run.room = { kind: 'won' };
		} else run.room = { kind: 'gift', why: 'boss', relics: rollRelics(run, 3, [3, 4]) };
		return;
	}
	if (room.kind === 'gift' && room.why === 'boss') climbOn(run);
	run.room = null;
}
function climbOn(run: Run) {
	run.act++;
	run.row = -1;
	run.lane = -1;
	run.hp = Math.min(run.max, Math.round(run.hp + (run.max - run.hp) * 0.7));
	run.map = drawMap(run);
}
/** After the third world: on into 深渊, as deep as it goes. */
export function goDeeper(run: Run) {
	if (run.room?.kind !== 'won') return;
	run.room = { kind: 'gift', why: 'boss', relics: rollRelics(run, 3, [3, 4]) };
}
export function takeGift(run: Run, id: RelicId) {
	const room = run.room;
	if (room?.kind !== 'gift' || !room.relics.includes(id)) return;
	gainRelic(run, id);
	if (room.why === 'chest' && has(run, 'key')) for (const other of room.relics) gainRelic(run, other);
	leaveRoom(run);
}

// ---- shop ----
function openShop(run: Run): Room {
	const rand = dice(run);
	const cut = (has(run, 'cart') ? 0.7 : 1) * (1 - (run.tal.sell ?? 0) * 0.04) * (run.heat >= 13 ? 1.2 : 1);
	const price = (base: number) => Math.round(base * cut * (0.92 + rand() * 0.16));
	return {
		kind: 'shop',
		cards: offersOf(run, 5, 'elite', rand).map((o) => ({ ...o, price: price([0, 48, 74, 145][cardOf(o.id).rare] + (o.up ? 20 : 0)) })),
		relics: rollRelics(run, 3, [1, 2, 3]).map((id) => ({ id, price: price([0, 140, 200, 270][relics.find((r) => r.id === id)!.rare]) })),
		snacks: shuffle(snacks, rand).slice(0, 2).map((s) => ({ id: s.id, up: false, price: price(45) })),
		drop: Math.round((70 + run.drops * 25) * cut * (1 - mate(run, 'jev') * 0.15))
	};
}
export function buyCard(run: Run, i: number) {
	const o = run.room?.kind === 'shop' ? run.room.cards[i] : null;
	if (!o || o.sold || run.gold < o.price!) return;
	run.gold -= o.price!;
	o.sold = true;
	gainCard(run, o.id, o.up);
}
export function buyRelic(run: Run, i: number) {
	const o = run.room?.kind === 'shop' ? run.room.relics[i] : null;
	if (!o || o.sold || run.gold < o.price) return;
	run.gold -= o.price;
	o.sold = true;
	gainRelic(run, o.id);
}
export function buySnack(run: Run, i: number) {
	const o = run.room?.kind === 'shop' ? run.room.snacks[i] : null;
	if (!o || o.sold || run.gold < o.price! || !gainSnack(run, o.id)) return;
	run.gold -= o.price!;
	o.sold = true;
}
export function buyDrop(run: Run) {
	const room = run.room;
	if (room?.kind !== 'shop' || room.dropped || run.gold < room.drop || run.deck.length < 2) return;
	run.gold -= room.drop;
	room.dropped = true;
	run.ask = { what: 'drop', n: 1 };
}

// ---- rest, and choosing a card ----
export const restHeal = (run: Run) => Math.round(run.max * (run.heat >= 5 ? 0.22 : 0.3) + run.max * mate(run, 'kimi') * 0.06) + (has(run, 'pillow') ? 15 : 0);
export function rest(run: Run, what: 'sleep' | 'study' | 'morph') {
	if (run.room?.kind !== 'rest' || run.room.done) return;
	if (what === 'sleep') {
		if (has(run, 'sun')) return;
		const before = run.hp;
		run.hp = Math.min(run.max, run.hp + restHeal(run));
		run.room.done = `睡了一觉，回了 ${run.hp - before} 点生命。`;
	} else if (what === 'morph') {
		if (!choices(run, 'morph').length) return;
		run.ask = { what: 'morph', n: 1 };
		run.room.done = '趁着炭火把旧牌重铸成了一张新招。';
	} else {
		if (!choices(run, 'up').length) return;
		run.ask = { what: 'up', n: 1 };
		run.room.done = '翻来覆去练了一晚上。';
	}
}
export const choices = (run: Run, what: NonNullable<Run['ask']>['what']) =>
	run.deck.filter((one) => (what === 'up' ? !one.up && Object.keys(cardOf(one.id).up).length > 0 : what === 'copy' || what === 'morph' ? cardOf(one.id).kind !== 'curse' : true));
export function answer(run: Run, u: number) {
	const one = run.deck.find((h) => h.u === u);
	if (!run.ask || !one || !choices(run, run.ask.what).includes(one)) return;
	if (run.ask.what === 'up') one.up = true;
	else if (run.ask.what === 'copy') gainCard(run, one.id, one.up);
	else if (run.ask.what === 'morph') {
		const want = Math.min(3, cardOf(one.id).rare + 1);
		const pool = run.pool.filter((id) => id !== one.id && cardOf(id).rare === want);
		const fallback = run.pool.filter((id) => id !== one.id);
		const picked = pick(pool.length ? pool : fallback.length ? fallback : [one.id], dice(run));
		one.id = picked;
		one.up = one.up && Object.keys(cardOf(picked).up).length > 0;
	} else {
		run.deck = run.deck.filter((h) => h !== one);
		run.drops++;
	}
	if (--run.ask.n < 1 || !choices(run, run.ask.what).length) run.ask = null;
}

// ---- the end ----
export interface Result {
	floors: number;
	coins: number;
	shards: number;
	xp: number;
	won: boolean;
}
export function resultOf(run: Run, bonus = 0): Result {
	const k = 1 + run.heat * 0.12;
	const xp = Math.round((run.floors * 9 + run.elites * 25 + run.bosses * 90 + (run.won ? 150 : 0)) * k * (1 + (run.tal.study ?? 0) * 0.05));
	return { floors: run.floors, coins: Math.round((run.floors * 14 + run.elites * 30 + run.bosses * 120 + (run.won ? 400 : 0)) * k * (1 + bonus)), shards: Math.round((run.shards + run.floors) * k), xp, won: run.won };
}
/** To be used inside `change`: what a climb leaves behind. */
export function bank(s: OrbitSave, run: Run): Result {
	const got = resultOf(run, masterBonus(s, 'deck'));
	const daily = run.mode === 'daily';
	earn(s, got.coins);
	add(s, 'shard.in', got.shards);
	add(s, `dk.xp.${run.hero}`, got.xp);
	add(s, 'dk.n');
	addToday(s, 'climb');
	add(s, 'dk.floors', run.floors);
	addToday(s, 'floors', run.floors);
	if (run.elites) add(s, 'dk.elites', run.elites);
	if (run.bosses) {
		add(s, 'dk.bosses', run.bosses);
		addToday(s, 'deckboss', run.bosses);
	}
	atLeast(s, 'dk.best', run.floors);
	atLeast(s, 'dk.blow', run.best);
	if (run.won) {
		add(s, 'dk.won');
		add(s, `dk.won.${run.hero}`);
		// the next step of danger opens once this one was climbed
		if (!daily) atLeast(s, `dk.heat.${run.hero}`, Math.min(HEAT_MAX, run.heat + 1));
		if (!daily && run.heat > 0) atLeast(s, 'dk.heat', run.heat);
	}
	if (daily) {
		if (!(s.day[run.day]?.['deck.daily'] ?? 0)) add(s, 'dk.daily');
		const best = Math.max(s.day[run.day]?.['deck.daily'] ?? 0, run.floors);
		s.day[run.day] = { ...s.day[run.day], 'deck.daily': best };
	}
	for (const [id, n] of Object.entries(run.seen)) {
		const card = cardOf(id);
		if (card.id === id && card.kind !== 'curse') add(s, `dk.c.${id}`, n);
	}
	for (const id of run.relics) add(s, `dk.r.${id}`);
	for (const [key, n] of Object.entries(run.beaten)) add(s, key, n);
	return got;
}
export const heatOpen = (s: OrbitSave, who: number) => Math.min(HEAT_MAX, num(s, `dk.heat.${who}`));
export const isCurse = (id: string) => id in curseNote;

export interface FightAssist {
	playableCount: number;
	incoming: number;
	block: number;
	netDamage: number;
	safe: boolean;
	warnEndTurn: boolean;
}

/** Live combat helper: total incoming damage vs guard and whether ending the turn would leave playable energy unused. */
export function fightAssistOf(run: Run): FightAssist {
	const f = run.fight;
	if (!f || f.phase !== 'me' || run.over) {
		return { playableCount: 0, incoming: 0, block: 0, netDamage: 0, safe: false, warnEndTurn: false };
	}
	const playableCount = f.hand.filter((h) => canPlay(run, h)).length;
	const incoming = threatAll(run);
	const block = f.block;
	const netDamage = Math.max(0, incoming - block);
	return {
		playableCount,
		incoming,
		block,
		netDamage,
		safe: incoming > 0 && netDamage === 0,
		warnEndTurn: f.energy > 0 && playableCount > 0
	};
}
