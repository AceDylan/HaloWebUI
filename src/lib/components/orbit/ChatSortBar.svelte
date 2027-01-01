<script lang="ts">
	// 对话分拣快闪赛 (#386, ChatHistoryModal.svelte):
	// Rapid 1-tap folder sorting deck for unfiled chats with smart keyword hints, instant undo,
	// combo streak counter, and daily-capped coin settlement once 5 chats (or all unfiled on page)
	// are sorted. Every folder move is an explicit user click — never auto-moves.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { artUrl } from './art';
	import {
		claimSortReward,
		SORT_ROUND_GOAL,
		sortRewarded,
		suggestFolderForChat,
		unfiledChatsOf,
		type SortChatLike,
		type SortFolderLike
	} from './chat-sort';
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
	let roundSeed = 1;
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
	$: goal = Math.min(SORT_ROUND_GOAL, Math.max(1, unfiled.length + movedInRound));
	$: canClaim = movedInRound >= Math.min(SORT_ROUND_GOAL, goal) || (movedInRound > 0 && unfiled.length === 0);
	$: roundKey = `sort-${new Date().toISOString().slice(0, 10)}-r${roundSeed}`;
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
		roundSeed += 1;
		movedInRound = 0;
		streak = 0;
		bestStreak = 0;
		paid = 0;
	}
</script>

{#if ready && folders.length > 0 && (unfiled.length > 0 || movedInRound > 0)}
	<section class="cs-box not-prose halo-own-size" aria-label="对话分拣快闪赛" data-halo-chat-sort>
		<header class="cs-head">
			<img class="cs-icon" src={artUrl('icon-parcel')} alt="" />
			<div class="cs-meta">
				<div class="cs-top">
					<b>对话分拣快闪赛</b>
					<span class="cs-badge" data-halo-sort-unfiled>当前页 {unfiled.length} 条未归类</span>
					{#if streak >= 2}
						<span class="cs-combo" data-halo-sort-combo>🔥 连击 x{streak}</span>
					{/if}
				</div>
				<div class="cs-meter" aria-hidden="true">
					<i style:width={`${pct}%`}></i>
				</div>
			</div>
			<div class="cs-acts">
				{#if rewarded}
					<span class="cs-done" role="status" data-halo-sort-done>
						✓ 本轮已打卡{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
					{#if unfiled.length > 0}
						<button type="button" class="cs-btn" on:click={nextRound}>再来一轮</button>
					{/if}
				{:else if canClaim && owner}
					<button type="button" class="cs-claim" data-halo-sort-claim on:click={settle}>
						整理打卡
					</button>
				{/if}
				<button
					type="button"
					class="cs-btn"
					aria-expanded={open}
					data-halo-sort-toggle
					on:click={() => (open = !open)}
				>
					{open ? '收起' : '开始分拣'}
				</button>
			</div>
		</header>

		{#if open}
			{#if current}
				<div class="cs-card" data-halo-sort-card={current.id}>
					<div class="cs-card-head">
						<span class="cs-card-title">{current.title || '未命名对话'}</span>
						{#if hint}
							<span class="cs-hint" data-halo-sort-hint={hint.folderId}>
								✨ 推荐「{hint.folderName}」· {hint.reason}
							</span>
						{/if}
					</div>
					<div class="cs-folders" role="group" aria-label="选择目标文件夹">
						{#each folders as folder (folder.id)}
							{@const rec = hint?.folderId === folder.id}
							<button
								type="button"
								class="cs-folder {rec ? 'is-rec' : ''}"
								disabled={busy}
								data-halo-sort-folder={folder.id}
								on:click={() => assign(folder)}
							>
								{rec ? '✨ ' : ''}{folder.name}
							</button>
						{/each}
					</div>
					<div class="cs-card-foot">
						<span class="cs-prog">本轮进度：{movedInRound}/{goal}</span>
						{#if lastMoved}
							<button type="button" class="cs-link" disabled={busy} data-halo-sort-undo on:click={undoLast}>
								↩ 撤回上一张
							</button>
						{/if}
						<button type="button" class="cs-link" disabled={busy} data-halo-sort-skip on:click={skipCurrent}>
							跳过这张 →
						</button>
					</div>
				</div>
			{:else}
				<div class="cs-empty" role="status">
					🎉 当前页未归类对话已全部分拣完成！{#if lastMoved}<button type="button" class="cs-link" on:click={undoLast}>↩ 撤回上一张</button>{/if}
				</div>
			{/if}
		{/if}
	</section>
{/if}

<style>
	.cs-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin: 6px 0 8px;
		padding: 9px 11px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.9), rgba(238, 242, 255, 0.85));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.15);
		font-size: 12px;
	}
	:global(.dark) .cs-box {
		background: linear-gradient(135deg, rgba(59, 39, 92, 0.3), rgba(30, 58, 138, 0.18));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.11);
	}
	.cs-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.cs-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.cs-meta {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 150px;
		flex: 1;
	}
	.cs-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.cs-top b {
		font-size: 13px;
		font-weight: 800;
	}
	.cs-badge {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(99, 102, 241, 0.13);
		color: #4338ca;
		font-size: 11px;
		font-weight: 700;
	}
	:global(.dark) .cs-badge {
		color: #c7d2fe;
	}
	.cs-combo {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(245, 158, 11, 0.2);
		color: #b45309;
		font-size: 11px;
		font-weight: 800;
	}
	:global(.dark) .cs-combo {
		color: #fcd34d;
	}
	.cs-meter {
		height: 5px;
		border-radius: 999px;
		background: rgba(42, 20, 64, 0.12);
		overflow: hidden;
	}
	:global(.dark) .cs-meter {
		background: rgba(255, 255, 255, 0.12);
	}
	.cs-meter i {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: linear-gradient(90deg, #818cf8, #34d399);
		transition: width 0.18s ease;
	}
	.cs-acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.cs-btn {
		min-height: 28px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11.5px;
		font-weight: 700;
	}
	.cs-claim {
		min-height: 28px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.cs-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .cs-done {
		color: #5eead4;
	}
	.cs-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.cs-card {
		display: flex;
		flex-direction: column;
		gap: 7px;
		padding: 9px 10px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.78);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.1);
	}
	:global(.dark) .cs-card {
		background: rgba(17, 24, 39, 0.52);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
	}
	.cs-card-head {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.cs-card-title {
		font-size: 13px;
		font-weight: 750;
		line-height: 1.35;
	}
	.cs-hint {
		font-size: 11px;
		color: #0f766e;
		font-weight: 650;
	}
	:global(.dark) .cs-hint {
		color: #5eead4;
	}
	.cs-folders {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.cs-folder {
		min-height: 30px;
		padding: 3px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.13);
		font-size: 11.5px;
		font-weight: 700;
		transition: background 0.14s ease;
	}
	.cs-folder:hover {
		background: rgba(255, 200, 61, 0.28);
	}
	.cs-folder.is-rec {
		background: #ffc83d;
		color: #2a1440;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.cs-folder:disabled {
		opacity: 0.5;
	}
	.cs-card-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 10px;
		font-size: 11px;
		color: var(--color-gray-500, #6b7280);
	}
	.cs-prog {
		margin-right: auto;
	}
	.cs-link {
		font-size: 11.5px;
		font-weight: 650;
		color: #0284c7;
	}
	:global(.dark) .cs-link {
		color: #38bdf8;
	}
	.cs-empty {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		font-weight: 650;
		color: #0f766e;
	}
	:global(.dark) .cs-empty {
		color: #5eead4;
	}
</style>
