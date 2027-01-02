/**
 * 开荒: the board where the homes of 数字城区 come from. 6 × 6 cells; three of a kind that touch grow
 * into one of the next kind, from a tuft of grass up to a castle in the sky. Rules only, no DOM; the
 * board is kept in the save (`doc.reclaim`), so that another device goes on with it.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { add, addToday, atLeast, docOf, earn, num, own, today, write } from './save';

export const N = 6;
export const CELLS = N * N;
/** Pictures: the homes are decorations (deco-<id>), the rest static/port/piece-<id>.webp */
export const PIECES = ['', 'grass', 'bush', 'oak', 'cabin', 'cottage', 'villa', 'clock', 'castle', 'sky', 'crystal', 'hammer', 'slime', 'jelly', 'chest', 'bigchest', 'rock'];
export const NAMES = ['', '草丛', '花丛', '大树', '小木屋', '红顶小楼', '蓝顶别墅', '钟楼公馆', '童话城堡', '天空城', '彩虹水晶', '金锤子', '捣蛋史莱姆', '果冻', '宝箱', '大宝箱', '石头'];
export const [FIRST_HOME, LAST_HOME, CRYSTAL, HAMMER, SLIME, JELLY, CHEST, BIGCHEST, ROCK] = [4, 9, 10, 11, 12, 13, 14, 15, 16];
export const pieceArt = (piece: number) => (piece >= FIRST_HOME && piece <= LAST_HOME ? `deco-${PIECES[piece]}` : `piece-${PIECES[piece]}`);
export const NOTES: Record<number, string> = {
	[CRYSTAL]: '万能：放在两个一样的旁边就能合',
	[HAMMER]: '点一样东西把它敲掉',
	[SLIME]: '每步乱走一格，围死它会变果冻',
	[ROCK]: '占地方，三块石头能换宝箱'
};
/** what three of a kind become; chests are opened for coins */
const NEXT: Record<number, number> = { 1: 2, 2: 3, 3: 4, 4: 5, 5: 6, 6: 7, 7: 8, 8: 9, 9: BIGCHEST, [JELLY]: CHEST, [ROCK]: CHEST, [CHEST]: BIGCHEST };
const SCORE = [0, 0, 20, 80, 300, 1000, 3500, 12000, 40000, 150000, 0, 0, 0, 0, 60, 500, 0];
const COIN = [0, 0, 1, 3, 9, 28, 85, 260, 800, 2500, 0, 0, 0, 0, 0, 0, 0];
export const OPEN: Record<number, number> = { [CHEST]: 25, [BIGCHEST]: 220 };
export type Tool = 'undo' | 'crystal' | 'hammer';
const TOOL_PRICE: Record<Tool, number> = { undo: 40, crystal: 150, hammer: 80 };

export interface Run {
	b: number[];
	cur: number;
	hold: number;
	seed: number;
	score: number;
	coins: number;
	turn: number;
	top: number;
	over: boolean;
	tools: Record<Tool, number>;
	/** the day of a 今日地图, '' for a free board */
	date: string;
}
export type Event =
	| { type: 'put'; to: number; piece: number }
	| { type: 'smash'; to: number; piece: number }
	| { type: 'open'; to: number; piece: number; coins: number }
	| { type: 'merge'; from: number[]; to: number; made: number; chain: number }
	| { type: 'walk'; from: number; to: number }
	| { type: 'trap'; cells: number[] };

