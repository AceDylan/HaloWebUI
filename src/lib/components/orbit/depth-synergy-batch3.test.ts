import { existsSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({}));

import type { OrbitSave } from '$lib/apis/hermes';
import { furniture, incomeOf, START } from './base-data';
import type { CrewNow } from './crew-live';
import { dailyDexQuiz, DEX_QUIZ_COINS, DEX_QUIZ_KEY, dexQuizDone, submitDexQuiz } from './dex-quiz';
import {
	claimDormTea,
	DORM_TEAS,
	DORM_THEMES,
	dormThemeBonusOf,
	dormTeasWaiting,
	isWorkingPilot
} from './dorm-synergy';
import { deedsOf } from './deeds';
import { almostFeatsOf, artOf, featRows, feats } from './feats';
import { species, tankRate } from './fishing-data';
import { cutPieces } from './jigsaw';
import { isEdgePiece, pickHintPiece, sortLoosePieces } from './jigsaw-assist';
import { recommendedTracksOf } from './mastery-guide';
import { fleetOf } from './orbit';
import { DAILY_PIPE_KEY, dailyBoardOf, litOf, solved } from './pipes';
import { coinsOf, emptySave, num, own, stockOf, today } from './save';
import {
	claimTankStar,
	featuredFishIdOf,
	TANK_EXHIBITS,
	TANK_STAR_COINS,
	TANK_STAR_KEY,
	tankExhibitsOf
} from './tank-exhibits';
import {
	applyWardrobeSet,
	claimWardrobeSet,
	randomOutfitFor,
	WARDROBE_SETS,
	wardrobeSetProgress
} from './wardrobe-sets';
import { wearOf, wornOf } from './wear';
import { workPulsesOf } from './work-pulse';

const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/;

describe('星港第三批深化：资源、存档键与基础引用核验', () => {
	it('uses only valid save keys, existing furniture/species/wear IDs, and existing webp assets', () => {
		const keys = [
			...DORM_TEAS.map((t) => t.key),
			...WARDROBE_SETS.map((w) => w.key),
			DEX_QUIZ_KEY,
			TANK_STAR_KEY,
			DAILY_PIPE_KEY
		];
		for (const k of keys) expect(KEY_RE.test(k), k).toBe(true);

		const furnIds = new Set(furniture.map((f) => f.id));
		for (const theme of DORM_THEMES) {
			for (const id of theme.need) expect(furnIds.has(id), id).toBe(true);
		}
		for (const set of WARDROBE_SETS) {
			for (const id of set.items) expect(wearOf(id), id).toBeTruthy();
		}
		const fishIds = new Set(species.map((s) => s.id));
		for (const ex of TANK_EXHIBITS) {
			for (const id of ex.fish) expect(fishIds.has(id), id).toBe(true);
		}
		for (const id of ['combo_yard', 'secret_brew', 'work_plays', 'wardrobe_col']) {
			const f = feats.find((one) => one.id === id);
			expect(f, id).toBeTruthy();
			expect(existsSync(`static/static/port/${artOf(f!)}.webp`), artOf(f!)).toBe(true);
		}
	});
});

describe('驾驶员宿舍：温馨主题、劳模判定与茶话会', () => {
	it('unlocks dorm themes that boost port income and pays tea milestones once', () => {
		const s = emptySave();
		const baseIncome = incomeOf(s, START, fleetOf([])).rate;
		expect(dormThemeBonusOf(s).pct).toBe(0);

		own(s, 'room.bed');
		own(s, 'room.moon');
		own(s, 'room.rug');
		const status = dormThemeBonusOf(s);
		expect(status.active.map((t) => t.id)).toEqual(['cozy_sleep']);
		expect(status.pct).toBe(3);
		expect(incomeOf(s, START, fleetOf([])).rate).toBeGreaterThan(baseIncome);

		const tea = DORM_TEAS[0];
		expect(dormTeasWaiting(s, 2)).toEqual([]);
		expect(dormTeasWaiting(s, 3).map((t) => t.key)).toEqual([tea.key]);
		expect(claimDormTea(s, tea, 3)).toBe(true);
		expect(claimDormTea(s, tea, 3)).toBe(false);
		expect(coinsOf(s)).toBe(tea.coins);
		expect(stockOf(s, 'candy')).toBe(tea.candy);

		const mockRoster = [
			{
				hero: { id: 'claude' },
				out: 1,
				tasks: { today: 0 },
				calls: { today: { n: 0 } }
			},
			{
				hero: { id: 'codex' },
				out: 0,
				tasks: { today: 0 },
				calls: { today: { n: 0 } }
			}
		] as unknown as CrewNow[];
		expect(isWorkingPilot(mockRoster, 0)).toBe(true);
		expect(isWorkingPilot(mockRoster, 1)).toBe(false);
	});
});

