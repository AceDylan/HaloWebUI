import { describeNotice, parseHermesRunNotice } from './hermes';
import { getOverviewPreview } from './overview-preview';

export type ExcerptSource = { chatId: string; messageId: string };
export type Excerpt = ExcerptSource & { title: string; content: string };
type Entry = {
	role: string;
	parentId?: string | null;
	content?: unknown;
	done?: boolean;
	hermes_notice?: unknown;
};
type DirectoryRow = {
	id: string;
	role: string;
	body: string;
	text: string;
	selectable: boolean;
	/** A background task's report: how it ended ("✅ 官方 Claude 已完成 · 21 分钟"). */
	report?: string;
	/** What a report says first, without its header lines and markup. */
	preview?: string;
};
export type DirectoryHistory = { currentId: string | null; messages: Record<string, Entry> };

export function excerptText(content: unknown, role: string): string {
	const raw = Array.isArray(content)
		? content
				.filter((part) => (!part?.type || part.type === 'text') && typeof part?.text === 'string')
				.map((part) => part.text)
				.join('\n')
		: typeof content === 'string'
			? content
			: '';
	// Preserve indentation, links and code fences. An unfinished internal block can
	// already be present while the model is streaming. Never copy it or inline image data.
	const text =
		role === 'assistant'
			? raw
					.replace(
						/<details\b(?=[^>]*\btype\s*=\s*["']?(?:reasoning|code_interpreter|tool_calls)\b)[^>]*>[\s\S]*?(?:<\/details\s*>|$)/gi,
						''
					)
					.replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
			: raw;
	return text.replace(/data:image\/[\w.+-]+;base64,[a-z0-9+/=]+/gi, '[图片数据已省略]');
}

// Walk only the current branch. Never pull in a sibling answer or an internal message.
// A completion notice is stored as a user message nobody typed: it is no question of its own,
// it names the report under it, so a chat of many rounds reads 提问 → 报告 → 提问 → 报告.
export function directoryRows(history: DirectoryHistory): DirectoryRow[] {
	const seen = new Set<string>();
	const rows: DirectoryRow[] = [];
	let id = history.currentId;
	let below: string | null = null;
	while (id && !seen.has(id)) {
		seen.add(id);
		const message: Entry = history.messages[id];
		if (!message) break;
		const { role, content } = message;
		const notice = parseHermesRunNotice(message);
		if (notice) {
			const last = rows[rows.length - 1];
			const reply = last?.id === below && last.role === 'assistant' ? last : null;
			const raw = reply ? history.messages[reply.id].content : undefined;
			const report = describeNotice(notice, content, raw);
			if (reply) Object.assign(reply, { report, preview: getOverviewPreview(raw).text });
			else rows.push({ id, role, body: '', text: report, selectable: false, report, preview: '' });
		} else if (role === 'user' || role === 'assistant') {
			const body = excerptText(content, role);
			const text = body.replace(/\s+/g, ' ').trim();
			if (text || role === 'user') {
				rows.push({
					id,
					role,
					body,
					text: text || '附件提问',
					selectable: !!text && (role === 'user' || message.done !== false)
				});
			}
		}
		below = id;
		id = message.parentId ?? null;
	}
	return rows.reverse();
}

export function selectedExcerpt(
	rows: ReturnType<typeof directoryRows>,
	selection: Set<string>,
	chatId: string,
	title: string
): Excerpt | null {
	const items = rows.filter((row) => row.selectable && selection.has(row.id));
	if (!items.length || items.length !== selection.size) return null;
	return {
		chatId,
		messageId: items[0].id,
		title: title || '对话摘录',
		content:
			items.length === 1
				? items[0].body
				: items
						.map((row) => (row.role === 'user' ? '## 提问' : '## 回复') + '\n\n' + row.body)
						.join('\n\n')
	};
}

export function markdownFileName(title: string) {
	const name = title
		.replace(/[\\/:*?"<>|\s]+/g, ' ')
		.trim()
		.replace(/^\.+|\.+$/g, '');
	return (Array.from(name).slice(0, 90).join('') || '摘录') + '.md';
}

export function noteSource(data: unknown): ExcerptSource | null {
	const source = (data as { excerpt?: ExcerptSource } | null)?.excerpt;
	const valid = (id: unknown) => typeof id === 'string' && /^[a-z0-9_-]{1,160}$/i.test(id);
	return source && valid(source.chatId) && valid(source.messageId) ? source : null;
}
