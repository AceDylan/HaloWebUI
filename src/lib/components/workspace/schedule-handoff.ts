// 「接着聊」 on a scheduled task's output: a new Hermes chat whose message box already holds the
// output, quoted, under the task's name — for the person to add a question and send. The
// chat takes it through the handoff entry (utils/handoff.ts), which keeps HANDOFF_TEXT_MAX
// characters, so a long output is cut here, at a line, and says so.

import { HANDOFF_TEXT_MAX } from '$lib/utils/handoff';

export const SCHEDULE_QUOTE_MAX = 6000;

const quote = (text: string) =>
	text
		.split('\n')
		.map((line) => (line.trim() ? `> ${line}` : '>'))
		.join('\n');

/** Cut at the last line break in the second half of `max` characters, else at `max`. */
const cutAtLine = (text: string, max: number) => {
	if (text.length <= max) return text;
	const head = text.slice(0, max);
	const nl = head.lastIndexOf('\n');
	return nl > max / 2 ? head.slice(0, nl) : head;
};

export const scheduleOutputDraft = ({
	task,
	when,
	content,
	truncated = false
}: {
	task: string;
	/** "12 月 1 日 08:00": when the output was written. */
	when: string;
	content: string;
	/** The server sent only the start of the file. */
	truncated?: boolean;
}): string => {
	const name = task.trim() || '定时任务';
	const header = `关于定时任务「${name}」${when ? `（${when}）` : ''}的这份产出：`;
	const body = content.replace(/\r\n?/g, '\n').trim();
	let text = cutAtLine(body, SCHEDULE_QUOTE_MAX);
	// Quoting adds "> " to every line: keep header, quote and note within what a handoff keeps
	// (the note is at most ~40 characters).
	const room = HANDOFF_TEXT_MAX - header.length - 64;
	let quoted = quote(text);
	while (quoted.length > room && text.length > 0) {
		text = cutAtLine(text, Math.floor(text.length * 0.9));
		quoted = quote(text);
	}
	const note =
		text.length < body.length
			? `（产出较长，这里只引用了前 ${text.length} 字，共 ${body.length} 字）`
			: truncated
				? '（这份产出太长，服务器只给了前一部分）'
				: '';
	return [header, body ? quoted : '（这份产出是空的）', note].filter(Boolean).join('\n\n');
};
