import { describe, expect, it } from 'vitest';
import { getVisibleInterfaceTabs, resolveInterfaceTab } from './interface-tabs';

describe('interface settings tabs', () => {
	it('has four tabs for everyone: 智能生成 moved to the 模型 page', () => {
		for (const isAdmin of [true, false]) {
			expect(getVisibleInterfaceTabs(isAdmin).map((tab) => tab.key)).toEqual([
				'appearance',
				'layout',
				'chat',
				'input'
			]);
		}
	});

	it('sends old ?tab=advanced links to the layout tab', () => {
		expect(resolveInterfaceTab('advanced', false)).toBe('layout');
		expect(resolveInterfaceTab('advanced', true)).toBe('layout');
	});

	it('falls back to the first tab for unknown or moved tabs', () => {
		expect(resolveInterfaceTab('tasks', true)).toBe('appearance');
		expect(resolveInterfaceTab('nope', false)).toBe('appearance');
		expect(resolveInterfaceTab(null, false)).toBe('appearance');
	});
});
