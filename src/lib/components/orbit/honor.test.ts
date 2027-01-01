import { beforeEach, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => vi.fn());
vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn(), getOrbitTotals: vi.fn(), getOfficialQuotas: asked, getRunnerVoyages: vi.fn() }));

import { existsSync } from 'node:fs';
import { get } from 'svelte/store';
import type { RunnerQuota, RunnerVoyage } from '$lib/apis/hermes';
import { dayAfter, deedsOf, longestRow, mondayOf, startOf, tripsOf } from './deeds';
import { artOf, featRows, feats, freshFeats, noteFeats, takeFeats, TIERS, waitingCoins } from './feats';
import { fuel, fuelLine, fuelOf, loadFuel, rememberFuel } from './fuel';
import { coinsOf, emptySave, num } from './save';
import { bookOf, edgeOf, feastOf, pageOf, special, specials, STAMP_KINDS, stampsOf, stampsWaiting, takeStamps } from './stamps';
import { stampOfRun, stampOfTask } from './records';
import { flowerOf, giveFlower, takeWeek, weekCoins, weeksOf, weeksWaiting } from './weeks';

const agents = ['officlaude', 'codex', 'agy'];
let n = 0;
/** A task whose report came at that local time. */
const task = (day: string, time: string, who: number, minutes = 5, work = 10): RunnerVoyage => {
	const [h, m] = time.split(':').map(Number);
	const at = startOf(day) + h * 3600 + m * 60 - minutes * 60;
	return { id: `v${++n}`, at, agent: agents[who], duration_s: minutes * 60, tool_calls: work } as RunnerVoyage;
};
const picture = (name: string) => existsSync(`static/static/port/${name}.webp`);

describe('deeds', () => {
	it('counts by the day and the week the report came', () => {
		const trips = tripsOf([task('2027-01-04', '00:20', 0, 60), task('2027-01-03', '23:00', 1), { id: 'x', at: 1, agent: 'somebody' } as RunnerVoyage]);
		expect(trips.map((t) => [t.who, t.day, t.week])).toEqual([
			[1, '2027-01-03', '2026-12-28'],
			[0, '2027-01-04', '2027-01-04']
		]);
		expect(mondayOf(startOf('2027-01-10') + 5)).toBe('2027-01-04');
		expect(dayAfter('2026-12-31')).toBe('2027-01-01');
	});
	it('finds rows, records and the hidden ones', () => {
		expect(longestRow(['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-05'])).toBe(3);
		expect(longestRow([])).toBe(0);
		const d = deedsOf(tripsOf([task('2027-01-01', '09:00', 0, 90, 300), task('2027-01-01', '09:30', 1), task('2027-01-01', '09:50', 2), task('2027-01-02', '03:10', 0, 6)]));
		expect(d).toMatchObject({ tasks: [2, 1, 1], total: 4, trio: 1, row: 2, day: 3, week: 4, longest: 90, work: 300, owl: true, dawn: true, triple: true, newyear: true, midnight: false, weekend: 1 });
	});
});

