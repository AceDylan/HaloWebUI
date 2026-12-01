import { describe, expect, it } from 'vitest';
import { toneOf } from '$lib/components/teams/model';
import { autoRouteChipStatus, inboxChipStatus } from './status-chip-map';

describe('status chips', () => {
	it('gives the same tone to the same state in the inbox and on the 自动 card', () => {
		expect(toneOf(inboxChipStatus({ bucket: 'running' }))).toBe(toneOf(autoRouteChipStatus({ status: 'routing' })));
		expect(toneOf(inboxChipStatus({ bucket: 'attention' }))).toBe(toneOf(autoRouteChipStatus({ status: 'routing', blocked: true })));
		expect(toneOf(inboxChipStatus({ status: 'failed' }))).toBe(toneOf(autoRouteChipStatus({ status: 'error' })));
		expect(toneOf(inboxChipStatus({ unread: true, status: 'done' }))).toBe(toneOf(autoRouteChipStatus({ status: 'dispatched' })));
	});

	it('maps each state to its tone', () => {
		expect(toneOf(inboxChipStatus({ bucket: 'running' }))).toBe('run');
		expect(toneOf(inboxChipStatus({ bucket: 'attention' }))).toBe('user');
		expect(toneOf(inboxChipStatus({ status: 'stopped' }))).toBe('stop');
		expect(toneOf(inboxChipStatus({ status: 'done' }))).toBe('idle');
		expect(toneOf(autoRouteChipStatus({ status: 'interrupted' }))).toBe('fail');
		expect(toneOf(autoRouteChipStatus(null))).toBe('run');
	});
});
