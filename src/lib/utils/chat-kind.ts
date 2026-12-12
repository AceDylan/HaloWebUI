// What kind of work a chat in a list is (backend utils/chat_kinds.py), how it is marked, and
// where it opens: a 讨论台 discussion opens in 讨论台, everything else as a chat.
import { writable } from 'svelte/store';

export const CHAT_KIND_LABEL: Record<string, string> = {
	auto: '自动',
	auto_answer: '自动 · 精答',
	auto_discuss: '自动 · 讨论',
	auto_team: '自动 · 协作',
	discuss: '讨论',
	answer: '精答',
	team: '协作',
	image: '生图',
	video: '视频',
	answer_dispatch: '精答',
	discuss_dispatch: '讨论'
};

export const CHAT_KIND_TITLE: Record<string, string> = {
	auto: '自动：按问题选择处理方式',
	auto_answer: '自动 · 精答：按问题自动选了精答',
	auto_discuss: '自动 · 讨论：按问题自动选了讨论',
	auto_team: '自动 · 协作：按问题自动选了协作',
	answer: '精答：由挑选出的助手回答，可以接着追问',
	discuss: '讨论：几个模型讨论，主持人给结论',
	team: '协作：目标、团队进度和发回的结果',
	image: '生图：这个对话里生成过图片',
	video: '视频：视频工作台发起的对话，或交付过视频的对话',
	answer_dispatch: '精答：交给精答的对话，进度和回答会发回这里',
	discuss_dispatch: '讨论：交给讨论的对话，进度和结论会发回这里'
};

/**
 * Where an imported chat came from (backend chat_kinds.chat_origins: the Hermes session it was
 * imported from), marked in the lists next to the kind of work it is.
 */
export const CHAT_ORIGIN_LABEL: Record<string, string> = {
	telegram: 'TG',
	qqbot: 'QQ',
	cli: 'CLI'
};

export const CHAT_ORIGIN_TITLE: Record<string, string> = {
	telegram: '来自 Telegram：从 Hermes 的 Telegram 会话导入',
	qqbot: '来自 QQ：从 Hermes 的 QQ 会话导入',
	cli: '来自 CLI：从 Hermes 的命令行会话导入'
};

export const chatHref = (id: string, kind?: string | null) =>
	kind === 'discuss' ? `/discuss/${id}` : `/c/${id}`;

/**
 * The history's type filter (GET /api/v1/chats/?kind=). The server picks the chats by the marks
 * above (backend chat_kinds.KIND_GROUPS): 精答 = answer / answer_dispatch / auto_answer, 讨论 =
 * discuss / discuss_dispatch / auto_discuss, 协作 = team / auto_team, 生图 = image, 视频 = video.
 */
export type ChatListKind = 'answer' | 'discuss' | 'team' | 'image' | 'video';

/** The filter chips above the history, in order, with what an empty list says. */
export const CHAT_LIST_KINDS: { key: ChatListKind; label: string; empty: string }[] = [
	{
		key: 'answer',
		label: '精答',
		empty: '还没有精答对话。在输入框的「方式」里选精答就会出现在这里'
	},
	{
		key: 'discuss',
		label: '讨论',
		empty: '还没有讨论对话。在输入框的「方式」里选讨论就会出现在这里'
	},
	{
		key: 'team',
		label: '协作',
		empty: '还没有协作对话。在输入框的「方式」里选协作就会出现在这里'
	},
	{
		key: 'image',
		label: '生图',
		empty: '还没有生图对话。在对话里让模型画图就会出现在这里'
	},
	{
		key: 'video',
		label: '视频',
		empty: '还没有视频对话。在视频工作台做一个视频就会出现在这里'
	}
];

/**
 * The chip picked above the sidebar's history, null for 全部. Memory only: a reload shows
 * everything again. getChatList follows it unless told otherwise, so every refresh of the shared
 * list (a new chat, a rename, a delete) keeps the filter.
 */
export const chatListKind = writable<ChatListKind | null>(null);
