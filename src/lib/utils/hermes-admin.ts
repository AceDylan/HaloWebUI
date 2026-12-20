import type {
	HermesEstop,
	HermesGateway,
	HermesGatewayPlatform,
	HermesStatusCheck,
	HermesStatusSnapshot
} from '$lib/apis/hermes';

const platforms: Record<string, string> = {
	api_server: 'API 网关',
	qqbot: 'QQ',
	telegram: 'Telegram',
	feishu: '飞书',
	weixin: '微信',
	wecom: '企业微信',
	dingtalk: '钉钉',
	yuanbao: '元宝',
	discord: 'Discord',
	slack: 'Slack',
	whatsapp: 'WhatsApp',
	signal: 'Signal'
};
export const checkLabels: Record<string, string> = {
	state_db: '状态库',
	session_store: '会话存储',
	config: '配置文件',
	model: '默认模型',
	disk: '磁盘空间',
	gateway: '网关进程',
	background_queues: '后台队列'
};
const platformStates: Record<string, string> = {
	connected: '已连接',
	running: '已连接',
	ok: '已连接',
	connecting: '连接中',
	retrying: '重连中',
	disconnected: '已断开',
	fatal: '连接失败',
	paused: '已暂停',
	degraded: '发送受限',
	off: '已关闭',
	failed: '已停止',
	unknown: '未知'
};
const gatewayStates: Record<string, string> = {
	starting: '启动中',
	draining: '排空中',
	stopping: '停止中',
	stopped: '已停止',
	degraded: '降级',
	startup_failed: '启动失败'
};
const CONNECTED = new Set(['connected', 'running', 'ok']);
const RECONNECTING = new Set(['connecting', 'retrying']);

export const formatPlatformLabel = (id: string) => platforms[id] ?? id;
export const formatPlatformState = (state: string) => platformStates[state] ?? state;
export const formatCheckLabel = (key: string) => checkLabels[key] ?? key;

/** The readiness checks hermes reported as not ok, known ones first and in their order. */
export const failedChecks = (checks: Record<string, HermesStatusCheck> | null | undefined) => {
	const reported = Object.entries(checks ?? {}).filter(([, check]) => check?.status !== 'ok');
	const order = Object.keys(checkLabels);
	const rank = (key: string) => (order.includes(key) ? order.indexOf(key) : order.length);
	return reported.map(([key]) => key).sort((a, b) => rank(a) - rank(b));
};

export type GatewayPlatform = {
	id: string;
	label: string;
	/** ok: connected; warn: (re)connecting; down: disconnected, failed or paused */
	tone: 'ok' | 'warn' | 'down';
	state: string;
	error: string | null;
};
export type GatewaySummary = {
	tone: 'ok' | 'warn';
	label: string;
	version: string;
	/** The gateway's own state when it is not simply running (启动中, 排空中…). */
	gatewayState: string;
	/** Readiness checks that are not ok, in Chinese. */
	notReady: string[];
	platforms: GatewayPlatform[];
};

/**
 * The head of 「Hermes 模型」 in one line: online or degraded, the version, each messaging
 * platform's connection, and (when degraded) which readiness checks failed. The web's own
 * api_server is left out: the page could not have read the status without it.
 */
export const summarizeGateway = (status: HermesStatusSnapshot): GatewaySummary => {
	const notReady = failedChecks(status.checks).map(formatCheckLabel);
	const gatewayState =
		status.gateway_state && status.gateway_state !== 'running' && status.gateway_state !== 'unknown'
			? (gatewayStates[status.gateway_state] ?? status.gateway_state)
			: '';
	// An older gateway that reports no readiness at all reads as online, not as degraded.
	const healthy = status.status !== 'degraded' && !gatewayState && !notReady.length;
	const list = (status.platforms ?? [])
		.map((platform) => {
			const base = platform.id.split(':').pop() ?? platform.id;
			return { platform, base };
		})
		.filter(({ base }) => base !== 'api_server')
		.map(({ platform, base }) => ({
			id: platform.id,
			label: formatPlatformLabel(base),
			tone: CONNECTED.has(platform.state)
				? ('ok' as const)
				: RECONNECTING.has(platform.state)
					? ('warn' as const)
					: ('down' as const),
			state: platformStates[platform.state] ?? platform.state,
			error: platform.error ?? null
		}));
	return {
		tone: healthy ? 'ok' : 'warn',
		label: healthy ? '网关在线' : '网关降级',
		version: status.version ? status.version.replace(/^v/, '') : '',
		gatewayState,
		notReady,
		platforms: list
	};
};

// ---- 消息网关: Hermes' own gateway with its switches ----

export type GatewayTone = 'ok' | 'warn' | 'down' | 'off';

/** ok: connected; warn: on its way (connecting, retrying, sending degraded); down: stopped
 * against the switch (failed); off: switched off or paused on purpose. */
export const gatewayPlatformTone = (state: string): GatewayTone =>
	CONNECTED.has(state)
		? 'ok'
		: RECONNECTING.has(state) || state === 'degraded'
			? 'warn'
			: state === 'off' || state === 'paused'
				? 'off'
				: 'down';

/** The switch shows "on" only when the platform is meant to run: a pause from /platform reads
 * as off, so switching it on is how the page resumes it. */
export const gatewaySwitchOn = (platform: HermesGatewayPlatform) =>
	platform.enabled && platform.state !== 'paused' && platform.state !== 'off';

/** Worth reading again soon: the gateway is restarting or a platform is still connecting. */
export const gatewaySettling = (snapshot: HermesGateway | null) =>
	!!snapshot &&
	(snapshot.gateway.state === 'restarting' ||
		snapshot.platforms.some((platform) => platform.state === 'connecting'));

// ---- emergency stop (hermes pause) and recent errors, on the 消息网关 section ----

/** The recent-errors block on 「消息网关」; the 「Hermes 模型」 head links to it when degraded. */
export const HERMES_ERRORS_ANCHOR = 'hermes-errors';
export const HERMES_ERRORS_HREF = `/settings/haloclaw#${HERMES_ERRORS_ANCHOR}`;

export const ESTOP_SCOPE =
	'定时任务、协作台派发和 Telegram / QQ 新消息会等着；正在跑的任务和网页里的 Hermes 对话不受影响。';

/** "已暂停新任务 · 维护 · 12-19 16:20 起" (local time); '' when not engaged. */
export const describeEstop = (estop: HermesEstop | null | undefined, now = new Date()) => {
	if (!estop?.engaged) return '';
	const parts = ['已暂停新任务'];
	if (estop.reason) parts.push(estop.reason);
	const at = estop.engaged_at ? new Date(estop.engaged_at) : null;
	if (at && !Number.isNaN(at.getTime())) {
		const pad = (n: number) => String(n).padStart(2, '0');
		const day =
			at.toDateString() === now.toDateString() ? '' : `${pad(at.getMonth() + 1)}-${pad(at.getDate())} `;
		parts.push(`${day}${pad(at.getHours())}:${pad(at.getMinutes())} 起`);
	}
	return parts.join(' · ');
};

/** The skills or plugins whose name or description holds every word of *query* (any case). */
export const filterExtensions = <T extends { name: string; description: string; category?: string }>(
	rows: T[],
	query: string
): T[] => {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return rows;
	return rows.filter((row) => {
		const text = `${row.name} ${row.description} ${row.category ?? ''}`.toLowerCase();
		return words.every((word) => text.includes(word));
	});
};
