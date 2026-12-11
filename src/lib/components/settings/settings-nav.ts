// The settings navigation: one list shared by the desktop / fold side nav, the phone
// section picker and the tab title. Labels are plain Chinese (the household reads Chinese);
// i18n.t() still runs over them so a translation file can override one.

export type SettingsGroupKey = 'mine' | 'ai' | 'system';

export type SettingsNavKey =
	| 'interface'
	| 'account'
	| 'chats'
	| 'audio'
	| 'connections'
	| 'tools'
	| 'models'
	| 'hermes'
	| 'haloclaw'
	| 'webSearch'
	| 'documents'
	| 'general'
	| 'users'
	| 'analytics';

export type SettingsNavItem = {
	key: SettingsNavKey;
	label: string;
	hint: string;
	href: string;
	group: SettingsGroupKey;
	adminOnly?: boolean;
};

export const SETTINGS_GROUPS: Array<{ key: SettingsGroupKey; label: string }> = [
	{ key: 'mine', label: '我的' },
	{ key: 'ai', label: 'AI 能力' },
	{ key: 'system', label: '系统' }
];

export const SETTINGS_NAV: SettingsNavItem[] = [
	{ key: 'interface', group: 'mine', label: '外观与交互', hint: '主题、布局、对话和输入习惯', href: '/settings/interface' },
	{ key: 'account', group: 'mine', label: '账号与通知', hint: '头像、名字、密码和完成提醒', href: '/settings/account' },
	{ key: 'chats', group: 'mine', label: '对话与数据', hint: '导入导出、归档和备份', href: '/settings/chats' },
	{ key: 'audio', group: 'mine', label: '语音与朗读', hint: '语音输入、自动朗读、语速与 Hermes 语音配置', href: '/settings/audio' },
	{ key: 'connections', group: 'mine', label: '模型接口', hint: '你自己的 API 地址和密钥', href: '/settings/connections' },
	{ key: 'tools', group: 'mine', label: '工具与 MCP', hint: '内置工具、MCP 和 OpenAPI 服务', href: '/settings/tools' },
	{ key: 'models', group: 'ai', adminOnly: true, label: '模型', hint: '模型列表、后台任务、生图和请求标识', href: '/settings/models' },
	{ key: 'hermes', group: 'ai', adminOnly: true, label: 'Hermes', hint: '对话路由、后台任务和 /work 策略', href: '/settings/hermes' },
	{ key: 'haloclaw', group: 'ai', adminOnly: true, label: '消息网关', hint: 'Hermes 与 HaloWebUI 的网关、默认模型和思考强度', href: '/settings/haloclaw' },
	{ key: 'webSearch', group: 'ai', adminOnly: true, label: '联网搜索', hint: '搜索引擎和网页抓取', href: '/settings/web-search' },
	{ key: 'documents', group: 'ai', adminOnly: true, label: '文档处理', hint: '上传文件怎么读、怎么检索', href: '/settings/documents' },
	{ key: 'general', group: 'system', adminOnly: true, label: '通用', hint: '版本、注册、登录有效期和站点地址', href: '/settings' },
	{ key: 'users', group: 'system', adminOnly: true, label: '家庭成员', hint: '账号和权限', href: '/settings/account?tab=users' },
	{ key: 'analytics', group: 'system', adminOnly: true, label: '用量统计', hint: '各模型和成员的用量', href: '/settings/analytics' }
];

export const getVisibleSettingsNav = (isAdmin: boolean) =>
	SETTINGS_NAV.filter((item) => !item.adminOnly || isAdmin);

export const getVisibleSettingsGroups = (isAdmin: boolean) => {
	const items = getVisibleSettingsNav(isAdmin);
	return SETTINGS_GROUPS.map((group) => ({
		...group,
		items: items.filter((item) => item.group === group.key)
	})).filter((group) => group.items.length > 0);
};

const ADMIN_ACCOUNT_TABS = new Set(['users', 'groups']);

/** The nav entry a URL belongs to; null when the path is not a settings page. */
export const resolveSettingsNavKey = (
	pathname: string,
	searchParams: URLSearchParams
): SettingsNavKey | null => {
	const path = pathname.replace(/\/+$/, '') || '/';
	if (path === '/settings') return 'general';
	if (path.startsWith('/settings/account')) {
		return ADMIN_ACCOUNT_TABS.has(searchParams.get('tab') ?? '') ? 'users' : 'account';
	}
	if (path.startsWith('/settings/users')) return 'users';
	const segment = path.split('/')[2] ?? '';
	const bySegment: Record<string, SettingsNavKey> = {
		interface: 'interface',
		chats: 'chats',
		audio: 'audio',
		connections: 'connections',
		tools: 'tools',
		models: 'models',
		'user-agent': 'models',
		images: 'models',
		hermes: 'hermes',
		haloclaw: 'haloclaw',
		'web-search': 'webSearch',
		documents: 'documents',
		analytics: 'analytics'
	};
	return bySegment[segment] ?? null;
};

export const findSettingsNavItem = (key: SettingsNavKey | null) =>
	key ? (SETTINGS_NAV.find((item) => item.key === key) ?? null) : null;

// Pages folded into the 模型 page's tabs; old links and bookmarks land on the right tab.
// Not ?tab=: the model list's provider tabs already use that.
export const MODELS_TAB_QUERY_KEY = 'section';
export type ModelsSettingsTab = 'list' | 'tasks' | 'images' | 'user-agent';

export const MODELS_SETTINGS_TABS: Array<{ id: ModelsSettingsTab; label: string; hint: string }> = [
	{ id: 'list', label: '模型列表', hint: '各家模型的开关、名字和能力' },
	{ id: 'tasks', label: '后台任务', hint: '生成标题、搜索词和工具调用用哪个模型' },
	{ id: 'images', label: '生图', hint: '默认生图模型、哪些模型能画图和能力覆盖' },
	{ id: 'user-agent', label: '请求标识', hint: '向上游发请求时用的 User-Agent' }
];

export const resolveModelsSettingsTab = (raw: string | null): ModelsSettingsTab =>
	MODELS_SETTINGS_TABS.some((tab) => tab.id === raw) ? (raw as ModelsSettingsTab) : 'list';

export const modelsSettingsHref = (tab: ModelsSettingsTab) =>
	tab === 'list' ? '/settings/models' : `/settings/models?${MODELS_TAB_QUERY_KEY}=${tab}`;
