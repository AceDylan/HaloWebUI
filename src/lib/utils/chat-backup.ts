/** Inspect each row, never infer "chat" just because an arbitrary JSON value is an object. */
import { convertOpenAIChats } from '$lib/utils';

const obj = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === 'object' && !Array.isArray(v);
const stamp = (v: unknown) =>
	typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 253402300799;
// A real conversation can hold a leftover reply stub that never got a role; it must not cost the
// whole conversation. Keep in step with valid_chat in backend/open_webui/utils/chat_backup.py.
const areMessages = (rows: unknown[]) =>
	rows.every(obj) && rows.some((m) => typeof (m as Record<string, unknown>).role === 'string');
const validChat = (c: unknown) =>
	obj(c) &&
	(obj(c.history) && obj(c.history.messages)
		? !Object.keys(c.history.messages).length || areMessages(Object.values(c.history.messages))
		: Array.isArray(c.messages) && areMessages(c.messages));

export type ImportItem = {
	chat: Record<string, unknown>;
	meta: Record<string, unknown>;
	pinned: boolean;
	folder_id: string | null;
	assistant_id: string | null;
	title: string;
	restore?: Record<string, unknown>;
};
export function inspectChatBackup(raw: unknown) {
	const native = obj(raw) && raw.format === 'halowebui.chat-backup';
	if (native && raw.version !== 1)
		throw new Error('不支持此备份版本，请使用导出时的相同或更新版本。');
	const rows = native ? raw.chats : raw;
	if (!Array.isArray(rows)) throw new Error('请选择聊天记录 JSON，而非设置或数据库备份。');
	const items: ImportItem[] = [],
		rejected: string[] = [];
	let openai = false;
	for (const [i, original] of rows.entries()) {
		try {
			let row = original;
			if (!native && obj(row) && obj(row.mapping)) {
				row = convertOpenAIChats([row])[0];
				openai = true;
			}
			if (!obj(row)) throw 0;
			const c = obj(row.chat) ? row.chat : row;
			if (!validChat(c)) throw 0;
			const title = String(row.title ?? c.title ?? 'New Chat');
			let restore;
			if (native) {
				const r = row.restore;
				if (
					!obj(r) ||
					typeof r.source_id !== 'string' ||
					typeof r.proof !== 'string' ||
					!stamp(r.created_at) ||
					!stamp(r.updated_at) ||
					typeof r.archived !== 'boolean' ||
					!Array.isArray(r.bookmarks) ||
					!r.bookmarks.every(
						(b: unknown) =>
							obj(b) &&
							typeof b.message_id === 'string' &&
							stamp(b.created_at) &&
							obj(c.history) &&
							obj(c.history.messages) &&
							Object.prototype.hasOwnProperty.call(c.history.messages, b.message_id)
					)
				)
					throw 0;
				restore = r;
			} else if (obj(row.chat) && stamp(row.created_at) && stamp(row.updated_at)) {
				// Legacy native exports have no portable bookmarks or ownership proof.
				restore = {
					source_id: '',
					proof: '',
					created_at: row.created_at,
					updated_at: row.updated_at,
					archived: row.archived === true,
					bookmarks: []
				};
			}
			items.push({
				chat: c,
				meta: obj(row.meta) ? row.meta : {},
				pinned: row.pinned === true,
				folder_id: typeof row.folder_id === 'string' ? row.folder_id : null,
				assistant_id: typeof row.assistant_id === 'string' ? row.assistant_id : null,
				title,
				...(restore ? { restore } : {})
			});
		} catch {
			const name = obj(original)
				? (original.title ?? (obj(original.chat) ? original.chat.title : null))
				: null;
			rejected.push(`#${i + 1}${typeof name === 'string' ? ' ' + name.slice(0, 80) : ''}`);
		}
	}
	if (!items.length)
		throw new Error(
			`没有可识别的对话，现有数据未更改。${rejected.length ? ' 未通过：' + rejected.slice(0, 12).join('、') : ''}`
		);
	return {
		items,
		rejected,
		invalidCount: rejected.length,
		scope: (native && raw.scope === 'folder' ? 'folder' : 'account') as 'folder' | 'account',
		origin: (openai ? 'openai' : 'webui') as 'openai' | 'webui'
	};
}