describe('集邮册', () => {
	it('gives one stamp a task, by pilot, hour and length, from the day the book was opened', () => {
		const trips = tripsOf([task('2026-12-31', '12:00', 0), task('2027-01-05', '08:00', 0, 1), task('2027-01-05', '23:00', 2, 20)]);
		expect([...stampsOf(trips).values()].map((s) => [s.id, s.art, s.name])).toEqual([
			['000', 'stamp-0-0', '晨读 · 近海'],
			['232', 'stamp-2-3', '追彗星 · 远洋']
		]);
	});
	it('keeps rare ones for the whole crew, the tenth of a day and the feasts, and a later task changes none', () => {
		const day = [0, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0].map((who, i) => task('2027-01-05', `10:${10 + i}`, who));
		const all = [...stampsOf(tripsOf(day)).values()].map((s) => s.id);
		expect([all[2], all[9]]).toEqual(['crew', 'ten']);
		expect([...stampsOf(tripsOf(day.slice(0, 7))).values()].map((s) => s.id)).toEqual(all.slice(0, 7));
		expect(['2027-01-01', '2027-02-06', '2027-02-12', '2027-02-13', '2027-02-20', '2027-06-09', '2027-09-15', '2027-10-07', '2027-12-24', '2031-02-01'].map(feastOf)).toEqual([
			'newyear', 'spring', 'spring', null, 'yuanxiao', 'dragon', 'moon', 'nation', 'xmas', null
		]);
	});
	it('pays for a new one once and for a full page with sweets', () => {
		const s = emptySave();
		const book = new Map(pageOf(1).map((one) => [one.id, 1]));
		book.set('crew', 12);
		expect(takeStamps(s, book)).toMatchObject({ pages: [1], coins: 12 * 30 + 120 + 500, candy: 2 });
		expect([coinsOf(s), num(s, 'candy.in')]).toEqual([980, 2]);
		expect(stampsWaiting(s, book).coins).toBe(0);
		expect([1, 9, 10, 30].map(edgeOf)).toEqual([0, 0, 1, 2]);
	});
	it('has a picture for every stamp, and knows the one of a run', () => {
		const all = [...[0, 1, 2].flatMap(pageOf), ...specials.map((one) => special(one.id))];
		expect(all).toHaveLength(STAMP_KINDS);
		expect(all.filter((one) => !picture(one.art))).toEqual([]);
		const list = [{ ...task('2027-01-05', '08:00', 0), run: 'later', later: ['later', 'last'] }, task('2027-01-05', '09:00', 1)];
		const stamps = stampsOf(tripsOf(list));
		expect([stampOfRun(list, stamps, 'later')?.who, stampOfRun(list, stamps, list[1].id)?.who, stampOfRun(list, stamps, 'none')]).toEqual([0, 1, undefined]);
		// a further round has none under its report, and the task's own in a list of tasks
		expect([stampOfRun(list, stamps, 'last'), stampOfTask(list, stamps, 'last')?.who, stampOfTask(list, stamps, list[1].id)?.who]).toEqual([undefined, 0, 1]);
		expect(bookOf(stamps).size).toBe(2);
	});
});

describe('每周颁奖', () => {
	const list = [
		...[0, 0, 0, 1].map((who, i) => task('2026-12-22', `1${i}:00`, who, 10)),
		...[0, 0, 0, 0, 1, 1].map((who, i) => task('2026-12-30', `1${i}:00`, who, who ? 40 : 10, 20)),
		task('2027-01-05', '10:00', 2)
	];
	const now = startOf('2027-01-06');
	it('settles the weeks that are over', () => {
		const weeks = weeksOf(tripsOf(list), now);
		expect(weeks.map((w) => [w.key, w.dates, w.total, w.by, w.order[0], w.change])).toEqual([
			['2026-12-21', '12.21 – 12.27', 4, [3, 1, 0], 0, null],
			['2026-12-28', '12.28 – 1.3', 6, [4, 2, 0], 0, 2]
		]);
		expect(weeks[1].awards.map((a) => a.id)).toEqual(['deep', 'far', 'rest']);
		expect(weeks[1].records).toEqual(['一周 6 件，历来最多', '一天 6 件，历来最多', '一趟 40 分钟，历来最久', '一趟 20 个动作，历来最多']);
		expect(weeks[0].records).toEqual([]);
		expect(weeksOf([], now)).toEqual([]);
	});
	it('keeps a week without a task, and has no prize for it', () => {
		const weeks = weeksOf(tripsOf([list[0], list[10]]), startOf('2027-01-12'));
		expect(weeks.map((w) => w.total)).toEqual([1, 0, 1]);
		expect(weeksWaiting(emptySave(), weeks).map((w) => w.key)).toEqual(['2026-12-21', '2027-01-04']);
	});
	it('pays each once, and takes one flower', () => {
		const s = emptySave();
		const week = weeksOf(tripsOf(list), now)[1];
		takeWeek(s, week);
		takeWeek(s, week);
		expect([coinsOf(s), num(s, 'candy.in')]).toEqual([weekCoins(week), 1]);
		giveFlower(s, week.key, 2);
		giveFlower(s, week.key, 1);
		expect([flowerOf(s, week.key), num(s, 'heart.2'), num(s, 'heart.1'), flowerOf(s, '2026-12-21')]).toEqual([2, 2, 0, -1]);
	});
});

