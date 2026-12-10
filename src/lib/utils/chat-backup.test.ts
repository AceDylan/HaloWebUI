import { it, expect } from 'vitest';
import { inspectChatBackup } from './chat-backup';

const good = {
	title: 'Notes',
	history: { currentId: 'x', messages: { x: { id: 'x', role: 'user', content: 'keep me' } } }
};
it('refuses a different JSON export, all-invalid rows or zero entries', () => {
	for (const val of [[], { config: {} }, [{ a: 1 }], [{ chat: { title: 'not a conversation' } }]])
		expect(() => inspectChatBackup(val)).toThrow();
});
it('enumerates mixed invalid source rows by position, without sending them', () => {
	const r = inspectChatBackup([{}, { chat: good }, { title: 'Wrong' }]);
	expect(r.items).toHaveLength(1);
	expect(r.rejected).toEqual(['#1', '#3 Wrong']);
});
it('carries portable metadata and rejects malformed marks and unsupported formats', () => {
	const restore = {
		source_id: 'src',
		proof: 'sig',
		created_at: 9,
		updated_at: 11,
		archived: true,
		bookmarks: [{ message_id: 'x', created_at: 13 }]
	};
	const file = { format: 'halowebui.chat-backup', version: 1, chats: [{ chat: good, restore }] };
	expect(inspectChatBackup(file).items[0].restore).toEqual(restore);
	expect(() => inspectChatBackup({ ...file, version: 2 })).toThrow();
	expect(() =>
		inspectChatBackup({
			...file,
			chats: [
				{ chat: good, restore: { ...restore, bookmarks: [{ message_id: 'y', created_at: 10 }] } }
			]
		})
	).toThrow();
});
it('reads the previous native JSON array and external message-list forms', () => {
	const result = inspectChatBackup([
		{ chat: good, id: 'do-not-trust', archived: true, created_at: 12, updated_at: 45 },
		{ messages: [{ role: 'assistant', content: 'old' }] }
	]);
	expect(result.items).toHaveLength(2);
	expect(result.items[0].restore?.source_id).toBe('');
	expect(result.items[0].restore?.archived).toBe(true);
});
it('keeps a conversation that holds a leftover reply stub without a role', () => {
	const messages = { ...good.history.messages, y: { content: 'late', done: true } };
	const result = inspectChatBackup([{ chat: { ...good, history: { currentId: 'x', messages } } }]);
	expect(result.invalidCount).toBe(0);
	expect(() => inspectChatBackup([{ chat: { history: { messages: { y: { done: true } } } } }])).toThrow();
});
