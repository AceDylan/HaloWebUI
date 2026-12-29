/**
 * The questions a runner's report ends on (its QUESTION: block), as choices to tap:
 *
 *     QUESTION:
 *     1. 旧配置怎么处理？
 *        - A. 保留（推荐）：随时能退回
 *        - B. 清理：省 200 MB，不能恢复
 *     2. 应用到哪些项目？（可多选）
 *        - A. Hub
 *
 * Same rules and same words sent as Hermes gateway/runner_questions.py (parse, answer_text), which
 * Telegram's and QQ's buttons use: change both together. Older reports wrote it more freely and
 * are read when the choices are plain to see; anything else gives [] and is answered by typing.
 */
export type RunQuestionOption = { key: string; title: string; detail: string; on: boolean };
export type RunQuestion = {
	n: number;
	text: string;
	multi: boolean;
	/** Empty: to be answered in words. */
	options: RunQuestionOption[];
};

const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 9;
const QUESTION_CHARS = 60;
const OPTION_CHARS = 200;
const ANSWER_HEAD = '回答你的问题：';
const RELEASE = '按发布流程做';

const START_RE = /^\s*(?:\*\*)?QUESTION(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.*)$/;
const STOP_RE =
	/^\s*(?:(?:\*\*)?RESULT(?:\*\*)?\s*[:：]|-{3,}\s*$|MEDIA:|#{1,6}\s|(?:\*\*)?\s*(?:建议清单|使用说明)\s*[:：]?\s*(?:\*\*)?\s*[:：]?\s*$)/;
const FENCE_RE = /^\s*(?:```|~~~)/;
const MARKS_RE = /\*\*|__|`/g;
const LETTER_RE =
	/^\s*(?:[-*•]\s+)?(\d{0,2}[A-H])\s*(?:[（(]([^（）()]*)[)）])?\s*[.．、:：)）]\s*(\S.*)$/;
const NUMBER_RE = /^(\s*)(\d{1,2})[.．、)）]\s*(\S.*)$/;
const REPLY_RE = /(?:回复|回答|回一句|回我|回|发)\s*「([^「」]{1,20})」/;
// What makes a numbered list the choices of the sentence before it, not steps or rules.
const ASKS_RE = /[？?]|哪|怎么|如何|还是|选/;
// Only explicit positive marks can preselect an answer. Preserve warnings like 暂不推荐.
const RECOMMENDED_RE = /\s*[（(]\s*(?:我|我们|当前|目前|优先|最|更|强烈|个人)?推荐(?:这个|此项|方案)?\s*[)）]/g;
const MULTI_MARK_RE = /\s*[（(](?:可以?)?多选[)）]/g;
// Not the colon of a URL or a time.
const TITLE_END_RE = /\s*(?:：|:(?!\/\/|\d)|——|。(?=.))\s*/;

const clip = (text: string, limit: number) => {
	const line = text.trim().split(/\s+/).join(' ');
	return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
};

const option = (key: string, said: string, mark = ''): RunQuestionOption => {
	const words = said.replace(RECOMMENDED_RE, '').trim();
	const end = TITLE_END_RE.exec(words);
	const title = end ? words.slice(0, end.index) : words;
	return {
		key,
		title: (title || words).replace(/[。；;]+$/, ''),
		detail: end && title ? words.slice(end.index + end[0].length) : '',
		on: words !== said.trim() || `（${mark}）`.replace(RECOMMENDED_RE, '') === ''
	};
};

const question = (n: number, text: string): RunQuestion => ({ n, text, multi: false, options: [] });

/** The lines of the last QUESTION block, unformatted; null when the report has none. */
const blockLines = (text: string): string[] | null => {
	let found: string[] | null = null;
	let fenced = false;
	let open = false;
	for (const line of text.split(/\r\n|\n|\r/)) {
		if (FENCE_RE.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) continue;
		const start = START_RE.exec(line);
		if (start) {
			found = [start[1]];
			open = true;
		} else if (open && STOP_RE.test(line)) open = false;
		else if (open) found?.push(line);
	}
	return found && found.map((line) => line.replace(MARKS_RE, ''));
};

