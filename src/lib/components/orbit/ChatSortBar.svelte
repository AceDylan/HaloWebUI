<script lang="ts">
	// 对话分拣快闪赛 (#386, ChatHistoryModal.svelte):
	// Rapid 1-tap folder sorting deck for unfiled chats with smart keyword hints, instant undo,
	// combo streak counter, and daily-capped coin settlement once 5 chats (or all unfiled on page)
	// are sorted. Every folder move is an explicit user click — never auto-moves.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		claimSortReward,
		SORT_ROUND_GOAL,
		sortQueueInsights,
		sortRankOf,
		sortRewarded,
		suggestFolderForChat,
		unfiledChatsOf,
		type SortChatLike,
		type SortFolderLike
	} from './chat-sort';
	import { dayKey } from './rand';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let chats: SortChatLike[] = [];
	export let folders: SortFolderLike[] = [];
	export let owner = '';
	export let onMoveFolder: (chatId: string, folderId: string | null) => Promise<void>;

	let ready = false;
	let open = false;
	let busy = false;
	let skipped = new Set<string>();
	let movedInRound = 0;
	let streak = 0;
	let bestStreak = 0;
	let lastMoved: { chatId: string; title: string; folderName: string } | null = null;
	let round = 0;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: unfiled = unfiledChatsOf(chats, skipped);
	$: current = unfiled[0] ?? null;
	$: hint = current ? suggestFolderForChat(current, folders) : null;
	$: hintedFolder = hint ? folders.find((f) => f.id === hint.folderId) ?? null : null;
	$: insights = sortQueueInsights(unfiled, folders);
	$: rank = sortRankOf($save);
	$: goal = Math.min(SORT_ROUND_GOAL, Math.max(1, unfiled.length + movedInRound));
	$: canClaim = movedInRound >= Math.min(SORT_ROUND_GOAL, goal) || (movedInRound > 0 && unfiled.length === 0);
	const keyOf = (n: number) => `sort-${dayKey()}-r${n}`;
	// opened again the same day: on with the first round not yet settled
	$: if (ready && !round) {
		round = 1;
		while (round < 50 && sortRewarded($save, keyOf(round))) round += 1;
	}
	$: roundKey = keyOf(round || 1);
	$: rewarded = sortRewarded($save, roundKey);
	$: pct = goal ? Math.min(100, Math.round((movedInRound / goal) * 100)) : 0;

	async function assign(folder: SortFolderLike) {
		if (!current || busy) return;
		const target = current;
		busy = true;
		try {
			await onMoveFolder(target.id, folder.id);
			movedInRound += 1;
			streak += 1;
			if (streak > bestStreak) bestStreak = streak;
			lastMoved = { chatId: target.id, title: target.title || '未命名对话', folderName: folder.name };
			setMuted($save.pref.mute === true);
			play('tap');
			buzz(14);
		} catch {
			toast.error('归类没存上，请稍后再试');
		} finally {
			busy = false;
		}
	}

	async function undoLast() {
		if (!lastMoved || busy) return;
		const item = lastMoved;
		busy = true;
		try {
			await onMoveFolder(item.chatId, null);
			movedInRound = Math.max(0, movedInRound - 1);
			streak = 0;
			lastMoved = null;
			toast.success(`已撤回「${item.title.slice(0, 20)}」的归类`);
		} catch {
			toast.error('撤回失败，请重试');
		} finally {
			busy = false;
		}
	}

	function skipCurrent() {
		if (!current || busy) return;
		skipped = new Set([...skipped, current.id]);
		streak = 0;
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function restoreSkipped() {
		if (!skipped.size || busy) return;
		skipped = new Set();
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function settle() {
		if (!canClaim || rewarded || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimSortReward(s, roundKey, movedInRound, bestStreak);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(22);
	}

	function nextRound() {
		round += 1;
		movedInRound = 0;
		streak = 0;
		bestStreak = 0;
		paid = 0;
	}
</script>

{#if ready && folders.length > 0 && (unfiled.length > 0 || movedInRound > 0) && !$offPlays.has('chat-sort')}
	<section class="plb not-prose halo-own-size" aria-label="对话分拣快闪赛" data-halo-chat-sort>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-parcel')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>对话分拣快闪赛</b>
					<span class="plb-tag" data-halo-sort-unfiled>当前页 {unfiled.length} 条未归类</span>
					{#if streak >= 2}
						<span class="plb-tag" data-halo-sort-combo>连击 x{streak}</span>
					{/if}
					{#if rank.rounds > 0}
						<span class="plb-chip" data-halo-sort-rank>{rank.title}{#if rank.bestStreak >= 2} · 最高 x{rank.bestStreak}{/if}</span>
					{/if}
				</div>
				<div class="plb-meter" aria-hidden="true">
					<i style:width={`${pct}%`}></i>
				</div>
			</div>
			<div class="plb-row">
				{#if rewarded}
					<span class="plb-done" role="status" data-halo-sort-done>
						✓ 本轮已打卡{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
					{#if unfiled.length > 0}
						<button type="button" class="plb-btn" data-halo-sort-next on:click={nextRound}>再来一轮</button>
					{/if}
				{:else if canClaim && owner}
					<button type="button" class="plb-btn is-gold" data-halo-sort-claim on:click={settle}>
						整理打卡
					</button>
				{/if}
				<button
					type="button"
					class="plb-btn"
					aria-expanded={open}
					data-halo-sort-toggle
					on:click={() => (open = !open)}
				>
					{open ? '收起' : '开始分拣'}
				</button>
				<button
					type="button"
					class="plb-btn"
					data-halo-sort-open-port
					title="进星港大厅看看今日任务、补给箱或打开指挥台"
					on:click={() => void launch('port')}
				>
					星港大厅 ›
				</button>
			</div>
			<PlayOff id="chat-sort" />
		</header>

		{#if open}
			{#if insights.hintedCount > 0}
				<div class="plb-note" data-halo-sort-insights>
					智能识别：当前队列有 {insights.hintedCount}/{insights.totalUnfiled} 条已有推荐目录
				</div>
			{/if}
			{#if current}
				<div class="plb-item" data-halo-sort-card={current.id}>
					<div class="plb-line">
						<span class="cs-card-title">{current.title || '未命名对话'}</span>
						{#if hint}
							<span class="plb-chip" data-halo-sort-hint={hint.folderId}>
								推荐「{hint.folderName}」· {hint.reason}
							</span>
						{/if}
					</div>
					{#if hintedFolder}
						<div class="plb-row">
							<button
								type="button"
								class="plb-btn is-main"
								disabled={busy}
								data-halo-sort-accept
								on:click={() => hintedFolder && assign(hintedFolder)}
							>
								✓ 按推荐放进「{hintedFolder.name}」
							</button>
						</div>
					{/if}
					<div class="plb-row" role="group" aria-label="选择目标文件夹">
						{#each folders as folder (folder.id)}
							{@const rec = hint?.folderId === folder.id}
							<button
								type="button"
								class="plb-pick {rec ? 'is-on' : ''}"
								disabled={busy}
								data-halo-sort-folder={folder.id}
								on:click={() => assign(folder)}
							>
								{folder.name}
							</button>
						{/each}
					</div>
					<div class="plb-row">
						<span class="plb-note">本轮进度：{movedInRound}/{goal}</span>
						{#if lastMoved}
							<button type="button" class="plb-btn is-link" disabled={busy} data-halo-sort-undo on:click={undoLast}>
								↩ 撤回上一张
							</button>
						{/if}
						<button type="button" class="plb-btn is-link" disabled={busy} data-halo-sort-skip on:click={skipCurrent}>
							跳过这张 →
						</button>
						{#if skipped.size > 0}
							<button type="button" class="plb-btn is-link" disabled={busy} data-halo-sort-restore on:click={restoreSkipped}>
								看回跳过（{skipped.size}）
							</button>
						{/if}
					</div>
				</div>
			{:else}
				<div class="plb-note" role="status">
					当前页未归类对话已全部分拣完成！{#if lastMoved}<button type="button" class="plb-btn is-link" on:click={undoLast}>↩ 撤回上一张</button>{/if}{#if skipped.size > 0}<button type="button" class="plb-btn is-link" data-halo-sort-restore on:click={restoreSkipped}>看回跳过（{skipped.size}）</button>{/if}
				</div>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.plb-item {
		flex-direction: column;
		align-items: stretch;
	}
	.cs-card-title {
		font-size: 13.5px;
		font-weight: 650;
	}
</style>
