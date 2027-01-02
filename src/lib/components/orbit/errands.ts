/** 真事卡: the small things of HaloWebUI that wait for a word of one's own, handed out between two
 * rounds of a game. Each is settled by the same call its own page makes; what has to be read in full
 * (a command to approve, a film) is only led to. Nothing is done without a press, and what cannot
 * be taken back asks once more. */
import { get, writable } from 'svelte/store';
import { addBookmark, getBookmarks, removeBookmark } from '$lib/apis/bookmarks';
import { archiveChatById, getArchivedChatCount, getArchivedChatList, getChatList, updateChatFolderIdById } from '$lib/apis/chats';
import { getDiscussionLookBack, noteDiscussionOutcome, type DiscussOutcome } from '$lib/apis/discussions';
import { getFolders } from '$lib/apis/folders';
import { getTaskInbox, hermesJobAction, listHermesJobs, type HermesJob, type OrbitSave, type TaskInboxItem } from '$lib/apis/hermes';
import { getKeptCompares, keepComparePick, type KeptCompare } from '$lib/apis/image-studio';
import { addNewMemory, deleteMemoryById, getMemories, setMemoryPinned } from '$lib/apis/memories';
import { deleteNoteById, getNotes } from '$lib/apis/notes';
import { removeWork, saved } from '$lib/apis/personal';
import { getVideoPage } from '$lib/apis/video-studio';
import { OUTCOME_LABEL } from '$lib/components/discuss/model';
import { scheduleOutcomes } from '$lib/components/workspace/schedule-outcomes';
import type { RunQuestion } from '$lib/utils/run-questions';
import { deliverText } from '$lib/utils/schedule-text';
import { clearSuggestionDraft } from '$lib/utils/suggestion-drafts';
import { taskAskKey, taskHref } from '$lib/utils/task-asks';
import { blindEnded, blindOrder, endBlind, keepPick, nameOfModel } from './blind';
import { suggestFolderForChat } from './chat-sort';
import { handToHermes } from './hand';
import { agedMemories, agoText, countSorted, MAX_PINNED, noteStill, stillAt, type MemoryLike } from './memory-sort';
import { ERRAND_COINS, leftToday, marked, markOf, takePerk } from './perk';
import type { WaitingKind } from './orbit';
import { portAsksOf, type PortAskItem } from './port-asks';
import { noteRescue, rescuing } from './rescue';
import { add, addToday, change, closeSave, earn, num, openSave, save, today } from './save';

export type ErrandKind = 'ask' | 'cron' | 'outcome' | 'compare' | 'film' | 'sort' | 'memory' | 'draft' | 'bookmark' | 'archive' | 'note';
export interface ErrandOption {
	id: string;
	label: string;
	tone?: 'gold' | 'mint' | 'sky' | 'coral';
	/** asked once more in these words before it is done */
	confirm?: string;
}
export interface ErrandDone {
	said: string;
	undo?: () => Promise<unknown>;
	/** out of the port, to this page */
	go?: string;
}
export interface Errand {
	key: string;
	kind: ErrandKind;
	icon: string;
	/** what it is about */
	from: string;
	title: string;
	detail?: string;
	pictures?: { url: string; label: string }[];
	questions?: RunQuestion[];
	options: ErrandOption[];
	/** its own page, for who wants to read all of it first */
	href?: string;
	hrefText?: string;
	act: (option: string, text: string) => Promise<ErrandDone>;
}

export const ERRANDS_A_DAY = 12;
const MINUTES = 60_000;
const DAY = 86400_000;
const token = () => localStorage.token;
const clip = (text: string, most: number) => {
	const line = text.trim().replace(/\s+/g, ' ');
	return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};
/** seconds or milliseconds, as the sources have it */
const ms = (at: number) => (at > 1e11 ? at : at * 1000);

// ---- where they come from ----
const ONLY_LOOK = async (): Promise<ErrandDone> => ({ said: '' });

/** What came back and was not looked at yet, the newest first: 星海餐厅 serves it at closing time. */
export const unseen = writable<Array<{ id: string; title: string; href: string; chatId?: string }>>([]);
const unseenOf = (ended: readonly TaskInboxItem[], now = Date.now()) =>
	ended.flatMap((item) => {
		const href = item.unread && now - ms(item.timestamp) < DAY ? taskHref(item) : '';
		return href
			? [{ id: item.id, title: clip(item.title, 40), href, ...(item.chat_id ? { chatId: item.chat_id } : {}) }]
			: [];
	});

