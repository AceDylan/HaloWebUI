import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/apis/hermes', () => ({ getOrbitState: vi.fn(), saveOrbitState: vi.fn() }));

import { ideaFor, ideas, PAGE_COINS, pagesWaiting, takePages } from './album-data';
import { CRATES_FROM } from './pilots';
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
		const raid = raidOf('team', [task('t0'), task('t1', { step: 'review', step_label: '审阅修复', attempts: 3 }), task('t2', { step: 'audit_fix' })], at('done', 'running', 'waiting_deps'));
		expect(raid.stages.map((s) => [s.state, s.guard, s.healed])).toEqual([
			['won', false, 0],
			['fight', true, 2],
			['ahead', false, 0],
			['ahead', true, 0]
		]);
		expect(raid).toMatchObject({ won: 1, healed: 2, stars: 0 });
		expect(raid.now?.name).toBe('审阅修复');
		expect(spoilsOf(raid)).toBe(0);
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
});
