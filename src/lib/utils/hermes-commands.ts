import { dispatchLabel } from './hermes';

/**
 * Hermes' own slash commands, offered next to the user's prompts (提示词 picker and the "/"
 * menu) while the chat talks to Hermes. A message that starts with one goes to Hermes as typed
 * (backend utils/hermes_agent.py `_starts_with_command`), the same as in Telegram / QQ.
 * Most used first (Hermes sessions, the 60 days to 2026-12-07); /work is HaloWebUI's 协作台.
 */
export type HermesCommand = { command: string; label: string; hint: string };

const runner = (name: string, hint: string): HermesCommand => ({
	command: `/${name}`,
	label: dispatchLabel(name),
	hint
});

export const HERMES_COMMANDS: readonly HermesCommand[] = [
	runner('officlaude', '交给官方 Claude 在后台独占执行'),
	runner('codex', '交给 Codex 在后台独占执行'),
	runner('offiagy', '交给 AGY（Google 官方登录）在后台独占执行'),
	runner('reclaude', '交给 Claude Code（reclaude 拼车）在后台独占执行'),
	runner('cchclaude', '交给 Claude Code（自己的 cch 中转）在后台独占执行'),
	runner('anyclaude', '交给 Claude Code（anyrouter 免费，较慢）在后台独占执行'),
	runner('agy', '交给 AGY 在后台独占执行'),
	{
		command: '/work',
		label: '协作台工作流',
		hint: '规划→开发→审查→提交发布；可加 深度 / 快速 / 只读'
	},
	{ command: '/runs', label: '运行进度', hint: '查看后台任务进度（只读）' },
	{ command: '/ed', label: '剩余额度', hint: '官方 Claude、AGY、Codex 剩余额度（只读）' },
	{ command: '/server', label: '服务器体检', hint: '本机、VPS、代理线路与证书（只读）' }
];

/** The commands whose name or words contain `query` (a leading "/" is ignored). */
export const searchHermesCommands = (query: string): HermesCommand[] => {
	const q = query.trim().replace(/^\//, '').toLowerCase();
	if (!q) return [...HERMES_COMMANDS];
	return HERMES_COMMANDS.filter((item) =>
		[item.command, item.label, item.hint].some((text) => text.toLowerCase().includes(q))
	);
};

/**
 * The "/" menu while the message is only "/<query>": commands that complete what was typed.
 * One typed in full is left out, so Enter sends it instead of completing it again.
 */
export const completeHermesCommand = (query: string): HermesCommand[] => {
	const q = query.toLowerCase();
	return HERMES_COMMANDS.filter(
		(item) => item.command.slice(1).startsWith(q) && item.command.slice(1) !== q
	);
};

// "/codex …", "/ed": a command and its words on one line ("/root/x" is a path, not a command).
const LEADING_COMMAND_RE = /^\s*\/[A-Za-z][\w-]*(?=\s|$)/;
const SINGLE_LINE_COMMAND_RE = /^\/[A-Za-z][\w-]*(?:[ \t][^\n]*)?$/;

/**
 * The message after picking a prompt. A one-line command ("/officlaude", "/work 深度") goes in
 * front of what was typed on the same line, with a space, replacing a command already there:
 * Hermes reads "/officlaude 修一下登录" as the runner and its task. Any other prompt keeps going
 * on lines of its own above the text.
 */
export const insertPromptBody = (current: string | null | undefined, content: string): string => {
	const body = (content ?? '').replace(/\s+$/, '');
	const text = (current ?? '').trim();
	if (SINGLE_LINE_COMMAND_RE.test(body.trimStart())) {
		const rest = text.replace(LEADING_COMMAND_RE, '').trimStart();
		return `${body.trimStart()} ${rest}`;
	}
	return text ? `${body}\n${text}` : `${body}\n`;
};