export const askKeyOf = (key: string) => `ask:${key}`;
/** A command to approve is no card: the strip on top of the port has it at all times, in full. */
function askErrand({ key, href, title, ask }: PortAskItem): Errand[] {
	if (ask.type !== 'question') return [];
	return [{
		key: askKeyOf(key),
		kind: 'ask',
		href: href || undefined,
		hrefText: '去看全文',
		icon: 'icon-ticket',
		from: `${ask.runner || '伙伴'}在等你回话`,
		title: clip(title, 60),
		questions: ask.questions,
		options: [],
		act: async (_, text) => {
			await ask.send(text);
			clearSuggestionDraft(ask.draft);
			return { said: '回话送到了，它接着往下做。' };
		}
	}];
}
async function asks(): Promise<Errand[]> {
	const { attention, ended } = await getTaskInbox(token());
	unseen.set(unseenOf(ended ?? []));
	return (await portAsksOf(token(), attention)).flatMap(askErrand);
}
/** The strip looks more often than the cards do: what it found is dealt out here as well. `left`: what
 * it did not ask for, as it knew of it already. */
export function dealAsks(found: readonly PortAskItem[], left: ReadonlySet<string> = new Set()) {
	stock.update((list) => [
		...found.flatMap(askErrand),
		...list.filter((one) => one.kind !== 'ask' || [...left].some((key) => askKeyOf(key) === one.key))
	]);
}
/** The card (its key) on which a question lies open: the strip keeps quiet about that one meanwhile. */
export const askOnCard = writable('');
/** Answered on a card, in the 置顶小窗 or on another device, or put off until tomorrow. */
export const askDealtWith = (s: OrbitSave, key: string) => marked(s, 'errand', askKeyOf(key)) || today(s, markOf(SKIP, askKeyOf(key))) > 0;
/** Answered in the sheet over a game (PortAskSheet.svelte): the same as on a card. */
export const countAsk = (key: string) => countSettled('ask', askKeyOf(key));

/** What one hands to Hermes to find out why a task did not go through. */
export const cronTrouble = (job: HermesJob) => {
	const o = scheduleOutcomes(job);
	return [
		`定时任务「${job.name}」上次没跑好，帮我查一下原因，能修就修好，修之前先告诉我要改什么。`,
		`- 执行：${o.executionLabel}${o.executionError ? `，${clip(o.executionError, 300)}` : ''}`,
		`- 投递：${o.deliveryLabel}${o.deliveryError ? `，${clip(o.deliveryError, 300)}` : ''}`,
		`- 任务编号：${job.id}`
	].join('\n');
};
export const cronFailed = (job: HermesJob) => {
	const o = scheduleOutcomes(job);
	return job.enabled && job.state !== 'running' && (o.execution === 'failed' || o.delivery === 'failed');
};
/** What the three ways out of a failed run do; the hall, 星际物流 and the page of 定时任务 share them. */
export const cronOptions = (job: HermesJob): ErrandOption[] => [
	{ id: 'run', label: '再跑一次', tone: 'gold', confirm: `马上再跑一次「${clip(job.name, 24)}」，结果照它的设置${deliverText(job.deliver)}。` },
	{ id: 'pause', label: '先停掉它', tone: 'sky' },
	{ id: 'hand', label: '派人去查' }
];
/** One failed run is dealt with once, wherever that was. */
export const cronErrandKey = (job: HermesJob) => `cron:${job.id}:${scheduleOutcomes(job).lastAt ?? ''}`;
export async function settleCron(job: HermesJob, option: string): Promise<ErrandDone> {
	if (option === 'run') {
		await hermesJobAction(token(), job.id, 'run');
		noteRescue(job);
		return { said: '已经让它再跑一次，跑成了再给救援奖。' };
	}
	if (option === 'pause') {
		await hermesJobAction(token(), job.id, 'pause');
		nests.update((list) => list.filter((one) => one.id !== job.id));
		return { said: '停下了，要它再跑就去「定时任务」打开。', undo: () => hermesJobAction(token(), job.id, 'resume') };
	}
	const go = handToHermes(cronTrouble(job));
	if (!go) throw new Error('没能把这件事带到对话里');
	return { said: '', go };
}
/** Runs that failed are nests on the maps of 星际塔防 until they go through, or are stopped. */
export const nests = writable<Array<{ id: string; name: string }>>([]);
export const NESTS_MOST = 3;
async function crons(): Promise<Errand[]> {
	const failed = (await listHermesJobs(token())).filter(cronFailed);
	nests.set(failed.slice(0, NESTS_MOST).map((job) => ({ id: job.id, name: clip(job.name, 24) })));
	// one that was sent off again has to come back first
	return failed.filter((job) => !rescuing(job.id)).slice(0, 4).map((job) => {
		const o = scheduleOutcomes(job);
		return {
			key: cronErrandKey(job),
			kind: 'cron' as const,
			icon: 'cargo-freighter',
			from: '定时任务没跑成',
			title: clip(job.name, 60),
			detail: clip(o.executionError || o.deliveryError || (o.delivery === 'failed' ? o.deliveryLabel : o.executionLabel), 160),
			options: cronOptions(job),
			href: '/workspace/schedules',
			hrefText: '去定时任务看',
			act: (option: string) => settleCron(job, option)
		};
	});
}

