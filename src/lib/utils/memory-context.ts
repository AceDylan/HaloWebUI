// 记忆 → the "User Context" part of the system message (Chat.svelte, every message while 记忆 is on).
// The server (/memories/query, utils/memory_index.memories_for_chat) answers with the owner's
// Hermes 画像 (metadata.source "profile"), the pinned memories (metadata.pinned) and the ones
// closest to the question. The 全局系统提示词 comes before this block and wins any conflict.

type MemoryQueryResult = {
	documents?: unknown[][];
	metadatas?: (Record<string, unknown> | null | undefined)[][];
} | null;

const day = (seconds: unknown) =>
	typeof seconds === 'number' && seconds > 0
		? new Date(seconds * 1000).toISOString().split('T')[0]
		: null;

export const PROFILE_HEADING = '关于用户（Hermes 画像，Telegram / QQ / 网页共用）：';
export const MEMORY_HEADING = '用户的记忆（标「置顶」的要一直遵守）：';
export const CONTEXT_NOTE =
	'以上是背景资料，按需参考，不要主动复述。和系统提示里的明确要求冲突时以系统提示为准；置顶记忆优先于画像。';

export const formatMemoryContext = (res: MemoryQueryResult): string | null => {
	const documents = res?.documents?.[0] ?? [];
	const metadatas = res?.metadatas?.[0] ?? [];
	const profile: string[] = [];
	const memories: string[] = [];

	documents.forEach((doc, index) => {
		const text = typeof doc === 'string' ? doc.trim() : '';
		if (!text) return;
		const meta = metadatas[index] ?? {};
		if (meta?.source === 'profile') {
			profile.push(`- ${text}`);
			return;
		}
		const tag = meta?.pinned ? '置顶' : day(meta?.created_at);
		memories.push(`${memories.length + 1}.${tag ? ` [${tag}]` : ''} ${text}`);
	});

	if (profile.length === 0 && memories.length === 0) return null;
	return [
		profile.length ? `${PROFILE_HEADING}\n${profile.join('\n')}` : '',
		memories.length ? `${MEMORY_HEADING}\n${memories.join('\n')}` : '',
		CONTEXT_NOTE
	]
		.filter(Boolean)
		.join('\n\n');
};
