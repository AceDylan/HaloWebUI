// What to say when an account has no model to chat with. A new family member sees this before
// anything works, so it says what to do next instead of 「未找到结果」 or 「未选择模型」: an admin
// adds a model interface (设置 → 模型接口), anyone else asks the admin.

export const CONNECTIONS_SETTINGS_HREF = '/settings/connections';

type UserLike = { role?: string } | null | undefined;

/** The account has no usable model: the list was read and came back empty. */
export const hasNoModels = (
	models: readonly unknown[] | null | undefined,
	status: string | null | undefined
): boolean => status === 'ready' && (models ?? []).length === 0;

/** One line on what to do about it, for this account. */
export const noModelsMessage = (user: UserLike): string =>
	user?.role === 'admin'
		? '还没有可用的模型：到「设置 → 模型接口」添加一个接口'
		: '还没有可用的模型：请联系管理员开通';
