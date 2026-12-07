/**
 * Hermes' Telegram menu entries that also work in a HaloWebUI chat and have no control of their
 * own on the page, offered next to the user's prompts (提示词 picker and the "/" menu) while the
 * chat talks to Hermes. Not here: the runners (谁来执行 picks one), 精答 / 讨论 / 协作 / 自动 and
 * /work (方式; 协作 turns into /work when the goal changes a repo), and /new, /stop, /retry,
 * /model, /approve, /steer… (the page's own buttons). /ed, /runs and /server are answered at once
 * by hermes' /v1/runs fast path (gateway/platforms/api_server_runs.py), no model round.
 * `text` is what goes in the composer when it is not the command itself: /v1/runs does not
 * expand Telegram's message-type quick commands, so the page puts in their words.
 */
export type HermesCommand = { command: string; label: string; hint: string; text?: string };

export const HERMES_COMMANDS: readonly HermesCommand[] = [
	{ command: '/runs', label: '运行进度', hint: '各执行者的后台任务：在跑的和最近结束的（只读）' },
	{ command: '/ed', label: '剩余额度', hint: '官方 Claude、AGY、Codex 剩余额度（只读）' },
	{ command: '/server', label: '服务器体检', hint: '本机、VPS、代理线路与证书（只读）' },
	{
		command: '/world-image',
		label: '当前结论生图',
		hint: '把这段对话的结论画成手绘信息图；冒号后可补充要求',
		text: '把当前结论生成图片：'
	}
];

/** What picking `item` puts in the composer: its words, or the command itself. */
export const hermesCommandText = (item: HermesCommand): string => item.text ?? item.command;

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
