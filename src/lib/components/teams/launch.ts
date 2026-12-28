import type { Team, TeamVaultMode, TeamWorkflow, WorkPreset } from '$lib/apis/teams';

/** How the next team starts: the settings the page folds into one line, and which of them it remembers. */
export type DeliveryPolicy = 'analysis' | 'manual' | 'auto';
export type LaunchChoice = {
	workflow: TeamWorkflow;
	workPreset: WorkPreset;
	deliveryPolicy: DeliveryPolicy;
	leadModel: string;
};

export const LAUNCH_DEFAULT: LaunchChoice = { workflow: 'auto', workPreset: '', deliveryPolicy: 'auto', leadModel: '' };

const PRESET_LABEL: Record<string, string> = { '': '默认', deep: '深度多模型', fast: '快速精简' };
const DELIVERY_LABEL: Record<DeliveryPolicy, string> = {
	analysis: '只分析，不改代码',
	manual: '改完等我发布',
	auto: '有改动自动发布'
};

/** The one line: the flow, where, what happens with changes, whether it waits; then only what is not usual. */
export const launchSummary = (s: {
	workflow: TeamWorkflow;
	workPreset: WorkPreset;
	deliveryPolicy: DeliveryPolicy;
	autoStart: boolean;
	/** "" = the project the goal names, "none" = a fresh directory, else its name. */
	project: string;
	/** 跨项目协作: how many repositories are picked (null = a single place). */
	repos?: number | null;
	autoRelease?: boolean;
	leadModel?: string;
	vaultMode?: TeamVaultMode;
	engines?: string[];
}): string[] => {
	const many = s.repos !== null && s.repos !== undefined;
	return [
		s.workflow === 'work' ? `工作流 · ${PRESET_LABEL[s.workPreset] ?? '默认'}` : '自由协作',
		many ? (s.repos ? `${s.repos} 个仓库` : '多个仓库') : s.project === 'none' ? '新目录' : s.project || '自动识别项目',
		many ? (s.autoRelease ? '验收通过自动发布' : '验收后等我发布') : DELIVERY_LABEL[s.deliveryPolicy],
		...(many ? [] : [s.workflow === 'work' || s.autoStart ? '直接开始' : '计划先等我批准']),
		...(s.leadModel ? [`负责人 ${s.leadModel}`] : []),
		...(s.vaultMode === 'off' ? ['不用笔记库'] : s.vaultMode === 'reference' ? ['只引用笔记'] : []),
		...(s.engines?.length ? [`指定 ${s.engines.join('、')}`] : [])
	];
};

// Remembered per account on this device: how it is done and delivered. Where it works, 笔记库 and a named
// engine belong to one job, so they start afresh (and the line says so when they are set).
const keyOf = (userId?: string) => `halo.teams.launch:${userId || 'me'}`;

export const readLaunch = (storage: Pick<Storage, 'getItem'> | null, userId?: string): LaunchChoice => {
	try {
		const raw = JSON.parse(storage?.getItem(keyOf(userId)) ?? '{}') ?? {};
		const deliveryPolicy: DeliveryPolicy = ['analysis', 'manual', 'auto'].includes(raw.deliveryPolicy) ? raw.deliveryPolicy : 'auto';
		// 仅分析 has no /work flow
		const workflow: TeamWorkflow = raw.workflow === 'work' && deliveryPolicy !== 'analysis' ? 'work' : 'auto';
		return {
			workflow,
			workPreset: workflow === 'work' && ['deep', 'fast'].includes(raw.workPreset) ? raw.workPreset : '',
			deliveryPolicy,
			leadModel: typeof raw.leadModel === 'string' ? raw.leadModel.slice(0, 120) : ''
		};
	} catch {
		return { ...LAUNCH_DEFAULT };
	}
};

export const saveLaunch = (storage: Pick<Storage, 'setItem'> | null, choice: LaunchChoice, userId?: string) => {
	try {
		storage?.setItem(keyOf(userId), JSON.stringify(choice));
	} catch {
		// storage unavailable: the choice holds for this page only
	}
};

export type Starter = {
	icon: 'research' | 'build' | 'review' | 'doc';
	title: string;
	desc: string;
	text: string;
	/** Where it works (a repository of the user's). */
	project?: string;
	/** A goal the user sent before: fills the box the way 「再来一次」 does. */
	team?: Team;
};

const GENERIC: Starter[] = [
	{
		icon: 'research',
		title: '调研对比',
		desc: '几路分头查，写成带推荐的报告，再核对出处',
		text: '调研 3 个主流的开源看板工具，对比功能、活跃度、部署难度和上手成本，写一份带推荐结论的报告；最后由评审成员核对事实和出处。'
	},
	{
		icon: 'doc',
		title: '方案撰写',
		desc: '先写初稿和架构图，评审挑错后修订',
		text: '为「团队知识库」写一份技术方案：背景与目标、架构图（Mermaid）、数据模型、里程碑和风险；写完由评审成员挑错并修订。'
	},
	{
		icon: 'build',
		title: '做个小工具',
		desc: '写核心逻辑和测试，再配一个页面和说明',
		text: '在工作目录实现一个命令行待办工具：后端成员写核心逻辑和单元测试并跑通，前端成员做一个单文件网页界面，最后写 README 说明用法和测试结果。'
	}
];
const MAX = 4;
const goalOf = (team: Team) => (team.goal ?? '').split('\n\n')[0].replace(/\s+/g, ' ').trim();

/**
 * 快速开始, from the user's own work: what they send most (the newest of a kind; not what a schedule or
 * another team started), then the repositories they work in most. The general ones fill what is left.
 */
export const startersFrom = (teams: Team[], projects: { path: string; name: string }[]): Starter[] => {
	const kinds = new Map<string, { team: Team; times: number }>();
	const used = new Map<string, number>();
	for (const team of teams) {
		if (team.project?.path) used.set(team.project.path, (used.get(team.project.path) ?? 0) + 1);
		const goal = goalOf(team);
		if (!goal || goal.length > 400 || team.scheduled || team.group || team.phase !== 'completed') continue;
		const kind = kinds.get(goal);
		if (kind) kind.times += 1;
		else kinds.set(goal, { team, times: 1 }); // the list is newest first
	}
	const mine: Starter[] = [...kinds.values()]
		.sort((a, b) => b.times - a.times)
		.slice(0, 2)
		.map(({ team, times }) => ({
			icon: team.project ? 'build' : 'research',
			title: team.title,
			desc: times > 1 ? `派过 ${times} 次，填进来可以改` : '最近派过，填进来可以改',
			text: team.goal,
			team
		}));
	const mostUsed = [...projects].sort((a, b) => (used.get(b.path) ?? 0) - (used.get(a.path) ?? 0));
	const repos: Starter[] = mostUsed.slice(0, 2).map((p, i) =>
		i === 0
			? {
					icon: 'review',
					title: `检查 ${p.name} 最近的改动`,
					desc: '正确性、性能、安全三路看，先不改代码',
					text: `检查 ${p.name} 最近的改动：从正确性、性能和安全三个角度找会影响使用的问题，按严重程度列出来并给出怎么改。先不改代码。`,
					project: p.path
				}
			: {
					icon: 'doc',
					title: `补齐 ${p.name} 的说明`,
					desc: '对照现在的代码，改过时的、补缺的',
					text: `对照 ${p.name} 现在的代码，把 README 和文档里过时的地方改对、缺的补上。只改文档，不动功能。`,
					project: p.path
				}
	);
	return [...mine, ...repos, ...GENERIC].slice(0, MAX);
};
