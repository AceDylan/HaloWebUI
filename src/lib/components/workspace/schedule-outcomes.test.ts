import { describe, expect, it } from 'vitest';
import type { HermesJob } from '$lib/apis/hermes';
import { scheduleOutcomes } from './schedule-outcomes';

const job = (fields: Partial<HermesJob>) => ({ deliver: 'telegram:test', ...fields } as HermesJob);
const finished = { started_at: null, finished_at: '2026-10-01', error: null, status: 'completed', delivery_outcome: 'delivered' };

describe('schedule outcomes from available evidence', () => {
	it('uses a terminal receipt even when older Hermes omitted summary fields', () => {
		expect(scheduleOutcomes(job({ latest_execution: finished }))).toMatchObject({
			hasHistory: true, lastAt: finished.finished_at, execution: 'ok', delivery: 'delivered'
		});
	});
	it('separates failure of the job from failure to deliver it', () => {
		expect(scheduleOutcomes(job({ last_status: 'error', last_error: 'script error', last_delivery_error: 'unavailable' }))).toMatchObject({
			execution: 'failed', executionError: 'script error', delivery: 'failed', deliveryError: 'unavailable'
		});
	});
	it('does not infer an execution failure from an ambiguous mixed error alone', () => {
		expect(scheduleOutcomes(job({ last_status: 'error', last_delivery_error: 'offline' }))).toMatchObject({
			execution: 'unknown', delivery: 'failed'
		});
	});
	it('does not confuse local-only with delivered, or unknown upstream values with success', () => {
		expect(scheduleOutcomes(job({ last_status: 'ok', deliver: 'local' })).delivery).toBe('local');
		expect(scheduleOutcomes(job({ latest_execution: { ...finished, delivery_outcome: 'future-value' } })).delivery).toBe('unknown');
		expect(scheduleOutcomes(job({})).hasHistory).toBe(false);
	});
});
