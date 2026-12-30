// The places the sidebar leads to besides the chat list, with who may see them: 协作 (its own
// page: teams run for a while and wait for approvals) and the library — the workbenches 精答 /
// 讨论 / 生图 / 视频, then what is kept for reuse (助手 / 提示词 / 定时). The composer's 方式
// still starts 精答, 讨论 and 协作 from a chat. The sidebar rows and ⌘K both list these, so a page
// added here shows up in both.
//
// /auto (自动分流工作台) has no entry of its own any more: the address still opens it, and records
// link there. 图库 / 视频库 are tabs inside the 生图 / 视频 workbenches.
//
// 协作 and 视频 are done by Hermes, which the server finds in the caller's own model list: a family
// member without a Hermes model would only meet an error there, so those entries follow the list.

import { isHermesAgentModel } from './hermes';

export type Destination = {
	key: string;
	href: string;
	label: string;
	title: string;
	/** The page is open when the path starts with one of these. */
	match: string[];
};

type UserLike = { role?: string; permissions?: any } | null | undefined;
type ConfigLike =
	| { features?: Record<string, any>; hermes_agent_model_ids?: string[] }
	| null
	| undefined;
/** The account's model list, or null while it is still loading. */
type ModelsLike = readonly Parameters<typeof isHermesAgentModel>[0][] | null | undefined;

/** The model list once it is known: a list on hand (even while it refreshes), or an empty one the
 *  server confirmed; null while the first load is still on its way or failed. */
export const knownModels = (models: ModelsLike, status: string | null | undefined): ModelsLike =>
	(models && models.length > 0) || status === 'ready' ? (models ?? []) : null;

/**
 * Whether 协作 and 视频 can work for this account: admins always (their page says how to add a
 * Hermes connection when there is none), others once their model list is in and holds a Hermes
 * model. Nothing is promised while the list is loading.
 */
export const canUseHermes = (config: ConfigLike, user: UserLike, models: ModelsLike): boolean =>
	user?.role === 'admin' ||
	(!!models &&
		models.some((model) => isHermesAgentModel(model, config?.hermes_agent_model_ids)));

const shown = (list: (Destination & { show: unknown })[]): Destination[] =>
	list.filter((d) => !!d.show).map(({ show: _show, ...d }) => d);

/** 协作 (协作台): next to 新对话, when agent teams are on and this account can reach Hermes. */
export const teamsDestination = (
	config: ConfigLike,
	user: UserLike,
	models: ModelsLike
): Destination | null =>
	config?.features?.enable_agent_teams && canUseHermes(config, user, models)
		? {
				key: 'teams',
				href: '/teams',
				label: '协作',
				title: '协作台：一支 AI 团队拆任务、并行完成，计划等你批准',
				match: ['/teams']
			}
		: null;

/** The library: the workbenches (精答 / 讨论 / 生图 / 视频 / 日志), then what is kept for reuse (助手 / 提示词 / 定时). */
export const libraryDestinations = (
	config: ConfigLike,
	user: UserLike,
	models: ModelsLike
): Destination[] => {
	const admin = user?.role === 'admin';
	const perms = user?.permissions?.workspace ?? {};
	const images =
		!!config?.features?.enable_image_generation &&
		(admin || !!user?.permissions?.features?.image_generation);
	return shown([
		{
			key: 'answer',
			href: '/answer',
			label: '精答',
			title: '精答：挑最合适的助手作答，精答记录也在这里',
			match: ['/answer'],
			show: true
		},
		{
			key: 'discuss',
			href: '/discuss',
			label: '讨论',
			title: '讨论台：几个模型轮流发言、给出结论，讨论记录也在这里',
			match: ['/discuss'],
			show: true
		},
		{
			key: 'studio',
			href: '/workspace/images?tab=workbench',
			label: '生图',
			title: '生图工作台：写提示词、加参考图出图，图库也在这里',
			match: ['/workspace/images'],
			show: images
		},
		{
			key: 'video',
			href: '/workspace/videos',
			label: '视频',
			title: '视频工作台：交给 Hermes 或 runner 做视频，视频库也在这里',
			match: ['/workspace/videos'],
			show: canUseHermes(config, user, models)
		},
		{
			// the page of the private notes (its 草稿 tab); the log itself is the owner's vault
			key: 'journal',
			href: '/workspace/notes',
			label: '日志',
			title: '日志：写今天的记录，用你的模型整理，存进笔记库；草稿和笔记也在这里',
			match: ['/workspace/notes'],
			show: admin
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
			title: '提示词：常用提示词、可带预设附件和执行方式，用 / 或底部按钮调出',
			match: ['/workspace/prompts'],
			show: admin || perms.prompts
		},
		{
			key: 'schedules',
			href: '/workspace/schedules',
			label: '定时',
			title: '定时任务：按时间自动去做的事',
			match: ['/workspace/schedules'],
			// members: their own 协作定时, so only where 协作 itself is open to them
			show: admin || (!!config?.features?.enable_agent_teams && canUseHermes(config, user, models))
		},
		{ key:'files', href:'/workspace/files', label:'文件', title:'文件：我的文件、小网页、项目与未发送草稿', match:['/workspace/files'], show:true },
		{
			key: 'toolbox',
			href: '/workspace/toolbox',
			label: '工具',
			title: '工具：链接要点、阅后即焚、图片压缩、拼长图、二维码等十几个小工具',
			match: ['/workspace/toolbox', '/workspace/links'],
			show: true
		}
	]);
};

/**
 * Pages that are kept but have no sidebar tile (笔记 / 知识库 / 技能 / 助手工具 / 函数): ⌘K (the sidebar's
 * 搜索 on a phone) finds them, so they are not reachable only by typing the address. Each follows
 * the same rule its page does (workspace-access.ts).
 */
export const toolboxDestinations = (user: UserLike): Destination[] => {
	const admin = user?.role === 'admin';
	const perms = user?.permissions?.workspace ?? {};
	return shown([
		{
			key: 'notes',
			href: '/workspace/notes',
			label: '笔记',
			title: '笔记：随手记下的内容，可以带进对话',
			match: ['/workspace/notes'],
			show: !!user && !admin // an admin's is 日志, in the library
		},
		{
			key: 'knowledge',
			href: '/workspace/knowledge',
			label: '知识库',
			title: '知识库：上传资料，让助手按资料回答',
			match: ['/workspace/knowledge'],
			show: admin || perms.knowledge
		},
		{
			key: 'skills',
			href: '/workspace/skills',
			label: '技能',
			title: '技能：给助手加上做某类事的步骤和方法',
			match: ['/workspace/skills'],
			show: !!user
		},
		{
			key: 'tools',
			href: '/workspace/tools',
			label: '助手工具',
			title: '助手工具：助手可以调用的自定义工具',
			match: ['/workspace/tools'],
			show: admin || perms.tools
		},
		{
			key: 'functions',
			href: '/workspace/functions',
			label: '函数',
			title: '函数：服务器上的过滤器和动作（管理员）',
			match: ['/workspace/functions'],
			show: admin
		}
	]);
};

/** ⌘K: 协作, every page of the library, then the pages without a sidebar tile. */
export const paletteDestinations = (
	config: ConfigLike,
	user: UserLike,
	models: ModelsLike
): Destination[] => {
	const teams = teamsDestination(config, user, models);
	return [
		...(teams ? [teams] : []),
		...libraryDestinations(config, user, models),
		...toolboxDestinations(user)
	];
};

export const isAt = (destination: Destination, path: string) =>
	destination.match.some((prefix) => path.startsWith(prefix));