describe('装扮主题套装与战斗图鉴每日认怪', () => {
	it('tracks theme set completion, applies owned items, claims reward once, and randomizes outfits', () => {
		const s = emptySave();
		const catSet = WARDROBE_SETS[0];
		// ship-2 is free starter; others are not owned initially
		expect(wardrobeSetProgress(s, catSet).owned.map((w) => w.id)).toEqual(['ship-2']);
		expect(claimWardrobeSet(s, catSet)).toBe(false);

		own(s, 'w.frame-1');
		own(s, 'w.pet-cat');
		own(s, 'w.sound-meow');
		expect(wardrobeSetProgress(s, catSet).complete).toBe(true);
		expect(applyWardrobeSet(s, catSet, 0)).toBe(4);
		expect(wornOf(s, 'ship', 0)?.id).toBe('ship-2');
		expect(wornOf(s, 'frame', 0)?.id).toBe('frame-1');
		expect(wornOf(s, 'pet')?.id).toBe('pet-cat');

		expect(claimWardrobeSet(s, catSet)).toBe(true);
		expect(claimWardrobeSet(s, catSet)).toBe(false);
		expect(coinsOf(s)).toBe(catSet.coins);
		expect(randomOutfitFor(s, 0, () => 0)).toBeGreaterThanOrEqual(3);
	});

	it('generates deterministic daily dex quiz, rewards once on correct guess, and unlocks dex entry', () => {
		const q1 = dailyDexQuiz('2027-01-02');
		const q2 = dailyDexQuiz('2027-01-02');
		expect(q1).toEqual(q2);
		expect(q1.options).toHaveLength(4);
		expect(q1.options).toContain(q1.target.name);

		const s = emptySave();
		const wrong = q1.options.find((o) => o !== q1.target.name)!;
		expect(submitDexQuiz(s, q1, wrong)).toEqual({ correct: false, coins: 0 });
		expect(dexQuizDone(s)).toBe(false);

		expect(submitDexQuiz(s, q1, q1.target.name)).toEqual({ correct: true, coins: DEX_QUIZ_COINS });
		expect(dexQuizDone(s)).toBe(true);
		expect(num(s, q1.target.key)).toBe(1);
		expect(submitDexQuiz(s, q1, q1.target.name)).toEqual({ correct: true, coins: 0 });
	});
});

describe('水族馆生态展缸加成与今日招牌鱼打卡', () => {
	it('boosts tankRate on open/gold exhibits and pays featured star check-in once per day', () => {
		const s: OrbitSave = { ...emptySave(), n: { 'fish.bluefin': 1, 'fish.cometshrimp': 1 } };
		const before = tankRate(s);
		expect(tankExhibitsOf(s).totalPct).toBe(0);

		s.n['fish.miniufo'] = 1; // 3/6 in cosmos exhibit -> open (+8%)
		expect(tankExhibitsOf(s).totalPct).toBe(8);
		expect(tankRate(s)).toBeGreaterThan(before);

		const star = featuredFishIdOf(['bluefin', 'cometshrimp', 'miniufo'], '2027-01-02');
		expect(star).toBeTruthy();
		expect(featuredFishIdOf(['miniufo', 'bluefin', 'cometshrimp'], '2027-01-02')).toBe(star);

		expect(claimTankStar(s)).toBe(TANK_STAR_COINS);
		expect(claimTankStar(s)).toBe(0);
		expect(today(s, TANK_STAR_KEY)).toBe(1);
	});
});

describe('拼图辅助与接通航线每日星图挑战', () => {
	it('sorts edge pieces first, picks helpful hint piece, and builds solvable daily pipe board', () => {
		const pieces = cutPieces(4, 3, 7);
		expect(pieces.filter(isEdgePiece).length).toBe(10);
		expect(sortLoosePieces(pieces, { x: 20, y: 200, w: 300, h: 120 }, 40, 40)).toBe(12);
		const hint = pickHintPiece(pieces);
		expect(hint && isEdgePiece(hint)).toBe(true);

		const b1 = dailyBoardOf('2027-01-02');
		const b2 = dailyBoardOf('2027-01-02');
		expect(b1).toEqual(b2);
		expect(solved(b1)).toBe(false);
		const done = { ...b1, turns: b1.base.map(() => 4) };
		expect(solved(done, litOf(done))).toBe(true);
	});
});

describe('成就墙快达成追踪与舰长手册冲级推荐', () => {
	it('surfaces near-complete medals and recommends rooms energized by today real work', () => {
		const s = { ...emptySave(), n: { 'perk.drill': 4, brew: 3 } };
		const rows = featRows({ deeds: deedsOf([]), totals: {}, save: s, stamps: 0, portLevel: 2 }, false);
		const almost = almostFeatsOf(rows, 3);
		expect(almost.map((a) => a.row.feat.id)).toContain('work_plays'); // 4/5 = 80%
		expect(almost.map((a) => a.row.feat.id)).toContain('port'); // 2/3 = 67%

		const pulses = workPulsesOf({
			save: s,
			todayCounts: { ask: 1, draw: 1 },
			runningTasks: 0,
			runningWork: 0,
			crewBook: null,
			onDutyCount: 0
		});
		const picks = recommendedTracksOf(s, pulses, 2);
		expect(picks).toHaveLength(2);
		expect(picks.every((p) => p.pulse !== null)).toBe(true);
	});
});