export const parseRunQuestions = (text: string | null | undefined): RunQuestion[] => {
	const lines = blockLines(text ?? '');
	if (!lines) return [];
	const head: string[] = []; // what is said before the first item
	let questions: RunQuestion[] = [];
	const loose: RunQuestion[] = []; // numbered lines a paragraph followed: said about the head
	let current: RunQuestion | null = null;
	for (const line of lines) {
		if (!line.trim()) continue;
		const letter = LETTER_RE.exec(line);
		const number = NUMBER_RE.exec(line);
		if (letter) {
			if (!current) {
				current = question(questions.length + 1, head.join(' '));
				questions.push(current);
			}
			current.options.push(option(letter[1], letter[3], letter[2]));
		} else if (number && number[1].length < 3) {
			current = question(Number(number[2]), number[3].trim());
			questions.push(current);
		} else if (/^[ \t]/.test(line) && current) {
			if (!current.options.length) current.text += ` ${line.trim()}`;
		} else if (!current) {
			head.push(line.trim());
		} else if (!current.options.length) {
			loose.push(...questions.filter((item) => !item.options.length));
			questions = questions.filter((item) => item.options.length);
			current = null;
		}
		// A paragraph after the options says more about them; nothing to tap in it.
	}
	if (!questions.some((item) => item.options.length)) {
		questions = [...loose, ...questions];
		const asked = questions.filter((item) => /[？?]/.test(item.text)).length;
		const whole = question(1, head.join(' '));
		if (!questions.length || REPLY_RE.test(whole.text)) questions = [whole];
		else if (questions.length > 1 && asked * 2 < questions.length) {
			whole.options = questions.map((item) => option(String(item.n), item.text));
			questions = ASKS_RE.test(whole.text) ? [whole] : [];
		}
	}
	for (const item of questions) {
		if (!item.options.length) {
			const replies = new Set(
				[...item.text.matchAll(new RegExp(REPLY_RE, 'g'))].map((match) => match[1])
			);
			item.options = [...replies].map((reply) => ({
				key: '',
				title: reply,
				detail: '',
				on: replies.size === 1
			}));
		}
		item.multi = item.text.includes('多选');
		item.text = item.text.replace(MULTI_MARK_RE, '').trim();
		if (!item.multi) {
			const first = item.options.findIndex((choice) => choice.on);
			item.options.forEach((choice, index) => (choice.on = index === first));
		}
	}
	const keys = questions.flatMap((item) =>
		item.options.map((choice) => `${item.n} ${choice.key || choice.title}`)
	);
	return !keys.length ||
		questions.length > MAX_QUESTIONS ||
		new Set(questions.map((item) => item.n)).size !== questions.length ||
		new Set(keys).size !== keys.length ||
		questions.some((item) => item.options.length > MAX_OPTIONS || !item.text)
		? []
		: questions;
};

const INLINE_RE = /(^|[\s；;，,、。？?：:])([A-H])[.．、:：)）]\s*/g;
const INLINE_CHARS = 40;

/** One question written in a line, 「写哪个？A. 春天 B. 冬天（推荐）。选好再写」, with its options on lines of
 * their own; anything else as it is. Same as the plugin's asks.py `spread`: change both. */
const spreadOptions = (text: string): string => {
	const marks = [...text.matchAll(INLINE_RE)].map((mark) => ({
		letter: mark[2],
		start: mark.index + mark[1].length,
		end: mark.index + mark[0].length
	}));
	const head = marks.length ? text.slice(0, marks[0].start).trim() : '';
	const letters = marks.map((mark) => mark.letter).join('');
	if (marks.length < 2 || !head || !'ABCDEFGH'.startsWith(letters)) return text;
	const options = marks.map((mark, index) => {
		const words = text.slice(mark.end, marks[index + 1]?.start);
		return (index < marks.length - 1 ? words : words.split(/[。\n]/)[0]).replace(/[\s；;，,、。]+$/, '');
	});
	return options.every((words) => words && words.length <= INLINE_CHARS)
		? [head, ...options.map((words, index) => `- ${letters[index]}. ${words}`)].join('\n')
		: text;
};

/** What a team member asked (协作台): a runner's QUESTION block, or a member's own words written the
 * same way. [] when nothing in it can be tapped: it is answered by typing. */
export const parseMemberQuestions = (text: string | null | undefined): RunQuestion[] => {
	const asked = (text ?? '').trim();
	if (!asked) return [];
	const found = parseRunQuestions(/QUESTION/.test(asked) ? asked : `QUESTION:\n${asked}`);
	if (found.some((item) => item.options.length > 1)) return found;
	const spread = parseRunQuestions(`QUESTION:\n${spreadOptions(asked.replace(/^\s*QUESTION\s*[:：]/, '').trim())}`);
	return spread.length ? spread : found;
};

/** The recommended options of each question, by index. */
export const recommendedPicks = (questions: readonly RunQuestion[]): number[][] =>
	questions.map((item) => item.options.flatMap((choice, index) => (choice.on ? [index] : [])));

const said = (choice: RunQuestionOption) =>
	choice.key
		? `${choice.key}. ${clip(choice.title + (choice.detail && `：${choice.detail}`), OPTION_CHARS)}`
		: choice.title;

/**
 * What the choices say to the run. `own`: the user's own words per question, instead of or besides
 * a choice. One question answered with a reply the report spelled out is that reply.
 */
export const answerQuestionsText = (
	questions: readonly RunQuestion[],
	picks: readonly (readonly number[])[],
	{
		release = false,
		own = [],
		note = ''
	}: { release?: boolean; own?: readonly string[]; note?: string } = {}
): string => {
	const added = note.trim() ? `\n补充要求：${note.trim()}` : '';
	const only =
		questions.length === 1 && picks[0].length === 1 ? questions[0].options[picks[0][0]] : null;
	if (only && !only.key) {
		return (
			[only.title, (own[0] ?? '').trim()].filter(Boolean).join('\n') +
			added +
			(release && !only.title.includes(RELEASE) ? `\n${RELEASE}。` : '')
		);
	}
	const lines = questions.map((item, index) => {
		const mine = (own[index] ?? '').trim();
		const words = [
			...picks[index].map((pick) => said(item.options[pick])),
			...(mine ? [mine] : [])
		];
		return `${item.n}. ${clip(item.text, QUESTION_CHARS)}\n   → ${words.join('；')}`;
	});
	return [ANSWER_HEAD, ...lines].join('\n') + added + (release ? `\n${RELEASE}。` : '');
};
