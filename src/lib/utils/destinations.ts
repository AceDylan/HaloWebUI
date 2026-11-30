// The places the sidebar leads to besides the chat list, with who may see them: 协作 (its own
// page: teams run for a while and wait for approvals) and the library (图库 / 视频库 / 助手 /
// 提示词 / 定时). 精答, 讨论 and 协作 are asked for from the composer's 方式; the ⌘K command palette
// also reaches their records (精答记录 / 讨论记录). The sidebar rows and ⌘K both list these, so a
// page added here shows up in both.
//
// /auto (自动分流工作台) and the studios' workbench tabs have no entry of their own any more: the
// address still opens them, and records link there.

export type Destination = {
	key: string;
	href: string;
	label: string;
	title: string;
	/** The page is open when the path starts with one of these. */
	match: string[];
};

type UserLike = { role?: string; permissions?: any } | null | undefined;
type ConfigLike = { features?: Record<string, any> } | null | undefined;

const shown = (list: (Destination & { show: unknown })[]): Destination[] =>
	list.filter((d) => !!d.show).map(({ show: _show, ...d }) => d);

/** 协作 (协作台): next to 新对话, when agent teams are on. */
export const teamsDestination = (config: ConfigLike): Destination | null =>
	config?.features?.enable_agent_teams
		? {
				key: 'teams',
				href: '/teams',
				label: '协作',
				title: '协作台：一支 AI 团队拆任务、并行完成，计划等你批准',
				match: ['/teams']
			}
		: null;

/** The library row: what was made (图库 / 视频库) and what is kept for reuse (助手 / 提示词 / 定时). */
export const libraryDestinations = (config: ConfigLike, user: UserLike): Destination[] => {
	const admin = user?.role === 'admin';
	const perms = user?.permissions?.workspace ?? {};
	const images =
		!!config?.features?.enable_image_generation &&
		(admin || !!user?.permissions?.features?.image_generation);
	return shown([
		{
			key: 'gallery',
			href: '/workspace/images?tab=gallery',
			label: '图库',
			title: '图库：对话和生图工作台画过的图',
			match: ['/workspace/images'],
			show: images
		},
		{
			key: 'videos',
			href: '/workspace/videos?tab=library',
			label: '视频库',
			title: '视频库：Hermes 和 runner 做过的视频',
			match: ['/workspace/videos'],
			show: true
		},
		{
			key: 'assistants',
			href: admin || perms.models ? '/workspace/models' : '/workspace/assistants',
			label: '助手',
			title: '助手：我的助手和内置模板，精答、讨论、协作都从这里挑',
			match: ['/workspace/models', '/workspace/assistants'],
			show: admin || perms.models || perms.knowledge || perms.prompts || perms.tools
		},
		{
			key: 'prompts',
			href: '/workspace/prompts',
			label: '提示词',
			title: '提示词：输入框里用 / 调出的常用提示词',
			match: ['/workspace/prompts'],
			show: admin || perms.prompts
		},
		{
			key: 'schedules',
			href: '/workspace/schedules',
			label: '定时',
			title: '定时任务：Hermes 按时间自动去做的事',
			match: ['/workspace/schedules'],
			show: admin
		}
	]);
};

/** ⌘K: every page above, and the records of 精答 / 讨论 (asked for from the composer). */
export const paletteDestinations = (config: ConfigLike, user: UserLike): Destination[] => {
	const teams = teamsDestination(config);
	return [
		{
			key: 'answer',
			href: '/answer',
			label: '精答记录',
			title: '精答记录：问过的问题、挑中的助手和回答',
			match: ['/answer']
		},
		{
			key: 'discuss',
			href: '/discuss',
			label: '讨论记录',
			title: '讨论记录：讨论过的问题、各家发言和结论',
			match: ['/discuss']
		},
		...(teams ? [teams] : []),
		...libraryDestinations(config, user)
	];
};

export const isAt = (destination: Destination, path: string) =>
	destination.match.some((prefix) => path.startsWith(prefix));
