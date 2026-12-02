// Interface settings sub-sections. Shared by the settings layout (second-level nav on
// desktop) and InterfaceSettingsPage (mobile chip strip + content), and addressed by the
// `?tab=` query parameter so a section is linkable.
export type InterfaceTab = 'appearance' | 'layout' | 'chat' | 'input' | 'tasks';

export type InterfaceTabMeta = {
	key: InterfaceTab;
	titleKey: string;
	descKey: string;
	iconPaths: string[];
	badgeColor: string;
	iconColor: string;
	adminOnly?: boolean;
};

export const INTERFACE_TAB_QUERY_KEY = 'tab';

export const INTERFACE_TABS: InterfaceTabMeta[] = [
	{
		key: 'appearance',
		titleKey: '界面设置',
		descKey: '主题、语言、代码高亮、背景图和界面缩放',
		badgeColor: 'bg-amber-50 dark:bg-amber-950/30',
		iconColor: 'text-amber-500 dark:text-amber-400',
		iconPaths: [
			'M12 2.25a.75.75 0 0 1 .75.75v2.25a.75.75 0 0 1-1.5 0V3a.75.75 0 0 1 .75-.75ZM7.5 12a4.5 4.5 0 1 1 9 0 4.5 4.5 0 0 1-9 0ZM18.894 6.166a.75.75 0 0 0-1.06-1.06l-1.591 1.59a.75.75 0 1 0 1.06 1.061l1.591-1.59ZM21.75 12a.75.75 0 0 1-.75.75h-2.25a.75.75 0 0 1 0-1.5H21a.75.75 0 0 1 .75.75ZM17.834 18.894a.75.75 0 0 0 1.06-1.06l-1.59-1.591a.75.75 0 1 0-1.061 1.06l1.59 1.591ZM12 18a.75.75 0 0 1 .75.75V21a.75.75 0 0 1-1.5 0v-2.25A.75.75 0 0 1 12 18ZM7.758 17.303a.75.75 0 0 0-1.061-1.06l-1.591 1.59a.75.75 0 0 0 1.06 1.061l1.591-1.59ZM6 12a.75.75 0 0 1-.75.75H3a.75.75 0 0 1 0-1.5h2.25A.75.75 0 0 1 6 12ZM6.697 7.757a.75.75 0 0 0 1.06-1.06l-1.59-1.591a.75.75 0 0 0-1.061 1.06l1.59 1.591Z'
		]
	},
	{
		key: 'layout',
		titleKey: '显示布局',
		descKey: '首页、宽屏、侧栏、气泡、提示音，以及位置和触感反馈',
		badgeColor: 'bg-blue-50 dark:bg-blue-950/30',
		iconColor: 'text-blue-500 dark:text-blue-400',
		iconPaths: [
			'M2.25 5.25a3 3 0 0 1 3-3h13.5a3 3 0 0 1 3 3V15a3 3 0 0 1-3 3h-3v.257c0 .597.237 1.17.659 1.591l.621.622a.75.75 0 0 1-.53 1.28h-9a.75.75 0 0 1-.53-1.28l.621-.622a2.25 2.25 0 0 0 .659-1.59V18h-3a3 3 0 0 1-3-3V5.25Zm1.5 0v7.5a1.5 1.5 0 0 0 1.5 1.5h13.5a1.5 1.5 0 0 0 1.5-1.5v-7.5a1.5 1.5 0 0 0-1.5-1.5H5.25a1.5 1.5 0 0 0-1.5 1.5Z'
		]
	},
	{
		key: 'chat',
		titleKey: '对话功能',
		descKey: '默认模型、自动生成、显示、交互、归档和图片压缩',
		badgeColor: 'bg-indigo-50 dark:bg-indigo-950/30',
		iconColor: 'text-indigo-500 dark:text-indigo-400',
		iconPaths: [
			'M4.804 21.644A6.707 6.707 0 0 0 6 21.75a6.721 6.721 0 0 0 3.583-1.029c.774.182 1.584.279 2.417.279 5.322 0 9.75-3.97 9.75-9 0-5.03-4.428-9-9.75-9s-9.75 3.97-9.75 9c0 2.409 1.025 4.587 2.674 6.192.232.226.277.428.254.543a3.73 3.73 0 0 1-.814 1.686.75.75 0 0 0 .44 1.223ZM8.25 10.875a1.125 1.125 0 1 0 0 2.25 1.125 1.125 0 0 0 0-2.25ZM10.875 12a1.125 1.125 0 1 1 2.25 0 1.125 1.125 0 0 1-2.25 0Zm4.875-1.125a1.125 1.125 0 1 0 0 2.25 1.125 1.125 0 0 0 0-2.25Z'
		]
	},
	{
		key: 'input',
		titleKey: '输入设置',
		descKey: '富文本、格式工具栏、发送键和全局系统提示词',
		badgeColor: 'bg-cyan-50 dark:bg-cyan-950/30',
		iconColor: 'text-cyan-500 dark:text-cyan-400',
		iconPaths: [
			'M7.5 3.375c0-1.036.84-1.875 1.875-1.875h5.25c1.035 0 1.875.84 1.875 1.875v.375h1.125C18.832 3.75 19.75 4.668 19.75 5.875v12.25c0 1.207-.918 2.125-2.125 2.125H6.375A2.125 2.125 0 0 1 4.25 18.125V5.875C4.25 4.668 5.168 3.75 6.375 3.75H7.5v-.375ZM6.375 5.25a.625.625 0 0 0-.625.625v12.25c0 .345.28.625.625.625h11.25c.345 0 .625-.28.625-.625V5.875a.625.625 0 0 0-.625-.625H6.375ZM9.375 3c-.207 0-.375.168-.375.375V4.5h6V3.375A.375.375 0 0 0 14.625 3h-5.25ZM7.5 8.25a.75.75 0 0 1 .75-.75h1.5a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1-.75-.75v-1.5Zm5.25-.75a.75.75 0 0 0 0 1.5h1.5a.75.75 0 0 0 0-1.5h-1.5ZM7.5 13.5a.75.75 0 0 1 .75-.75h1.5a.75.75 0 0 1 .75.75v1.5a.75.75 0 0 1-.75.75h-1.5a.75.75 0 0 1-.75-.75v-1.5Zm5.25-.75a.75.75 0 0 0 0 1.5h1.5a.75.75 0 0 0 0-1.5h-1.5Z'
		]
	},
	{
		key: 'tasks',
		titleKey: '智能生成',
		descKey: '任务模型，以及标题、搜索查询和工具调用的提示词',
		badgeColor: 'bg-rose-50 dark:bg-rose-950/30',
		iconColor: 'text-rose-400 dark:text-rose-400',
		iconPaths: [
			'M5.625 1.5c-1.036 0-1.875.84-1.875 1.875v17.25c0 1.035.84 1.875 1.875 1.875h12.75c1.035 0 1.875-.84 1.875-1.875V12.75A3.75 3.75 0 0 0 16.5 9h-1.875a1.875 1.875 0 0 1-1.875-1.875V5.25A3.75 3.75 0 0 0 9 1.5H5.625ZM7.5 15a.75.75 0 0 1 .75-.75h7.5a.75.75 0 0 1 0 1.5h-7.5A.75.75 0 0 1 7.5 15Zm.75 2.25a.75.75 0 0 0 0 1.5H12a.75.75 0 0 0 0-1.5H8.25Z',
			'M12.971 1.816A5.23 5.23 0 0 1 14.25 5.25v1.875c0 .207.168.375.375.375H16.5a5.23 5.23 0 0 1 3.434 1.279 9.768 9.768 0 0 0-6.963-6.963Z'
		],
		adminOnly: true
	}
];

export const isInterfaceTab = (value: unknown): value is InterfaceTab =>
	INTERFACE_TABS.some((tab) => tab.key === value);

// Tabs that were folded into another one; old links keep landing on the right section.
const RENAMED_TABS = new Map<string, InterfaceTab>([['advanced', 'layout']]);

export const getVisibleInterfaceTabs = (isAdmin: boolean) =>
	INTERFACE_TABS.filter((tab) => !tab.adminOnly || isAdmin);

export const resolveInterfaceTab = (raw: unknown, isAdmin: boolean): InterfaceTab => {
	const visible = getVisibleInterfaceTabs(isAdmin);
	const key = typeof raw === 'string' ? (RENAMED_TABS.get(raw) ?? raw) : raw;
	return isInterfaceTab(key) && visible.some((tab) => tab.key === key)
		? key
		: (visible[0]?.key ?? 'appearance');
};

export const interfaceTabHref = (key: InterfaceTab) =>
	`/settings/interface?${INTERFACE_TAB_QUERY_KEY}=${encodeURIComponent(key)}`;
