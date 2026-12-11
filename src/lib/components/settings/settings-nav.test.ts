import { describe, expect, it } from 'vitest';
import {
	SETTINGS_NAV,
	getVisibleSettingsGroups,
	modelsSettingsHref,
	resolveModelsSettingsTab,
	resolveSettingsNavKey
} from './settings-nav';

const keyOf = (url: string) => {
	const parsed = new URL(url, 'http://halo.test');
	return resolveSettingsNavKey(parsed.pathname, parsed.searchParams);
};

describe('settings navigation', () => {
	it('shows a family member only the six personal pages, in one group', () => {
		const groups = getVisibleSettingsGroups(false);
		expect(groups.map((group) => group.label)).toEqual(['我的']);
		expect(groups[0].items.map((item) => item.label)).toEqual([
			'外观与交互',
			'账号与通知',
			'对话与数据',
			'语音与朗读',
			'模型接口',
			'工具与 MCP'
		]);
	});

	it('gives the admin three groups and fourteen pages (was sixteen, ungrouped by topic)', () => {
		const groups = getVisibleSettingsGroups(true);
		expect(groups.map((group) => group.label)).toEqual(['我的', 'AI 能力', '系统']);
		expect(groups.flatMap((group) => group.items)).toHaveLength(14);
		expect(SETTINGS_NAV.every((item) => item.hint.length > 0)).toBe(true);
	});

	it('marks the entry each URL belongs to, old addresses included', () => {
		expect(keyOf('/settings')).toBe('general');
		expect(keyOf('/settings/')).toBe('general');
		expect(keyOf('/settings/interface?tab=chat')).toBe('interface');
		expect(keyOf('/settings/account')).toBe('account');
		expect(keyOf('/settings/account?tab=users')).toBe('users');
		expect(keyOf('/settings/account?tab=groups')).toBe('users');
		expect(keyOf('/settings/users')).toBe('users');
		expect(keyOf('/settings/models?section=images')).toBe('models');
		expect(keyOf('/settings/user-agent')).toBe('models');
		expect(keyOf('/settings/images')).toBe('models');
		expect(keyOf('/settings/web-search')).toBe('webSearch');
		expect(keyOf('/settings/hermes?tab=work')).toBe('hermes');
		expect(keyOf('/settings/nope')).toBeNull();
	});

	it('addresses the 模型 page tabs by ?tab=, list being the default', () => {
		expect(resolveModelsSettingsTab(null)).toBe('list');
		expect(resolveModelsSettingsTab('bogus')).toBe('list');
		expect(resolveModelsSettingsTab('user-agent')).toBe('user-agent');
		expect(modelsSettingsHref('list')).toBe('/settings/models');
		expect(modelsSettingsHref('tasks')).toBe('/settings/models?section=tasks');
	});
});