/** The dice lie in the board: one step back and on again, and the luck is the same. */
function roll(run: Run): number {
	run.seed = (run.seed + 0x6d2b79f5) >>> 0;
	let t = run.seed;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const ODDS: Array<[number, number]> = [[1, 0.62], [2, 0.155], [3, 0.035], [4, 0.01], [SLIME, 0.12], [CRYSTAL, 0.03], [HAMMER, 0.03]];
function draw(run: Run): number {
	let r = roll(run);
	for (const [piece, odds] of ODDS) {
		if (r < odds) return piece;
		r -= odds;
	}
	return 1;
}
export const SIDES: number[][] = Array.from({ length: CELLS }, (_, c) => {
	const x = c % N;
	return [...(x > 0 ? [c - 1] : []), ...(x < N - 1 ? [c + 1] : []), ...(c >= N ? [c - N] : []), ...(c < CELLS - N ? [c + N] : [])];
});
/** All of one kind that hang together with `cell`, itself counted as `piece`. */
export function group(b: readonly number[], cell: number, piece = b[cell]): number[] {
	const seen = new Set([cell]);
	for (const at of seen) for (const s of SIDES[at]) if (b[s] === piece) seen.add(s);
	return [...seen];
}
export const canMerge = (b: readonly number[], cell: number, piece: number) => !!NEXT[piece] && group(b, cell, piece).length >= 3;
/** What a crystal turns into: the highest that grows there, else a rock. */
export const crystalAs = (b: readonly number[], cell: number) =>
	[9, 8, 7, 6, 5, 4, 3, 2, 1, CHEST, JELLY, ROCK].find((p) => SIDES[cell].some((s) => b[s] === p) && canMerge(b, cell, p)) ?? ROCK;

function settle(run: Run, cell: number, events: Event[]) {
	for (let chain = 1; canMerge(run.b, cell, run.b[cell]); chain++) {
		const from = group(run.b, cell);
		const made = NEXT[run.b[cell]];
		const extra = 1 + 0.5 * (from.length - 3);
		for (const c of from) run.b[c] = 0;
		run.b[cell] = made;
		run.score += Math.round(SCORE[made] * extra);
		run.coins += Math.round(COIN[made] * extra);
		if (made <= LAST_HOME) run.top = Math.max(run.top, made);
		events.push({ type: 'merge', from: from.filter((c) => c !== cell), to: cell, made, chain });
	}
}
function moveSlimes(run: Run, events: Event[]) {
	const { b } = run;
	const moved = new Set<number>();
	for (let c = 0; c < CELLS; c++) {
		if (b[c] !== SLIME || moved.has(c)) continue;
		const free = SIDES[c].filter((s) => !b[s]);
		if (!free.length) continue;
		const to = free[Math.floor(roll(run) * free.length)];
		b[c] = 0;
		b[to] = SLIME;
		moved.add(to);
		events.push({ type: 'walk', from: c, to });
	}
	const done = new Set<number>();
	for (let c = 0; c < CELLS; c++) {
		if (b[c] !== SLIME || done.has(c)) continue;
		const pack = group(b, c);
		for (const p of pack) done.add(p);
		if (pack.some((p) => SIDES[p].some((s) => !b[s]))) continue;
		for (const p of pack) b[p] = JELLY;
		events.push({ type: 'trap', cells: pack });
		settle(run, pack[pack.length - 1], events);
	}
}
const isOver = (run: Run) => !run.b.includes(0) && run.cur !== HAMMER && run.hold !== HAMMER && !run.b.some((p) => OPEN[p]);
const copyOf = (run: Run): Run => ({ ...run, b: [...run.b], tools: { ...run.tools } });

export function start(seed: number, date = ''): Run {
	const run: Run = { b: Array(CELLS).fill(0), cur: 1, hold: 0, seed: seed >>> 0, score: 0, coins: 0, turn: 0, top: 0, over: false, tools: { undo: 0, crystal: 0, hammer: 0 }, date };
	const first = date ? [ROCK, ROCK, SLIME, 3, 3] : [];
	for (let k = 0; k < (date ? 15 : 11); k++) {
		const piece = first[k] ?? [1, 1, 1, 2, 2, 3][Math.floor(roll(run) * 6)];
		let cell = 0;
		do cell = Math.floor(roll(run) * CELLS);
		while (run.b[cell] || (NEXT[piece] && group(run.b, cell, piece).length >= 3));
		run.b[cell] = piece;
	}
	run.cur = draw(run);
	return run;
}
/** One step: puts down what is in the hand, hits with the hammer, opens a chest. null when it cannot
 * be; `old` stays as it was. */
export function step(old: Run, cell: number): { run: Run; events: Event[] } | null {
	const here = old.b[cell];
	if (old.over || here === undefined) return null;
	const run = copyOf(old);
	const events: Event[] = [];
	if (OPEN[here] && run.cur !== HAMMER) {
		// opening one takes no turn
		run.b[cell] = 0;
		run.coins += OPEN[here];
		return { run, events: [{ type: 'open', to: cell, piece: here, coins: OPEN[here] }] };
	}
	if (run.cur === HAMMER) {
		if (!here) return null;
		run.b[cell] = here === SLIME ? JELLY : 0;
		events.push({ type: 'smash', to: cell, piece: here });
		if (here === SLIME) settle(run, cell, events);
	} else {
		if (here) return null;
		run.b[cell] = run.cur === CRYSTAL ? crystalAs(run.b, cell) : run.cur;
		events.push({ type: 'put', to: cell, piece: run.b[cell] });
		settle(run, cell, events);
	}
	moveSlimes(run, events);
	run.turn++;
	run.cur = draw(run);
	run.over = isOver(run);
	return { run, events };
}
/** What is in the hand and what lies on the saucer change places. */
export function swap(old: Run): Run | null {
	if (old.over) return null;
	const run = { ...copyOf(old), hold: old.cur, cur: old.hold };
	if (!run.cur) run.cur = draw(run);
	run.over = isOver(run);
	return run;
}
export const toolPrice = (run: Run, tool: Tool) => Math.round((TOOL_PRICE[tool] * 1.6 ** run.tools[tool]) / 10) * 10;
/** A crystal or a hammer comes into the hand; what was there goes to the saucer if that is empty. */
export const withTool = (old: Run, tool: 'crystal' | 'hammer'): Run => ({
	...copyOf(old),
	over: false,
	hold: old.hold || old.cur,
	cur: tool === 'crystal' ? CRYSTAL : HAMMER,
	tools: { ...old.tools, [tool]: old.tools[tool] + 1 }
});
export const undone = (now: Run, before: Run): Run => ({ ...copyOf(before), over: false, tools: { ...now.tools, undo: now.tools.undo + 1 } });
/** the finest home that still stands when one stops comes along to the city; 0: none */
export const keepsake = (run: Run) => Math.max(0, ...run.b.filter((p) => p >= FIRST_HOME && p <= LAST_HOME));
/** 今日地图: the same board for every device of the day, with something to build for a prize. */
export function dayGoal(date: string): { piece: number; coins: number; seed: number } {
	const n = Number(date.replace(/-/g, ''));
	const hard = n % 3 === 0;
	return { piece: hard ? 6 : 5, coins: hard ? 400 : 250, seed: Math.imul(n, 0x9e3779b1) >>> 0 };
}

// ---- in the save ----
const ALBUM = Array.from({ length: LAST_HOME - FIRST_HOME + 1 }, (_, i) => FIRST_HOME + i);
export const album = (save: OrbitSave) => ALBUM.map((piece) => ({ piece, made: num(save, madeKey(PIECES[piece])) }));
export const madeKey = (home: string) => `rc.made.${home}`;
const whole = (v: unknown, most = 1e9) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= most;
/** The board that is under way; null when there is none, or it makes no sense. */
export function runOf(save: OrbitSave): Run | null {
	try {
		const run = JSON.parse(docOf(save, 'reclaim') || 'null') as Run | null;
		if (!run || !Array.isArray(run.b) || run.b.length !== CELLS || !run.b.every((p) => whole(p, ROCK))) return null;
		if (![run.cur, run.hold].every((p) => whole(p, ROCK)) || !run.cur || ![run.seed, run.score, run.coins, run.turn, run.top].every((v) => whole(v, 2 ** 32))) return null;
		const tools = { undo: 0, crystal: 0, hammer: 0 };
		for (const tool of Object.keys(tools) as Tool[]) if (whole(run.tools?.[tool], 99)) tools[tool] = run.tools[tool];
		return { ...run, tools, over: !!run.over, date: typeof run.date === 'string' ? run.date : '' };
	} catch {
		return null;
	}
}
// all of these to be used inside `change`
export const keepRun = (s: OrbitSave, run: Run | null) => write(s, 'reclaim', run ? JSON.stringify(run) : '');
/** What a step brought. True when it reached the goal of 今日地图. */
export function countStep(s: OrbitSave, run: Run, events: readonly Event[]): boolean {
	const merges = events.flatMap((e) => (e.type === 'merge' ? [e.made] : []));
	if (merges.length) {
		add(s, 'rc.merges', merges.length);
		addToday(s, 'reclaim', merges.length);
	}
	for (const made of merges) if (made >= FIRST_HOME && made <= LAST_HOME) add(s, madeKey(PIECES[made]));
	keepRun(s, run);
	if (!run.date || today(s, 'reclaim.map') || run.top < dayGoal(run.date).piece) return false;
	earn(s, dayGoal(run.date).coins);
	addToday(s, 'reclaim.map');
	return true;
}
/** Ends the board: its coins, and the finest home for the city. Returns that home, '' for none. */
export function endRun(s: OrbitSave): string {
	const run = runOf(s);
	if (!run) return '';
	const home = PIECES[keepsake(run)] ?? '';
	if (run.coins) earn(s, run.coins);
	if (home) add(s, `deco.${home}`);
	add(s, 'rc.games');
	atLeast(s, 'rc.best', run.score);
	keepRun(s, null);
	return home;
}

export interface ReclaimMilestone {
	id: string;
	need: number;
	title: string;
	coins: number;
	candy: number;
}

export const RECLAIM_MILESTONES: readonly ReclaimMilestone[] = [
	{ id: 'rc.m2', need: 2, title: '初具村落', coins: 80, candy: 1 },
	{ id: 'rc.m4', need: 4, title: '镇上热土', coins: 180, candy: 2 },
	{ id: 'rc.m6', need: 6, title: '天空全图鉴', coins: 400, candy: 4 }
];

export interface ReclaimMilestoneStatus extends ReclaimMilestone {
	reached: boolean;
	claimed: boolean;
	claimable: boolean;
}

export interface ReclaimCodex {
	unlocked: number;
	total: number;
	milestones: ReclaimMilestoneStatus[];
	claimable: ReclaimMilestoneStatus[];
	next: ReclaimMilestoneStatus | null;
}

/** Summarise cumulative home-tier codex progress and claimable rewards from the save. */
export function reclaimCodexOf(s: OrbitSave): ReclaimCodex {
	const entries = album(s);
	const unlocked = entries.filter((e) => e.made > 0).length;
	const milestones: ReclaimMilestoneStatus[] = RECLAIM_MILESTONES.map((m) => {
		const reached = unlocked >= m.need;
		const claimed = s.own.includes(m.id);
		return { ...m, reached, claimed, claimable: reached && !claimed };
	});
	return {
		unlocked,
		total: entries.length,
		milestones,
		claimable: milestones.filter((m) => m.claimable),
		next: milestones.find((m) => !m.claimed) ?? null
	};
}

/** Claim a reached home-tier codex milestone once (call inside `change`). */
export function claimReclaimMilestone(
	s: OrbitSave,
	id: string
): { coins: number; candy: number } | null {
	const m = RECLAIM_MILESTONES.find((item) => item.id === id);
	if (!m || s.own.includes(id)) return null;
	const unlocked = album(s).filter((e) => e.made > 0).length;
	if (unlocked < m.need) return null;
	own(s, id);
	earn(s, m.coins);
	add(s, 'candy.in', m.candy);
	return { coins: m.coins, candy: m.candy };
}

export interface BestMoveHint {
	cell: number;
	made: number;
	chain: number;
	scoreGain: number;
	optionsCount: number;
}

/** Pure lookahead for the strongest immediate merge cell without mutating `run`. */
export function bestMoveOf(run: Run | null): BestMoveHint | null {
	if (!run || run.over || run.cur === HAMMER) return null;
	let best: Omit<BestMoveHint, 'optionsCount'> | null = null;
	let optionsCount = 0;

	for (let c = 0; c < CELLS; c++) {
		if (run.b[c] !== 0) continue;
		const can =
			run.cur === CRYSTAL
				? crystalAs(run.b, c) !== ROCK || canMerge(run.b, c, ROCK)
				: canMerge(run.b, c, run.cur);
		if (!can) continue;
		const res = step(run, c);
		if (!res) continue;
		const merges = res.events.filter(
			(e): e is Extract<Event, { type: 'merge' }> => e.type === 'merge'
		);
		if (!merges.length) continue;
		optionsCount++;
		const chain = Math.max(...merges.map((e) => e.chain));
		const made = Math.max(...merges.map((e) => e.made));
		const scoreGain = res.run.score - run.score;
		if (
			!best ||
			chain > best.chain ||
			(chain === best.chain && made > best.made) ||
			(chain === best.chain && made === best.made && scoreGain > best.scoreGain)
		) {
			best = { cell: c, made, chain, scoreGain };
		}
	}

	return best ? { ...best, optionsCount } : null;
}
