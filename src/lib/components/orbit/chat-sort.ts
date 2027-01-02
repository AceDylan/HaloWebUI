/**
 * 对话分拣快闪赛 (ChatSort — #386):
 * Turns unfiled chats in `ChatHistoryModal.svelte` into a rapid-fire 1-tap folder sorting deck
 * with deterministic keyword-based folder hints, instant undo, combo streak tracking, and a
 * daily-capped coin reward once 5 chats (or all unfiled chats on page) are tidied.
 *
 * Every folder move is strictly explicit user action via `updateChatFolderIdById` — zero auto-moves.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, SORT_COINS, takePerk } from './perk';
import { add, num } from './save';

export interface SortChatLike {
	id: string;
	title?: string | null;
	folder_id?: string | null;
	kind?: string | null;
	updated_at?: number | null;
}

export interface SortFolderLike {
	id: string;
	name: string;
}

export interface FolderHint {
	folderId: string;
	folderName: string;
	reason: string;
}

export const SORT_ROUND_GOAL = 5;

const TOPIC_HINTS: Array<{ folderRe: RegExp; chatRe: RegExp; reason: string }> = [
	{
		folderRe: /halowebui|星港|webui/i,
		chatRe: /halowebui|星港|orbit|协作台|精答|讨论台|视频工作台|生图工作台|svelte|vitest|折叠屏|fold/i,
		reason: '命中 HaloWebUI 关键词'
	},
	{
		folderRe: /图|画|视觉|海报|设计/i,
		chatRe: /生图|画一张|海报|封面|配图|插画|立绘|壁纸|画风|修图|prompt|图库/i,
		reason: '命中图片与视觉关键词'
	},
	{
		folderRe: /运维|服务器|hermes|部署|网关|vps/i,
		chatRe: /hermes|docker|nginx|ssh|vps|systemd|端口|容器|部署|日志|磁盘|备份|网关|cron|定时/i,
		reason: '命中服务器与运维关键词'
	},
	{
		folderRe: /编程|技术|代码|问答|架构/i,
		chatRe: /python|typescript|javascript|sql|sqlite|git|api|bug|报错|重构|算法|前端|后端|测试|接口/i,
		reason: '命中编程技术关键词'
	},
	{
		folderRe: /资讯|热点|新闻|动态|行业/i,
		chatRe: /新闻|热点|早报|发布|新版本|评测|对比|趋势|财报|行情|模型更新/i,
		reason: '命中资讯热点关键词'
	},
	{
		folderRe: /生活|闲聊|日常|旅行|健康|吃/i,
		chatRe: /旅游|攻略|做饭|菜谱|体检|健身|睡眠|天气|电影|书单|买什么|推荐|日常/i,
		reason: '命中生活日常关键词'
	}
];

const GENERIC_FOLDER_TOKENS = new Set(['开发', '问答', '闲聊', '日常', '其他', '默认', '整理', '任务']);

function extractNameTokens(name: string): string[] {
	const out: string[] = [];
	const lower = (name || '').toLowerCase();
	for (const m of lower.matchAll(/[a-z0-9]{3,}/g)) out.push(m[0]);
	for (const m of lower.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
		const run = m[0];
		if (!GENERIC_FOLDER_TOKENS.has(run)) out.push(run);
		if (run.length >= 4) {
			for (let i = 0; i <= run.length - 2; i += 2) {
				const bi = run.slice(i, i + 2);
				if (!GENERIC_FOLDER_TOKENS.has(bi)) out.push(bi);
			}
		}
	}
	return [...new Set(out)];
}

/** Suggest the best matching existing folder for an unfiled chat using title + kind hints. */
export function suggestFolderForChat(
	chat: SortChatLike,
	folders: SortFolderLike[]
): FolderHint | null {
	if (!folders.length) return null;
	const text = `${chat.title || ''} ${chat.kind || ''}`.trim();
	if (!text) return null;
	const lower = text.toLowerCase();

	// Pass 1: direct folder name token match
	for (const folder of folders) {
		const tokens = extractNameTokens(folder.name);
		const hit = tokens.find((t) => t.length >= 2 && lower.includes(t));
		if (hit) {
			return { folderId: folder.id, folderName: folder.name, reason: `标题含「${hit}」` };
		}
	}

	// Pass 2: curated topic rules
	for (const rule of TOPIC_HINTS) {
		if (!rule.chatRe.test(text)) continue;
		const matched = folders.find((f) => rule.folderRe.test(f.name));
		if (matched) {
			return { folderId: matched.id, folderName: matched.name, reason: rule.reason };
		}
	}

	return null;
}

export function unfiledChatsOf<T extends SortChatLike>(chats: T[], skippedIds: Set<string>): T[] {
	return chats.filter((c) => !c.folder_id && !skippedIds.has(c.id));
}

export const sortRewarded = (s: OrbitSave, roundKey: string) => marked(s, 'sort', roundKey);

/** Claim a sorting round perk into orbit_state (call inside `change`). */
export function claimSortReward(
	s: OrbitSave,
	roundKey: string,
	movedCount: number,
	bestStreak: number
): number {
	if (!roundKey || movedCount <= 0) return 0;
	const fresh = !marked(s, 'sort', roundKey);
	const paid = takePerk(s, 'sort', roundKey, SORT_COINS);
	if (fresh) {
		add(s, 'sort.moved', movedCount);
		const prevBest = num(s, 'sort.best');
		if (bestStreak > prevBest) {
			s.n['sort.best'] = bestStreak;
		}
	}
	return paid;
}

export function sortStatsOf(s: OrbitSave) {
	return {
		rounds: num(s, 'perk.sort'),
		moved: num(s, 'sort.moved'),
		bestStreak: num(s, 'sort.best')
	};
}

export interface SortQueueInsights {
	totalUnfiled: number;
	hintedCount: number;
	folderCounts: Array<{ folderId: string; folderName: string; count: number }>;
}

/** Summarise how many unfiled chats already match an existing folder hint. */
export function sortQueueInsights(
	unfiled: readonly SortChatLike[],
	folders: readonly SortFolderLike[]
): SortQueueInsights {
	const counts = new Map<string, { folderId: string; folderName: string; count: number }>();
	let hintedCount = 0;
	const folderList = [...folders];
	for (const chat of unfiled ?? []) {
		const hint = suggestFolderForChat(chat, folderList);
		if (!hint) continue;
		hintedCount += 1;
		const row = counts.get(hint.folderId);
		if (row) row.count += 1;
		else counts.set(hint.folderId, { folderId: hint.folderId, folderName: hint.folderName, count: 1 });
	}
	return {
		totalUnfiled: unfiled?.length ?? 0,
		hintedCount,
		folderCounts: [...counts.values()].sort((a, b) => b.count - a.count)
	};
}

export interface SortRank {
	rounds: number;
	moved: number;
	bestStreak: number;
	tier: number;
	title: string;
}

export function sortRankOf(s: OrbitSave): SortRank {
	const { rounds, moved, bestStreak } = sortStatsOf(s);
	const tier = rounds >= 8 ? 3 : rounds >= 3 ? 2 : rounds >= 1 ? 1 : 0;
	const titles = ['见习分拣员', '快闪理线员', '航道归档师', '星港总调度'];
	return { rounds, moved, bestStreak, tier, title: titles[tier] };
}