async function outcomes(): Promise<Errand[]> {
	const { item } = await getDiscussionLookBack(token());
	if (!item) return [];
	return [
		{
			key: `outcome:${item.id}:${item.ask_id}`,
			kind: 'outcome',
			icon: 'icon-orb',
			from: '当时讨论定下的事，后来怎么样',
			title: clip(item.question || item.title, 90),
			detail: item.preview ? `当时选的：${clip(item.preview, 120)}` : undefined,
			options: [
				{ id: 'good', label: OUTCOME_LABEL.good, tone: 'mint' },
				{ id: 'bad', label: OUTCOME_LABEL.bad, tone: 'coral' },
				{ id: 'no', label: OUTCOME_LABEL.no },
				{ id: 'later', label: OUTCOME_LABEL.later }
			],
			href: `/discuss/${encodeURIComponent(item.id)}`,
			hrefText: '打开那次讨论',
			act: async (option) => {
				await noteDiscussionOutcome(token(), item.id, item.ask_id, option as DiscussOutcome);
				return { said: option === 'later' ? '好，过一个月再问你。' : '记下了，以后讨论会拿它当参考。' };
			}
		}
	];
}

export function compareErrand(row: KeptCompare): Errand {
	const order = blindOrder(row.row, row.pictures.length);
	const shown = row.pictures.map(({ id, model }) => ({ id, model }));
	const finish = (won: KeptCompare['pictures'][number] | null) => {
		endBlind(row.row, won ? won.slot : 'none');
		change((s) => keepPick(s, 'i', row.row, row.pictures.map((one) => one.model), won?.model, new Map(row.pictures.map((one) => [one.model, one.label]))));
	};
	return {
		key: `compare:${row.row}`,
		kind: 'compare',
		icon: 'icon-mirror',
		from: '上次的对比还没挑',
		title: clip(row.prompt, 80) || '同一句话画的几张',
		detail: '名字先遮着，挑你最想留的那张。',
		pictures: order.map((at, i) => ({ url: row.pictures[at].url, label: `${i + 1} 号` })),
		options: [...order.map((at, i) => ({ id: String(at), label: `${i + 1} 号`, tone: 'sky' as const })), { id: 'none', label: '都不行' }],
		href: '/workspace/images?tab=workbench',
		hrefText: '去工作台看大图',
		act: async (option) => {
			const won = option === 'none' ? null : row.pictures[Number(option)];
			await keepComparePick(token(), row.row, shown, won?.id ?? null, won ? 'won' : 'none');
			finish(won);
			return { said: won ? `是 ${won.label || nameOfModel(get(save), won.model) || won.model} 画的。` : '好，这一排没有赢家。' };
		}
	};
}
async function compares(): Promise<Errand[]> {
	const { rows } = await getKeptCompares(token());
	return rows.filter((row) => row.end === null && blindEnded(row.row) === null && row.pictures.length > 1 && row.pictures.length <= 4).slice(0, 2).map(compareErrand);
}

