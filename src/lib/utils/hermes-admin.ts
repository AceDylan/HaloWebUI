import type { HermesInstalledSkill, HermesStatusCheck, HermesToolset } from '$lib/apis/hermes';

const platforms: Record<string, string> = {
	api_server: 'API 网关',
	qqbot: 'QQ',
	telegram: 'Telegram'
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
const checkStates: Record<string, string> = {
	ok: '正常',
	degraded: '降级',
	unavailable: '不可用',
	retrying: '重试中',
	unknown: '未知'
};
export const formatPlatformLabel = (id: string) => platforms[id] ?? id;
export const formatCheckLabel = (key: string) => checkLabels[key] ?? key;
export const formatCheckStatus = (status?: string) =>
	status ? (checkStates[status] ?? status) : '未报告';

export const summarizeChecks = (checks: Record<string, HermesStatusCheck>) => {
	const keys = Object.keys(checkLabels);
	const degradedKeys = keys.filter((key) => checks[key]?.status !== 'ok');
	return { total: keys.length, okCount: keys.length - degradedKeys.length, degradedKeys };
};

export type ToolsetFilter = 'all' | 'enabled' | 'disabled' | 'unconfigured';
const matches = (query: string, values: string[]) => {
	const needle = query.trim().toLowerCase();
	return values.some((value) => value.toLowerCase().includes(needle));
};
export const filterToolsets = (items: HermesToolset[], filter: ToolsetFilter, query: string) =>
	items.filter(
		(item) =>
			(filter === 'all' ||
				(filter === 'enabled' && item.enabled) ||
				(filter === 'disabled' && !item.enabled) ||
				(filter === 'unconfigured' && !item.configured)) &&
			matches(query, [item.name, item.label, item.description, ...item.tools])
	);
export const filterSkills = (items: HermesInstalledSkill[], category: string, query: string) =>
	items.filter(
		(item) =>
			(!category || item.category === category) && matches(query, [item.name, item.description])
	);
export const skillCategories = (items: HermesInstalledSkill[]) =>
	[...new Set(items.map((item) => item.category).filter(Boolean))].sort();
