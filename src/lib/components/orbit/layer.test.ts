import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));

import { ideaFor, ideas, PAGE_COINS, pagesWaiting, takePages } from './album-data';
import { CRATES_FROM } from './pilots';
import { bettable, betEnd, pick, pickedStage } from './bet';
import { raidOf, raidPaid, raidPays, spoilsOf, takeSpoils } from './raid';
import { change, coinsOf, emptySave, prefer, save } from './save';
import { giveWear, ownsWear, SOUND_KEY, SPLASH_KEY, splashOf, wearKey, wearOf, wears, wornOf } from './wear';

const kept = new Map<string, string>();
beforeEach(() => {
	kept.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => kept.set(k, v),
		removeItem: (k: string) => kept.delete(k)
	});
	save.set(emptySave());
});

describe('装扮', () => {
	it('starts every pilot in their own ship, and wears only what is owned', () => {
		const s = emptySave();
		expect([0, 1, 2].map((who) => wornOf(s, 'ship', who)?.art)).toEqual(['craft-0', 'craft-1', 'craft-2']);
		prefer(s, wearKey('ship', 1), 'ship-4');
		expect(wornOf(s, 'ship', 1)?.art).toBe('craft-1');
		giveWear(s, wearOf('ship-4')!);
		expect(wornOf(s, 'ship', 1)?.art).toBe('craft-4');
		expect(wornOf(s, 'ship', 0)?.art).toBe('craft-0');
		expect([wornOf(s, 'frame', 0), wornOf(s, 'pet')]).toEqual([undefined, undefined]);
	});
	it('names everything once, and sells no frame an album brings', () => {
		expect(new Set(wears.map((w) => w.id)).size).toBe(wears.length);
		expect(wears.filter((w) => w.album).every((w) => w.price === 0 && !ownsWear(emptySave(), w))).toBe(true);
		expect(new Set(wears.filter((w) => w.album).map((w) => w.album))).toEqual(new Set(Object.keys(ideas)));
	});
	it('leaves the start screen and the sound where the page finds them before the save is read', () => {
		change((s) => {
			for (const id of ['splash-cruise', 'ship-7', 'sound-bell']) giveWear(s, wearOf(id)!);
			prefer(s, 'w.ship0', 'ship-7');
			prefer(s, 'w.splash', 'splash-cruise');
			prefer(s, 'w.sound', 'sound-bell');
		});
		expect(kept.get(SPLASH_KEY)).toBe('cruise:craft-7');
		expect(kept.get(SPLASH_KEY)).toMatch(/^(cruise|nap):((?:craft|pet)-[a-z0-9]{1,12})$/);
		expect(kept.get(SOUND_KEY)).toBe('bell');
		// a save not opened yet says nothing about it
		save.set(emptySave());
		expect(kept.get(SOUND_KEY)).toBe('bell');
		change((s) => prefer(s, 'w.sound', ''));
		expect(kept.has(SOUND_KEY)).toBe(false);
		expect(splashOf(emptySave())).toBe('');
	});
});

describe('画册', () => {
	it('rewards each full page once, and the first with the frame', () => {
		const s = emptySave();
		expect(pagesWaiting(s, 'sword', 8)).toBe(0);
		takePages(s, 'sword', 20);
		expect(coinsOf(s)).toBe(2 * PAGE_COINS);
		expect(ownsWear(s, wearOf('frame-4')!)).toBe(true);
		// pictures deleted and drawn again bring nothing new
		for (const count of [20, 12, 18]) takePages(s, 'sword', count);
		expect(coinsOf(s)).toBe(2 * PAGE_COINS);
		takePages(s, 'sword', 27);
		expect(coinsOf(s)).toBe(3 * PAGE_COINS);
	});
	it('has nine different subjects for a blank page', () => {
		for (const album of Object.keys(ideas) as Array<keyof typeof ideas>) {
			for (const page of [0, 1, 7]) expect(new Set([...Array(9).keys()].map((i) => ideaFor(album, page, i)[0])).size, album).toBe(9);
		}
	});
});