/** Only led to: whether it is good is seen in the player, and pays there. */
async function films(now: number): Promise<Errand[]> {
	const { items } = await getVideoPage(token(), { limit: 12 });
	const one = items.find((video) => now - ms(video.createdAt) < 14 * DAY && !marked(get(save), 'seen', video.fileId));
	return one
		? [{ key: `film:${one.fileId}`, kind: 'film', icon: 'feat-film', from: '做好的视频还没人看过', title: clip(one.title || one.name, 60), detail: '从头看完，哪里不对就按一下。', options: [], href: `/workspace/videos?tab=library&item=${encodeURIComponent(one.id)}`, hrefText: '去审片', act: ONLY_LOOK }]
		: [];
}

interface Loose { id: string; title: string; folder_id?: string | null; kind?: string }
async function sorts(): Promise<Errand[]> {
	const [chats, folders] = (await Promise.all([getChatList(token(), 1, { includeFolders: false, kind: null }), getFolders(token())])) as [Loose[] | null, { id: string; name: string }[] | null];
	if (!folders?.length) return [];
	return (chats ?? [])
		.filter((chat) => !chat.folder_id)
		.flatMap((chat) => {
			const hint = suggestFolderForChat(chat, folders);
			return hint ? [{ chat, hint }] : [];
		})
		.slice(0, 3)
		.map(({ chat, hint }) => ({
			key: `sort:${chat.id}`,
			kind: 'sort' as const,
			icon: 'icon-box',
			from: '还没归类的对话',
			title: clip(chat.title, 70),
			detail: `像是「${hint.folderName}」里的`,
			options: [
				{ id: hint.folderId, label: `放进「${clip(hint.folderName, 10)}」`, tone: 'gold' as const },
				...folders.filter((one) => one.id !== hint.folderId).slice(0, 2).map((one) => ({ id: one.id, label: `放进「${clip(one.name, 10)}」` }))
			],
			href: `/c/${encodeURIComponent(chat.id)}`,
			hrefText: '打开看看',
			act: async (option: string) => {
				await updateChatFolderIdById(token(), chat.id, option);
				change((s) => add(s, 'sort.moved'));
				return { said: `放进「${folders.find((one) => one.id === option)?.name ?? ''}」了。`, undo: () => updateChatFolderIdById(token(), chat.id, null) };
			}
		}));
}

export async function settleMemory(one: MemoryLike, option: string): Promise<ErrandDone> {
	if (option === 'old') {
		await deleteMemoryById(token(), one.id);
		change((s) => countSorted(s, 0, 1, 0));
		return { said: '删掉了，以后不再拿它当真。', undo: () => addNewMemory(token(), one.content) };
	}
	if (option === 'pin') await setMemoryPinned(token(), one.id, true);
	noteStill([one.id]);
	change((s) => (option === 'pin' ? countSorted(s, 0, 0, 1) : countSorted(s, 1, 0, 0)));
	return { said: option === 'pin' ? '置顶了，每次对话都会先想到它。' : '好，三个月内不再问这条。', undo: option === 'pin' ? () => setMemoryPinned(token(), one.id, false) : undefined };
}
async function memories(now: number): Promise<Errand[]> {
	const list = ((await getMemories(token())) ?? []) as MemoryLike[];
	const room = list.filter((one) => one.pinned).length < MAX_PINNED;
	return agedMemories(list, undefined, now).slice(0, 2).map((one) => ({
		key: `memory:${one.id}`,
		kind: 'memory' as const,
		icon: 'icon-chest',
		from: `它还记着这条，${agoText(one, now)}`,
		title: clip(one.content, 160),
		options: [
			{ id: 'keep', label: '还对', tone: 'mint' as const },
			{ id: 'old', label: '过时了', tone: 'coral' as const, confirm: '从记忆里删掉这一条。' },
			...(room ? [{ id: 'pin', label: '很重要，置顶' }] : [])
		],
		href: '/settings/account',
		hrefText: '去改它的字',
		act: (option: string) => settleMemory(one, option)
	}));
}

