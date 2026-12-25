/**
 * Hermes' Telegram menu entries that also work in a HaloWebUI chat and have no control of their
 * own on the page, offered next to the user's prompts (提示词 picker and the "/" menu) while the
 * chat talks to Hermes. Not here: the runners (谁来执行 picks one), 精答 / 讨论 / 协作 / 自动 (方式),
 * and /new, /stop, /retry, /model, /approve, /steer… (the page's own buttons).
 * "/work [快速|深度] <需求>" starts a 协作台 team on the /work workflow in the backend
 * (agent_team_dispatch.work_command, the words of Telegram's /work); "只读" is a word of the goal.
 * /ed, /runs, /ideas and /server are answered at once by hermes' /v1/runs fast path, no model round.
 * `text` is what goes in the composer when it is not the command itself: /v1/runs does not
 * expand Telegram's message-type quick commands, so the page puts in their words.
 */
export type HermesCommand = { command: string; label: string; hint: string; text?: string };

export const HERMES_COMMANDS: readonly HermesCommand[] = [
	{ command: '/work 快速', label: '工作流 · 快速', hint: '快速精简流程，适合小改；后面写需求' },
	{ command: '/work 深度', label: '工作流 · 深度', hint: '多模型规划与审阅，适合大活；后面写需求' },
	{ command: '/work', label: '工作流', hint: '按 /work 策略：规划→开发→审阅→发布；后面写需求' },
	{
		command: '/work 只读',
		label: '工作流 · 只读',
		hint: '只分析给结论，不改代码不发布；后面写要看什么'
	},
	{
		command: '/runs',
		label: '运行进度',
		hint: '后台任务：在跑的、等我决定的、最近结束的，以及还没上线的项目（只读）'
	},
	{
		command: '/ideas',
		label: '留着的建议',
		hint: '没选、没做完的建议；后面可接「做 12 15」「不要 12」「恢复 12」'
	},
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
// "/work 深度 …": the command with its preset word, so picking another one does not stack them.
const LEADING_WORK_RE = /^\s*\/work[ \t\u3000]+(?:快速|深度|只读)(?=\s|$)/i;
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
		const rest = text.replace(LEADING_WORK_RE, '').replace(LEADING_COMMAND_RE, '').trimStart();
		return `${body.trimStart()} ${rest}`;
	}
	return text ? `${body}\n${text}` : `${body}\n`;
};
