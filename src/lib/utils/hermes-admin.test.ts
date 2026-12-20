import { describe, it, expect } from 'vitest';
import type { HermesStatusSnapshot } from '$lib/apis/hermes';
import {
	checkLabels,
	describeEstop,
	failedChecks,
	formatCheckLabel,
	formatPlatformLabel,
	formatPlatformState,
	gatewayPlatformTone,
	gatewaySettling,
	gatewaySwitchOn,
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

describe('Hermes message gateway switches', () => {
	const row = (state: string, enabled = true) => ({
		id: 'telegram',
		state,
		enabled,
		switchable: true,
		error: null
	});

	it('names the switch states and colours them by meaning', () => {
		expect(formatPlatformState('off')).toBe('已关闭');
		expect(formatPlatformState('failed')).toBe('已停止');
		expect(formatPlatformState('degraded')).toBe('发送受限');
		expect(formatPlatformState('mystery')).toBe('mystery');
		expect(
			['connected', 'connecting', 'retrying', 'degraded', 'off', 'paused', 'failed'].map(
				gatewayPlatformTone
			)
		).toEqual(['ok', 'warn', 'warn', 'warn', 'off', 'off', 'down']);
	});

	it('shows a paused or switched-off platform as off, so switching on resumes it', () => {
		expect(gatewaySwitchOn(row('connected'))).toBe(true);
		expect(gatewaySwitchOn(row('retrying'))).toBe(true);
		expect(gatewaySwitchOn(row('paused'))).toBe(false);
		expect(gatewaySwitchOn(row('off', false))).toBe(false);
	});

	it('keeps reading while the gateway restarts or a platform is connecting', () => {
		const snap = (state: 'running' | 'restarting', platformState: string) => ({
			gateway: { state, active: 0 },
			platforms: [row(platformState)]
		});
		expect(gatewaySettling(null)).toBe(false);
		expect(gatewaySettling(snap('running', 'connected'))).toBe(false);
		expect(gatewaySettling(snap('running', 'retrying'))).toBe(false);
		expect(gatewaySettling(snap('running', 'connecting'))).toBe(true);
		expect(gatewaySettling(snap('restarting', 'connected'))).toBe(true);
	});
});

describe('describeEstop', () => {
	const now = new Date(2026, 11, 19, 18, 0);
	it('is empty unless engaged', () => {
		expect(describeEstop(null, now)).toBe('');
		expect(describeEstop(undefined, now)).toBe('');
		expect(describeEstop({ engaged: false, reason: null, engaged_at: null }, now)).toBe('');
	});
	it('names the reason and the local start time, with the day only when not today', () => {
		const today = new Date(2026, 11, 19, 16, 5).toISOString();
		expect(describeEstop({ engaged: true, reason: '维护', engaged_at: today }, now)).toBe(
			'已暂停新任务 · 维护 · 16:05 起'
		);
		const earlier = new Date(2026, 11, 18, 9, 30).toISOString();
		expect(describeEstop({ engaged: true, reason: null, engaged_at: earlier }, now)).toBe(
			'已暂停新任务 · 12-18 09:30 起'
		);
		expect(describeEstop({ engaged: true, reason: null, engaged_at: 'junk' }, now)).toBe('已暂停新任务');
	});
});

describe('filterExtensions', () => {
	const rows = [
		{ name: 'video-studio', description: '用 Hermes 做视频', category: 'creative' },
		{ name: 'codex', description: 'Hand work to Codex', category: 'runners' }
	];
	it('keeps every row for an empty query and matches all words in any case', async () => {
		const { filterExtensions } = await import('./hermes-admin');
		expect(filterExtensions(rows, '  ')).toEqual(rows);
		expect(filterExtensions(rows, 'CODEX').map((r) => r.name)).toEqual(['codex']);
		expect(filterExtensions(rows, '视频 creative').map((r) => r.name)).toEqual(['video-studio']);
		expect(filterExtensions(rows, 'video runners')).toEqual([]);
	});
});
