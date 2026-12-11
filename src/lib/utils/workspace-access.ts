// Which /workspace pages a non-admin account may open, and what to tell them when they can't.
// The layout used to send them home without a word: a link to 助手 from 精答, a bookmark, or a
// shared URL just landed on the home page.

type UserLike =
	| {
			role?: string | null;
			permissions?: {
				workspace?: Record<string, boolean | undefined>;
				features?: Record<string, boolean | undefined>;
			} | null;
	  }
	| null
	| undefined;

/** The page's name to put in the notice, or null when the account may open it. */
export const deniedWorkspacePage = (pathname: string, user: UserLike): string | null => {
	if (!user || user.role === 'admin') return null;
	const ws = user.permissions?.workspace ?? {};
	const features = user.permissions?.features ?? {};
	const under = (segment: string) => pathname.startsWith(`/workspace/${segment}`);

	if (under('models') && !ws.models) return '助手管理';
	if (under('knowledge') && !ws.knowledge) return '知识库';
	if (under('prompts') && !ws.prompts) return '提示词';
	if (under('tools') && !ws.tools) return '工具';
	if (under('functions')) return '函数';
	if (under('schedules')) return '定时任务';
	if (under('images') && !features.image_generation) return '生图';
	return null;
};

export const deniedWorkspaceMessage = (name: string) =>
	`你的账号还不能使用「${name}」，需要的话请找管理员开通。`;
