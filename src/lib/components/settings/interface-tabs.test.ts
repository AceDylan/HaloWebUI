import { describe, expect, it } from 'vitest';
import { getVisibleInterfaceTabs, resolveInterfaceTab } from './interface-tabs';

describe('interface settings tabs', () => {
	it('has no separate "advanced" tab: its switches live under layout', () => {
		expect(getVisibleInterfaceTabs(true).map((tab) => tab.key)).toEqual([
			'appearance',
			'layout',
			'chat',
			'input',
			'tasks'
		]);
	});

	it('sends old ?tab=advanced links to the layout tab', () => {
		expect(resolveInterfaceTab('advanced', false)).toBe('layout');
		expect(resolveInterfaceTab('advanced', true)).toBe('layout');
	});

	it('keeps the admin-only tab from other users and falls back to the first tab', () => {
		expect(resolveInterfaceTab('tasks', true)).toBe('tasks');
		expect(resolveInterfaceTab('tasks', false)).toBe('appearance');
		expect(resolveInterfaceTab('nope', false)).toBe('appearance');
		expect(resolveInterfaceTab(null, false)).toBe('appearance');
	});
});
