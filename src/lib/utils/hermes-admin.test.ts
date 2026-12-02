import { describe, it, expect } from 'vitest';
import {
	checkLabels,
	formatCheckLabel,
	formatCheckStatus,
	formatPlatformLabel,
	summarizeChecks,
	filterToolsets,
	filterSkills,
	skillCategories
} from './hermes-admin';

describe('Hermes diagnostics', () => {
	it('labels known platforms and checks and keeps unknown identifiers readable', () => {
		expect(['telegram', 'qqbot', 'api_server', 'matrix'].map(formatPlatformLabel)).toEqual([
			'Telegram',
			'QQ',
			'API 网关',
			'matrix'
		]);
		expect(formatCheckLabel('session_store')).toBe('会话存储');
		expect(formatCheckLabel('plugin')).toBe('plugin');
		expect(['ok', 'degraded', 'unavailable', 'retrying', undefined, 'odd'].map(formatCheckStatus)).toEqual(
			['正常', '降级', '不可用', '重试中', '未报告', 'odd']
		);
	});

	it('counts missing or retrying checks as not ready', () => {
		const checks = Object.fromEntries(
			Object.keys(checkLabels).map((key) => [key, { status: 'ok' }])
		);
		expect(summarizeChecks(checks)).toEqual({ total: 7, okCount: 7, degradedKeys: [] });
		delete checks.disk;
		checks.session_store.status = 'retrying';
		expect(summarizeChecks(checks)).toEqual({
			total: 7,
			okCount: 5,
			degradedKeys: ['session_store', 'disk']
		});
	});

	it('combines toolset status with text and tool name filters', () => {
		const web = {
			name: 'web',
			label: 'Web',
			description: 'Browse',
			tools: ['fetch_page'],
			enabled: true,
			configured: false
		};
		const shell = { ...web, name: 'shell', enabled: false, configured: true, tools: [] };
		expect(filterToolsets([web, shell], 'all', ' FETCH_')).toEqual([web]);
		expect(filterToolsets([web, shell], 'enabled', 'browse')).toEqual([web]);
		expect(filterToolsets([web, shell], 'disabled', '')).toEqual([shell]);
		expect(filterToolsets([web, shell], 'unconfigured', 'shell')).toEqual([]);
	});

	it('filters installed skills by both category and text', () => {
		const skills = ['dev', 'ops', 'ops', ''].map((category, i) => ({
			name: `test-${i}`,
			category,
			description: 'Reports'
		}));
		expect(skillCategories(skills)).toEqual(['dev', 'ops']);
		expect(filterSkills(skills, 'ops', 'TEST-2')).toEqual([skills[2]]);
		expect(filterSkills(skills, '', ' reports ')).toEqual(skills);
	});
});
