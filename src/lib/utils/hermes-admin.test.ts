import { describe, it, expect } from 'vitest';
import type { HermesStatusSnapshot } from '$lib/apis/hermes';
import {
	checkLabels,
	failedChecks,
	formatCheckLabel,
	formatPlatformLabel,
	summarizeGateway
} from './hermes-admin';

const snapshot = (over: Partial<HermesStatusSnapshot> = {}): HermesStatusSnapshot => ({
	status: 'ok',
	version: '0.21.2',
	gateway_state: 'running',
	gateway_busy: false,
	gateway_drainable: true,
	active_agents: 0,
	exit_reason: null,
	updated_at: null,
	platforms: [],
	checks: Object.fromEntries(Object.keys(checkLabels).map((key) => [key, { status: 'ok' }])),
	...over
});

describe('Hermes gateway summary', () => {
	it('labels known platforms and checks and keeps unknown identifiers readable', () => {
		expect(
			['telegram', 'qqbot', 'feishu', 'api_server', 'matrix'].map(formatPlatformLabel)
		).toEqual(['Telegram', 'QQ', '飞书', 'API 网关', 'matrix']);
		expect(formatCheckLabel('session_store')).toBe('会话存储');
		expect(formatCheckLabel('plugin')).toBe('plugin');
	});

	it('lists only the reported checks that are not ok, known ones in their order', () => {
		expect(failedChecks(null)).toEqual([]);
		expect(
			failedChecks({
				plugin: { status: 'degraded' },
				disk: { status: 'unavailable' },
				state_db: { status: 'retrying' },
				config: { status: 'ok' }
			})
		).toEqual(['state_db', 'disk', 'plugin']);
	});

	it('reads online with the version and each messaging platform, leaving the web gateway out', () => {
		const summary = summarizeGateway(
			snapshot({
				version: 'v0.21.2',
				platforms: [
					{ id: 'api_server', state: 'connected', error: null },
					{ id: 'telegram', state: 'connected', error: null },
					{ id: 'qqbot', state: 'retrying', error: '平台连接异常' },
					{ id: 'work:matrix', state: 'fatal', error: null }
				]
			})
		);
		expect(summary).toMatchObject({
			tone: 'ok',
			label: '网关在线',
			version: '0.21.2',
			notReady: []
		});
		expect(summary.platforms.map((p) => [p.label, p.tone, p.state])).toEqual([
			['Telegram', 'ok', '已连接'],
			['QQ', 'warn', '重连中'],
			['matrix', 'down', '连接失败']
		]);
	});

	it('reads degraded with the failed checks, or the gateway state when it is not running', () => {
		const checks = snapshot().checks;
		const degraded = summarizeGateway(
			snapshot({ status: 'degraded', checks: { ...checks, disk: { status: 'degraded' } } })
		);
		expect(degraded).toMatchObject({ tone: 'warn', label: '网关降级', notReady: ['磁盘空间'] });
		const draining = summarizeGateway(snapshot({ gateway_state: 'draining' }));
		expect(draining).toMatchObject({ tone: 'warn', gatewayState: '排空中', notReady: [] });
		// an older gateway with no readiness block is not called degraded
		expect(summarizeGateway(snapshot({ status: 'unknown', checks: {} })).tone).toBe('ok');
	});
});