async function drafts(now: number): Promise<Errand[]> {
	return (await saved('chat'))
		.filter((row) => row.id !== 'new' && row.text.trim() && now - ms(row.at) > DAY)
		.sort((a, b) => a.at - b.at)
		.slice(0, 2)
		.map((row) => ({
			key: `draft:${row.id}`,
			kind: 'draft' as const,
			icon: 'icon-paper',
			from: '有句话写了一半',
			title: clip(row.text, 160),
			options: [{ id: 'drop', label: '不要了', tone: 'coral' as const, confirm: '删掉这份草稿，找不回来。' }],
			href: `${row.origin ? `/c/${encodeURIComponent(row.origin)}` : '/'}?resume=chat&entry=${encodeURIComponent(row.id)}`,
			hrefText: '接着写',
			act: async () => {
				await removeWork('chat', row);
				return { said: '草稿删掉了。' };
			}
		}));
}

async function bookmarks(now: number): Promise<Errand[]> {
	return (await getBookmarks(token()))
		.filter((one) => now - ms(one.created_at) > 60 * DAY && now - stillAt(one.id) > 90 * DAY)
		.sort((a, b) => a.created_at - b.created_at)
		.slice(0, 2)
		.map((one) => ({
			key: `bookmark:${one.id}`,
			kind: 'bookmark' as const,
			icon: 'icon-album',
			from: '很久以前收藏的',
			title: clip(one.excerpt || one.chat_title, 160),
			detail: one.chat_title ? `在「${clip(one.chat_title, 40)}」里` : undefined,
			options: [
				{ id: 'keep', label: '还有用', tone: 'mint' as const },
				{ id: 'drop', label: '不用留了', tone: 'coral' as const }
			],
			href: `/c/${encodeURIComponent(one.chat_id)}`,
			hrefText: '打开看看',
			act: async (option: string) => {
				if (option === 'keep') {
					noteStill([one.id]);
					return { said: '好，继续留着。' };
				}
				await removeBookmark(token(), one.id);
				return { said: '从收藏里拿掉了，对话还在。', undo: () => addBookmark(token(), one.chat_id, one.message_id) };
			}
		}));
}

/** A note left alone for long. One's own only: the list has those of others one may read as well. */
async function notes(who: string, now: number): Promise<Errand[]> {
	const rows = (await getNotes(token())) as { id: string; user_id?: string; title?: string; updated_at?: number }[];
	return rows
		.filter((one) => one.user_id === who && one.updated_at && now - ms(one.updated_at) > 60 * DAY && now - stillAt(one.id) > 90 * DAY)
		.sort((a, b) => (a.updated_at ?? 0) - (b.updated_at ?? 0))
		.slice(0, 1)
		.map((one) => ({
			key: `note:${one.id}`,
			kind: 'note' as const,
			icon: 'icon-paper',
			from: '搁了很久的笔记',
			title: clip(one.title ?? '', 80) || '没有标题的笔记',
			detail: `最后一次改是 ${new Date(ms(one.updated_at ?? 0)).toLocaleDateString('zh-CN')}`,
			options: [
				{ id: 'keep', label: '还有用', tone: 'mint' as const },
				{ id: 'drop', label: '不要了', tone: 'coral' as const, confirm: '删掉这篇笔记，找不回来。' }
			],
			href: `/workspace/notes?item=${encodeURIComponent(one.id)}`,
			hrefText: '接着写',
			act: async (option: string) => {
				if (option === 'keep') {
					noteStill([one.id]);
					return { said: '好，继续留着。' };
				}
				await deleteNoteById(token(), one.id);
				return { said: '笔记删掉了。' };
			}
		}));
}

