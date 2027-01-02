import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { bosses, chapters, chips, foeKinds, modules, pilots, weapons } from './voyage-data';
import { choose, closeChest, MAGNET_CD, pulseMagnet, settle, start, step, ult, type Run, type Setup } from './voyage-engine';

const setup = (more: Partial<Setup> = {}): Setup => ({
	mode: 'chapter',
	chapter: 0,
	seed: 77,
	pilot: 1,
	pilotLevel: 5,
	modules: {},
	training: {},
	arsenal: weapons.map((w) => w.id),
	mutators: [],
	...more
});

/** Flees the crowd, picks up what is near, takes a weapon when offered one. */
function fly(run: Run, limit = 420) {
	for (let guard = 0; guard < limit * 90 && run.t < limit; guard++) {
		if (run.state === 'pick') choose(run, Math.max(0, run.choices.findIndex((c) => c.kind === 'evolve' || c.kind === 'weapon')));
		else if (run.state === 'chest') closeChest(run);
		else if (run.state !== 'play') break;
		else {
			let x = Math.cos(run.t * 0.5) * 0.5;
			let y = Math.sin(run.t * 0.5) * 0.5;
			const push = (from: { x: number; y: number }, reach: number, force: number) => {
				const dx = run.x - from.x;
				const dy = run.y - from.y;
				const d = Math.hypot(dx, dy) || 1;
				if (d > reach) return;
				const k = force > 0 ? force * (reach / d) ** 2 : force;
				x += (dx / d) * k;
				y += (dy / d) * k;
			};
			for (const f of run.foes) push(f, 170 + f.r, 0.5);
			for (const b of run.bullets) push(b, 90, 1.5);
			for (const g of run.gems) push(g, 260, -0.25);
			const l = Math.max(1, Math.hypot(x, y));
			if (run.charge >= 1 && (run.boss || run.hp < run.maxHp * 0.5)) ult(run);
			step(run, 1 / 60, { x: x / l, y: y / l });
			run.sounds.length = 0;
		}
	}
	return run;
}

describe('星际远征', () => {
	it('has a picture for everything it names', () => {
		const names = [
			...weapons.map((w) => `icon-${w.id}`),
			...chips.map((c) => `icon-${c.id}`),
			...modules.map((m) => `icon-${m.icon}`),
			...foeKinds.map((_, i) => `foe-${i}`),
			...bosses.map((_, i) => `boss-${i}`),
			...pilots.flatMap((_, i) => [`pilot-${i}`, `ship-${i}`, `face-${i}`]),
			...[0, 1, 2, 3].map((i) => `space-${i}`)
		];
		expect(names.filter((n) => !existsSync(`static/static/port/${n}.webp`))).toEqual([]);
	});

	it('lets a beginner clear the first chapter in about four minutes', () => {
		const run = fly(start(setup()));
		expect(run.state).toBe('won');
		expect(run.t).toBeGreaterThan(200);
		expect(run.t).toBeLessThan(330);
		const got = settle(run);
		expect(got.stars).toBeGreaterThanOrEqual(1);
		expect(got.coins).toBeGreaterThan(200);
	}, 30_000);

	it('is out of reach for a beginner at the end, so that upgrades matter', () => {
		const run = fly(start(setup({ chapter: chapters.length - 1 })));
		expect(run.state).toBe('dead');
		expect(settle(run).stars).toBe(0);
	}, 30_000);

	it('deals the same flight for the same seed: everybody meets the same daily', () => {
		const go = () => {
			const run = start(setup({ mode: 'daily', mutators: ['swarm', 'glass'], seed: 20261231 }));
			for (let i = 0; i < 1200 && run.state === 'play'; i++) step(run, 1 / 60, { x: 0, y: 0 });
			return [run.t, run.kills, run.hp, run.foes.length];
		};
		expect(go()).toEqual(go());
	});

	it('pulseMagnet pulls all non-chest gems on the map, respects cooldown, and skips when empty', () => {
		const run = start(setup());
		// No gems -> no-op without burning cooldown
		expect(pulseMagnet(run)).toBe(0);
		expect(run.magnetCd).toBe(0);

		run.gems.push(
			{ x: 300, y: 0, kind: 'xp', val: 5, pull: 0 },
			{ x: -250, y: 120, kind: 'coin', val: 3, pull: 0 },
			{ x: 100, y: -80, kind: 'chest', val: 1, pull: 0 }
		);
		expect(pulseMagnet(run)).toBe(2);
		expect(run.gems[0].pull).toBeGreaterThan(0);
		expect(run.gems[1].pull).toBeGreaterThan(0);
		expect(run.gems[2].pull).toBe(0);
		expect(run.magnetCd).toBe(MAGNET_CD);

		// Cannot trigger again while cooling
		expect(pulseMagnet(run)).toBe(0);

		// Cooldown ticks down during step
		step(run, 1, { x: 0, y: 0 });
		expect(run.magnetCd).toBeCloseTo(MAGNET_CD - 1, 5);
	});
});
