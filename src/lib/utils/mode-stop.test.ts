import { describe, expect, it } from 'vitest';
import { stopNotice } from './mode-stop';

describe('mode stop receipt', () => {
	it('does not trust an old backend that calls a still-running task stopped', () => {
		expect(stopNotice({ running: true, stopped: true }, 'running')).toMatchObject({ stopped: false, pending: true });
	});
	it('distinguishes accepted, unknown, and completion winning the race', () => {
		expect(stopNotice({ running: true, stop_state: 'accepted' }, 'running').message).toContain('已请求');
		expect(stopNotice({ running: true, stop_state: 'unconfirmed' }, 'running').message).toContain('尚未确认');
		expect(stopNotice({ running: false, stop_state: 'ended' }, 'done')).toMatchObject({ pending: false, stopped: false });
	});
	it('requires both a stop receipt and the terminal state', () => {
		expect(stopNotice({ running: false, stop_state: 'stopped', stopped: true }, 'stopped').stopped).toBe(true);
		expect(stopNotice({ running: false, stop_state: 'unconfirmed', stopped: true }, 'stopped').stopped).toBe(false);
	});
});