/** What the call does is turn it over: asked of one that was brought back elsewhere, it is turned back. */
async function setArchived(id: string, wanted: boolean) {
	const now = (await archiveChatById(token(), id)) as { archived?: boolean } | null;
	if (now && typeof now.archived === 'boolean' && now.archived !== wanted) await archiveChatById(token(), id);
}
const ARCHIVE_PAGE = 20;
/** One old conversation out of the archive, from any page of it. */
async function archives(now: number): Promise<Errand[]> {
	const count = await getArchivedChatCount(token());
	if (!count) return [];
	const page = 1 + Math.floor(Math.random() * Math.ceil(count / ARCHIVE_PAGE));
	const list = (await getArchivedChatList(token(), { page, limit: ARCHIVE_PAGE })) as { id: string; title: string; updated_at: number }[];
	const old = list.filter((one) => now - ms(one.updated_at) > 30 * DAY && now - stillAt(one.id) > 90 * DAY);
	const one = old[Math.floor(Math.random() * old.length)];
	if (!one) return [];
	return [
		{
			key: `archive:${one.id}`,
			kind: 'archive',
			icon: 'icon-chest',
			from: '归档里漂来一段旧对话',
			title: clip(one.title, 80) || '没有标题的对话',
			detail: `最后一次聊是 ${new Date(ms(one.updated_at)).toLocaleDateString('zh-CN')}`,
			options: [
				{ id: 'back', label: '放回列表', tone: 'gold' },
				{ id: 'keep', label: '继续收着' }
			],
			href: `/c/${encodeURIComponent(one.id)}`,
			hrefText: '打开看看',
			act: async (option) => {
				if (option === 'keep') {
					noteStill([one.id]);
					return { said: '好，还放在归档里，三个月内不再问它。' };
				}
				await setArchived(one.id, false);
				return { said: '放回对话列表了。', undo: () => setArchived(one.id, true) };
			}
		}
	];
}

// ---- the stock ----
export const stock = writable<Errand[]>([]);
/** whether it has been read at all: an empty stock before that says nothing */
export const stocked = writable(false);
let owner = '';
let askedAt = 0;
let asking: Promise<void> | null = null;

/** The first kind of thing that waits, source by source: what 今日三件事 puts first. */
export async function firstWaiting(admin: boolean): Promise<WaitingKind | null> {
	const now = Date.now();
	const look: Array<[WaitingKind, () => Promise<Errand[]>]> = [
		...(admin ? ([['ask', async () => (await asks()).filter((one) => !!one.questions)], ['cron', crons]] as Array<[WaitingKind, () => Promise<Errand[]>]>) : []),
		['outcome', outcomes],
		['compare', compares],
		['memory', () => memories(now)]
	];
	for (const [kind, read] of look) {
		try {
			if (errandsFor(get(save), await read()).length) return kind;
		} catch {
			// Nothing to say of this one; the next may have something.
		}
	}
	return null;
}

/** Waits first for those somebody waits for, then one of each of the others in turn. */
export function lineUp(lists: Errand[][], urgent = 2): Errand[] {
	const rest = lists.slice(urgent);
	const turns = Math.max(0, ...rest.map((list) => list.length));
	return [...lists.slice(0, urgent).flat(), ...Array.from({ length: turns }, (_, i) => rest.flatMap((list) => (list[i] ? [list[i]] : []))).flat()];
}

/** Read in the background when the port opens; a source that does not answer has nothing to ask. */
export function loadErrands(who: string, admin: boolean, maxAgeMs = 3 * MINUTES): Promise<void> {
	if (who !== owner) {
		forgetErrands();
		owner = who;
	}
	if (asking || Date.now() - askedAt < maxAgeMs) return asking ?? Promise.resolve();
	askedAt = Date.now();
	const now = Date.now();
	const none = Promise.resolve<Errand[]>([]);
	const sources = [admin ? asks() : none, admin ? crons() : none, outcomes(), compares(), memories(now), sorts(), drafts(now), notes(who, now), bookmarks(now), archives(now), films(now)];
	const mine: Promise<void> = Promise.allSettled(sources)
		.then((found) => {
			if (who !== owner) return;
			stock.set(lineUp(found.map((one) => (one.status === 'fulfilled' ? one.value : []))));
			stocked.set(true);
		})
		.finally(() => {
			if (asking === mine) asking = null;
		});
	asking = mine;
	return mine;
}
export function forgetErrands() {
	owner = '';
	askedAt = 0;
	asking = null;
	stock.set([]);
	stocked.set(false);
	unseen.set([]);
	nests.set([]);
}

// ---- who gets which, and when ----
const SKIP = 'eskip';
const OFF = 'errand.rest';
/** 今天别再问 */
export const restErrands = () => change((s) => void (today(s, OFF) || addToday(s, OFF)));
export const errandsResting = (s: OrbitSave) => today(s, OFF) > 0;
export const errandsLeft = (s: OrbitSave) => (errandsResting(s) ? 0 : Math.max(0, ERRANDS_A_DAY - today(s, 'errand.seen')));