describe('成就墙', () => {
	const facts = (tasks: number) => ({ deeds: { ...deedsOf([]), total: tasks }, totals: { chats: 1200, age: 200 }, save: emptySave(), stamps: 0, portLevel: 0 });
	it('gives what was earned before at once, tells it once and pays it once', () => {
		const f = facts(600);
		const rows = featRows(f, true);
		const news = freshFeats(f.save, rows);
		expect(news.map(({ feat, step }) => `${feat.id}${step}`)).toEqual(['voyage0', 'voyage1', 'chat0', 'chat1', 'cake0']);
		noteFeats(f.save, news, 1000);
		expect(freshFeats(f.save, featRows(f, true))).toEqual([]);
		expect(featRows(f, true).find((r) => r.feat.id === 'voyage')).toMatchObject({ won: 2, at: 1000, waiting: [0, 1] });
		expect(waitingCoins(rows)).toBe(110 + 110 + 150);
		expect(takeFeats(f.save, rows)).toBe(370);
		expect(takeFeats(f.save, rows)).toBe(0);
		expect(coinsOf(f.save)).toBe(370);
	});
	it('keeps a medal whose number went down, and leaves out the crew for who has none', () => {
		const f = facts(600);
		noteFeats(f.save, freshFeats(f.save, featRows(f, true)), 1000);
		f.totals.chats = 10;
		expect(featRows(f, true).find((r) => r.feat.id === 'chat')?.won).toBe(2);
		expect(featRows(f, false).some((r) => r.feat.crew)).toBe(false);
	});
	it('names each once, in steps that rise, with a picture', () => {
		expect(new Set(feats.map((f) => f.id)).size).toBe(feats.length);
		expect(feats.filter((f) => f.steps.some((step, i) => i && step <= f.steps[i - 1]) || (f.secret ? f.steps.length !== 1 : f.steps.length < 4 || f.steps.length > TIERS.length))).toEqual([]);
		expect(feats.filter((f) => !picture(artOf(f)))).toEqual([]);
	});
});

describe('燃料', () => {
	const quota = (runner: string, used: number[], resets = '2999-01-01T00:00:00Z') =>
		({ runner, label: runner, available: true, windows: used.map((utilization, i) => ({ key: `${runner === 'offiagy' ? 'gemini_' : ''}${i ? 'seven_day' : 'five_hour'}`, label: '', utilization, resets_at: resets })) }) as unknown as RunnerQuota;
	const kept = new Map<string, string>();
	beforeEach(() => {
		kept.clear();
		asked.mockReset();
		vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
	});
	it('is what the emptiest tank holds, and a passed reset fills it', () => {
		const all = [quota('offiagy', [10]), quota('officlaude', [20, 70]), { ...quota('openai-codex', [1]), available: false }];
		expect(fuelOf(all)).toEqual([
			{ who: 0, left: 30, level: expect.any(String) },
			{ who: 2, left: 90, level: 'healthy' }
		]);
		expect(fuelOf([quota('officlaude', [100], '2020-01-01T00:00:00Z')])[0].left).toBe(100);
		expect(fuelLine(2, 'empty')).toContain('补给船');
	});
	it('asks only when what it knows is old or of somebody else', async () => {
		asked.mockResolvedValue({ quotas: [quota('officlaude', [40])] });
		rememberFuel('me', [quota('officlaude', [50])]);
		await loadFuel('me');
		expect([asked.mock.calls.length, get(fuel)?.[0].left]).toEqual([0, 50]);
		await loadFuel('you');
		expect([asked.mock.calls.length, get(fuel)?.[0].left]).toEqual([1, 60]);
		asked.mockRejectedValue(new Error('down'));
		await loadFuel('you', 0);
		expect(get(fuel)?.[0].left).toBe(60);
	});
});
