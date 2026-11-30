import { describe, expect, it } from 'vitest';

import {
	allThrough,
	currentStep,
	reportStep,
	settleSteps,
	shortId,
	stepPosition,
	workedSeconds,
	type RunStep
} from './run-model';

const steps = (...states: RunStep['state'][]): RunStep[] =>
	states.map((state, i) => ({ key: `s${i}`, label: `步骤${i}`, state }));

describe('settleSteps', () => {
	it('marks the first unfinished step with how the run ended, and nothing after it ran', () => {
		const out = settleSteps(steps('done', 'skipped', 'active', 'pending'), 'failed');
		expect(out.map((s) => s.state)).toEqual(['done', 'skipped', 'failed', 'pending']);
		expect(settleSteps(steps('done', 'pending', 'pending'), 'stopped').map((s) => s.state)).toEqual([
			'done',
			'stopped',
			'pending'
		]);
	});

	it('keeps a step that already says where it ended, and leaves finished runs alone', () => {
		const out = settleSteps(steps('done', 'stopped', 'skipped'), 'failed');
		expect(out.map((s) => s.state)).toEqual(['done', 'stopped', 'pending']);
		const through = steps('done', 'done');
		expect(settleSteps(through, 'failed')).toEqual(through);
		expect(settleSteps(steps('active'), null).map((s) => s.state)).toEqual(['active']);
	});
});

describe('currentStep / stepPosition', () => {
	it('is the step at work, else where it ended, else the last one done', () => {
		expect(currentStep(steps('done', 'active', 'pending'))?.key).toBe('s1');
		expect(stepPosition(steps('done', 'active', 'pending'))).toEqual({ index: 2, total: 3 });
		expect(currentStep(steps('done', 'failed', 'pending'))?.key).toBe('s1');
		expect(currentStep(steps('done', 'done', 'skipped'))?.key).toBe('s1');
		expect(stepPosition(steps('done', 'done', 'done'))).toEqual({ index: 3, total: 3 });
		expect(allThrough(steps('done', 'skipped'))).toBe(true);
		expect(allThrough(steps('done', 'pending'))).toBe(false);
	});

	it('says none has started rather than pretending the first one did', () => {
		expect(stepPosition(steps('pending', 'pending'))).toEqual({ index: 0, total: 2 });
		expect(stepPosition([])).toEqual({ index: 0, total: 0 });
		expect(currentStep([])).toBeNull();
	});
});

describe('reportStep / shortId', () => {
	it('is done once the result is in the chat, at work once it is written', () => {
		expect(reportStep({ delivered: true, ready: true }).state).toBe('done');
		expect(reportStep({ delivered: false, ready: true }).state).toBe('active');
		expect(reportStep({ delivered: false, ready: false }).state).toBe('pending');
		expect(shortId('f515e9cb-404a-42c3-8d73-31474940e8aa')).toBe('#f515e9');
		expect(shortId('')).toBe('');
	});
});

describe('workedSeconds', () => {
	const h = 3600_000;
	it('counts the parts that ran, not the hours a run sat stopped before it was picked up again', () => {
		// 理解问题 11s on day one; retried two days later, 作答 27s
		const spans = [
			{ from: 1_000, to: 12_000 },
			{ from: 44 * h, to: 44 * h + 27_000 }
		];
		expect(workedSeconds(spans, { live: false, nowMs: 50 * h, fallback: { from: 1_000, to: 44 * h + 27_000 } })).toBe(38);
	});

	it('merges parts that ran side by side (本机取证 with 联网查资料)', () => {
		const spans = [
			{ from: 0, to: 0 },
			{ from: 1_000, to: 5_000 },
			{ from: 2_000, to: 9_000 },
			{ from: 9_000, to: 10_000 }
		];
		expect(workedSeconds(spans, { live: false, nowMs: 0 })).toBe(9);
	});

	it('runs an open part to now while live, and skips one cut off without an end', () => {
		expect(workedSeconds([{ from: 1_000 }], { live: true, nowMs: 31_000 })).toBe(30);
		expect(workedSeconds([{ from: 1_000, to: 2_000 }, { from: 3_000 }], { live: false, nowMs: 99_000 })).toBe(1);
	});

	it('keeps the clock going between two parts, but not across a long pause', () => {
		expect(workedSeconds([{ from: 0 + 1, to: 10_001 }], { live: true, nowMs: 15_001 })).toBe(15);
		expect(workedSeconds([{ from: 1, to: 10_001 }], { live: true, nowMs: 10 * h })).toBe(10);
	});

	it('falls back to the run’s own start and end when no part carries times', () => {
		expect(workedSeconds([], { live: false, nowMs: 0, fallback: { from: 1_000, to: 43_000 } })).toBe(42);
		expect(workedSeconds([], { live: true, nowMs: 6_000, fallback: { from: 1_000 } })).toBe(5);
		expect(workedSeconds([], { live: false, nowMs: 0, fallback: { from: 1_000 } })).toBeNull();
	});
});