/** Those that may still be shown today. */
export const errandsFor = (s: OrbitSave, list: readonly Errand[]) =>
	errandsLeft(s) ? list.filter((one) => !today(s, markOf(SKIP, one.key)) && !marked(s, 'errand', one.key)) : [];

/** What waited this morning was settled on its own page meanwhile: that is done just as well. */
export const nothingLeft = () => change((s) => void (today(s, 'errand.done') || addToday(s, 'errand.done')));

/** Not today: it comes back tomorrow, as long as it still waits. */
export function skipErrand(one: Errand) {
	change((s) => {
		addToday(s, markOf(SKIP, one.key));
		addToday(s, 'errand.seen');
	});
}
/** What one brought: coins for the first few a day. Called once it is really settled. */
export function countErrand(one: Errand): number {
	change((s) => addToday(s, 'errand.seen'));
	return countSettled(one.kind, one.key);
}
/** The same of something settled without a card, with the save open. */
export function countSettled(kind: ErrandKind, key: string): number {
	let paid = 0;
	if (!marked(get(save), 'errand', key))
		change((s) => {
			paid = takePerk(s, 'errand', key, ERRAND_COINS);
			add(s, `errand.${kind}`);
			addToday(s, 'errand.done');
		});
	stock.update((list) => list.filter((other) => other.key !== key));
	return paid;
}
/** Settled where it always was, not on a card: it counts for 今日三件事 and the week just the same. */
export async function countElsewhere(who: string, kind: ErrandKind, key: string) {
	await openSave(who);
	try {
		countSettled(kind, key);
	} finally {
		closeSave(who);
	}
}
/** A question answered in the 置顶小窗. */
export const countAnswer = (who: string, item: TaskInboxItem) => countElsewhere(who, 'ask', askKeyOf(taskAskKey(item)));
export const errandsPay = (s: OrbitSave) => (leftToday(s, 'errand') ? ERRAND_COINS : 0);

export const ERRAND_DAILY_GOAL = 3;
export const ERRAND_DAILY_BONUS_COINS = 45;

const ERRAND_KINDS: readonly ErrandKind[] = [
	'ask',
	'cron',
	'outcome',
	'compare',
	'film',
	'sort',
	'memory',
	'draft',
	'bookmark',
	'archive',
	'note'
];

export interface ErrandDailyProgress {
	doneToday: number;
	paidLeft: number;
	seenLeft: number;
	resting: boolean;
	goal: number;
	bonusClaimed: boolean;
	bonusReady: boolean;
	totalDone: number;
	topKind: { kind: ErrandKind; count: number } | null;
}

/** Summarise today's errand progress, remaining coin quota, and daily bonus eligibility. */
export function errandDailyProgress(s: OrbitSave): ErrandDailyProgress {
	const doneToday = today(s, 'errand.done');
	const bonusClaimed = today(s, 'errand.bonus') > 0;
	let topKind: { kind: ErrandKind; count: number } | null = null;
	for (const kind of ERRAND_KINDS) {
		const count = num(s, `errand.${kind}`);
		if (count > 0 && (!topKind || count > topKind.count)) {
			topKind = { kind, count };
		}
	}
	return {
		doneToday,
		paidLeft: leftToday(s, 'errand'),
		seenLeft: errandsLeft(s),
		resting: errandsResting(s),
		goal: ERRAND_DAILY_GOAL,
		bonusClaimed,
		bonusReady: doneToday >= ERRAND_DAILY_GOAL && !bonusClaimed,
		totalDone: num(s, 'perk.errand'),
		topKind
	};
}

/** Claim today's 3-errand clean-sweep bonus once per day (call inside `change`). */
export function claimErrandDailyBonus(s: OrbitSave): number {
	if (today(s, 'errand.done') < ERRAND_DAILY_GOAL || today(s, 'errand.bonus') > 0) return 0;
	addToday(s, 'errand.bonus');
	earn(s, ERRAND_DAILY_BONUS_COINS);
	add(s, 'candy.in', 1);
	return ERRAND_DAILY_BONUS_COINS;
}
