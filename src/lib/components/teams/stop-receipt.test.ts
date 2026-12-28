import { describe, expect, it } from 'vitest';
import { continuedSaid, teamStopNotice } from './stop-receipt';

describe('team stop receipts', () => {
	it('never treats a stopped dispatch or a legacy response as a process acknowledgement', () => {
		expect(teamStopNotice({ state: 'stopped', changed: true }).verified).toBe(false);
		expect(
			teamStopNotice({ state: 'stopped', changed: false, stop_confirmed: false }).verified
		).toBe(false);
		expect(
			teamStopNotice({ state: 'running', changed: false, stop_confirmed: true }).verified
		).toBe(false);
	});
	it('distinguishes verified stop from a member completing before the request', () => {
		const result = { state: 'stopped', changed: true, stop_confirmed: true };
		expect(teamStopNotice(result).verified).toBe(true);
		expect(teamStopNotice({ ...result, terminal_tasks: ['T2'] }).text).toContain('自行结束');
	});
	it('says what goes on after a stop, and what still waits for you', () => {
		const result = { state: 'running', changed: true };
		expect(continuedSaid({ ...result, continued: ['T2', 'T3'], waiting: ['T1'] })).toBe(
			'T2、T3 从停下的地方继续；T1 还等你处理'
		);
		expect(continuedSaid({ ...result, continued: [], waiting: [] })).toBe('接着做了，做完的保留');
		expect(continuedSaid({ ...result, changed: false })).toBe('它已经在做了');
	});
});