describe('闯关', () => {
	const task = (id: string, more = {}) => ({ id, key: id, title: `任务 ${id}`, executor: 'codex', attempts: 1, ...more }) as never;
	const at = (...subs: string[]) => new Map(subs.map((sub, i) => [`t${i}`, { status: sub === 'done' ? 'done' : 'running', sub_status: sub }]));
	const item = (result: string) => ({ title: 'x', result });

	it('reads the work as stages with the check as the last boss', () => {
		const raid = raidOf('team', [task('t0'), task('t1', { attempts: 3 }), task('t2')], at('done', 'running', 'waiting_deps'));
		expect(raid.stages.map((s) => [s.state, s.guard, s.healed])).toEqual([
			['won', false, 0],
			['fight', false, 2],
			['ahead', false, 0],
			['ahead', true, 0]
		]);
		expect(raid).toMatchObject({ won: 1, healed: 2, stars: 0 });
		expect(raid.now?.name).toBe('任务 t1');
		expect(spoilsOf(raid)).toBe(0);
	});
	it('counts what really failed: not a question answered, nor a wait for quota', () => {
		const met = { status: 'ready', verdict: 'met' } as never;
		const asked = raidOf('team', [task('t0', { attempts: 3, failed_runs: 0 })], at('done'), met);
		expect([asked.healed, asked.stars]).toEqual([0, 3]);
		expect(raidOf('team', [task('t0', { attempts: 3, failed_runs: 1 })], at('done'), met)).toMatchObject({ healed: 1, stars: 2 });
		// an older plugin does not say: as it was
		expect(raidOf('team', [task('t0', { attempts: 3 })], at('done'), met).healed).toBe(2);
	});
	const work = (...steps: [string, object?][]) => steps.map(([step, more], i) => task(`t${i}`, { step, ...more }));
	it('a /work team is sent back as many times as its review had it mended, on the side that was', () => {
		const met = { status: 'ready', verdict: 'met' } as never;
		const healed = (raid: ReturnType<typeof raidOf>) => raid.stages.map((s) => s.healed);
		const skipped = { result: '无需修复：T3 的必修问题里没有前端条目，这一步没有启动执行器，自动跳过。' };
		// attempts say nothing here: a question answered, a pause for quota
		const split = work(['dev', { attempts: 4 }], ['frontend'], ['review'], ['fix'], ['fix_frontend', skipped], ['review']);
		const raid = raidOf('team', split, at('done', 'done', 'done', 'done', 'done', 'done'), met);
		expect(healed(raid)).toEqual([1, 0, 0, 0, 0, 0, 0]);
		expect(raid.stages.map((s) => s.clear)).toEqual([false, true, false, false, false, false, undefined]);
		expect([raid.healed, raid.stars]).toEqual([1, 2]);
		// passed at once
		expect(raidOf('team', work(['dev'], ['review'], ['fix', skipped]), at('done', 'done', 'done'), met)).toMatchObject({ healed: 0, stars: 3 });
		// being mended now: not known yet
		expect(healed(raidOf('team', work(['dev'], ['review'], ['fix']), at('done', 'done', 'running')))).toEqual([0, 0, 0, 0]);
		// no frontend step: its fixes are the developer's
		expect(healed(raidOf('team', work(['dev'], ['review'], ['fix'], ['fix_frontend']), at('done', 'done', 'done', 'done')))).toEqual([2, 0, 0, 0, 0]);
		// the reviewer mends it itself: a second review is a second go, one settled by itself is not
		expect(healed(raidOf('team', work(['dev'], ['review'], ['review']), at('done', 'done', 'done')))).toEqual([1, 0, 0, 0]);
		expect(healed(raidOf('team', work(['dev'], ['review'], ['review', { result: '结论：通过\n沿用该结论自动跳过。' }]), at('done', 'done', 'done')))).toEqual([0, 0, 0, 0]);
	});
	it('hurts the last boss by what passed, and heals it when work is sent back', () => {
		const raid = raidOf('team', [task('t0')], at('done'), { status: 'ready', verdict: 'partial', items: [item('pass'), item('fail')], refills: [{ at: 1 }] } as never);
		const boss = raid.stages.at(-1)!;
		expect(boss.hp).toBeCloseTo(0.55);
		expect(boss).toMatchObject({ state: 'stuck', healed: 1 });
		expect(raid.stars).toBe(0);
	});
	it('settles once, only when the check passed, and only teams from now on', () => {
		const met = { status: 'ready', verdict: 'met' } as never;
		const clean = raidOf('team', [task('t0')], at('done'), met);
		expect(clean.stars).toBe(3);
		expect(raidOf('team', [task('t0', { attempts: 2 })], at('done'), met).stars).toBe(2);
		const s = emptySave();
		takeSpoils(s, 'team', clean);
		takeSpoils(s, 'team', clean);
		expect(coinsOf(s)).toBe(spoilsOf(clean));
		expect(raidPaid(s, 'team')).toBe(true);
		expect([raidPays(CRATES_FROM + 1), raidPays(CRATES_FROM - 1), raidPays(null)]).toEqual([true, false, false]);
		expect(raidOf('none', [], new Map(), met)).toMatchObject({ stages: [], stars: 0 });
	});

	describe('押一关', () => {
		const open = (raid: ReturnType<typeof raidOf>, phase = 'running') => bettable(raid, phase).map((s) => s.task);
		it('is open while two stages are left and no review has spoken', () => {
			const loop = work(['plan'], ['dev'], ['frontend'], ['review'], ['fix'], ['fix_frontend']);
			expect(open(raidOf('t', loop, at('done', 'running', 'queued')))).toEqual(['t1', 't2']);
			expect(open(raidOf('t', loop, at('done', 'done', 'running')))).toEqual(['t2']);
			expect(open(raidOf('t', loop, at('done', 'done', 'running', 'done')))).toEqual([]);
			expect(open(raidOf('t', loop, at('done', 'running')), 'stopped')).toEqual([]);
			const free = [task('t0'), task('t1'), task('t2')];
			expect(open(raidOf('t', free, at('done', 'running')))).toEqual(['t1', 't2']);
			expect(open(raidOf('t', free, at('done', 'done', 'running')))).toEqual([]);
		});
		it('keeps the last pick, on any device, and lets go of a stage that was taken out', () => {
			const s = emptySave();
			const raid = raidOf('t', [task('t0'), task('t1')], at('running'));
			expect(pickedStage(s, 't', raid)).toBe(null);
			for (const id of ['t0', 't1', 't0']) pick(s, 't', id);
			expect(pickedStage(s, 't', raid)?.task).toBe('t0');
			expect(pickedStage(s, 'other', raid)).toBe(null);
			expect(pickedStage(s, 't', raidOf('t', [task('t0', { terminated: { by: 'u' } }), task('t1')], at('running')))).toBe(null);
			expect(Object.values(s.day).flatMap(Object.keys).every((key) => /^[a-z0-9][a-z0-9._-]{0,47}$/.test(key))).toBe(true);
		});
		it('says how it ended only when that is sure', () => {
			const skipped = { result: '无需修复：T2 审阅结论为通过，自动跳过。' };
			const end = (tasks: never[], states: ReturnType<typeof at>, phase = 'running', acceptance?: unknown, finished?: number) => {
				const raid = raidOf('t', tasks, states, acceptance as never);
				return betEnd(raid, raid.stages[0], phase, acceptance as never, finished, 10_000);
			};
			expect(end(work(['dev'], ['review'], ['fix']), at('done', 'running'))).toBe(null);
			expect(end(work(['dev'], ['review'], ['fix']), at('done', 'done', 'running'))).toBe(null);
			expect(end(work(['dev'], ['review'], ['fix']), at('done', 'done', 'done'))).toEqual({ kind: 'hit', times: 1 });
			expect(end(work(['dev'], ['review'], ['fix', skipped]), at('done', 'done', 'done'))).toEqual({ kind: 'miss', times: 0 });
			expect(end(work(['dev'], ['review']), at('done', 'done'), 'completed')).toEqual({ kind: 'miss', times: 0 });
			expect(end([task('t0', { failed_runs: 2 })], at('running'))).toEqual({ kind: 'hit', times: 2 });
			const free = [task('t0', { failed_runs: 0 })];
			expect(end(free, at('done'), 'completed', { status: 'ready', verdict: 'partial' }, 9_900)).toBe(null);
			expect(end(free, at('done'), 'running', { status: 'ready', verdict: 'partial', refills: [{ at: 1 }] })).toEqual({ kind: 'hit', times: 1 });
			expect(end(free, at('done'), 'completed', { status: 'ready', verdict: 'met' }, 9_900)).toEqual({ kind: 'miss', times: 0 });
			expect(end(free, at('done'), 'completed', undefined, 9_000)).toEqual({ kind: 'miss', times: 0 });
			expect(end(free, at('stopped'), 'stopped')).toEqual({ kind: 'void', times: 0 });
		});
	});
});
