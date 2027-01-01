<script lang="ts">
	// 尘封星库考古台 (ArchivedChatsModal.svelte):
	// Lets the user unearth a random archived conversation from the loaded page to revisit
	// or explicitly restore via the modal's existing handler — zero auto-edits or deletes.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import {
		analyzeArchivePage,
		archiveDigRewarded,
		claimArchiveDigReward,
		pickRelicChat,
		type ArchivedChatLike
	} from './archive-dig';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let chats: ArchivedChatLike[] = [];
	export let total = 0;
	export let owner = '';
	export let onRestore: ((chatId: string) => void) | undefined = undefined;

	let ready = false;
	let relic: ArchivedChatLike | null = null;
	let paid = 0;
	let drawSeed = 0.27;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: summary = analyzeArchivePage(chats, total);
	$: if (relic && !chats.some((c) => c.id === relic?.id)) {
		relic = null;
	}
	$: rewarded = relic ? archiveDigRewarded($save, relic.id) : false;

	function dig() {
		if (!chats.length) return;
		drawSeed = (drawSeed + 0.37) % 1;
		relic = pickRelicChat(chats, relic?.id || '', drawSeed);
		paid = 0;
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function claim(recalled: boolean) {
		if (!owner || !relic || archiveDigRewarded($save, relic.id)) return;
		let earned = 0;
		change((s) => {
			earned = claimArchiveDigReward(s, relic!.id, recalled);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}

	function restoreRelic() {
		if (!relic || !onRestore) return;
		const targetId = relic.id;
		claim(true);
		onRestore(targetId);
	}

	function formatDate(ts?: number | null): string {
		if (!ts) return '历史记录';
		return new Date(ts * 1000).toLocaleDateString();
	}
</script>

{#if ready && chats.length > 0}
	<section class="ad-box not-prose halo-own-size" aria-label="尘封星库考古台" data-halo-archive-dig>
		<header class="ad-head">
			<img class="ad-icon" src={artUrl('icon-chest')} alt="" />
			<div class="ad-title">
				<b>尘封星库考古</b>
				<span class="ad-badge">{summary.rankLabel}</span>
				<small>星库藏量 {summary.totalCount} 条 · {summary.spanLabel}</small>
			</div>
			<button type="button" class="ad-dig" data-halo-ad-dig on:click={dig}>
				🏺 {relic ? '再挖一条' : '盲挖旧记忆'}
			</button>
		</header>

		{#if relic}
			<div class="ad-relic" data-halo-ad-relic={relic.id}>
				<div class="ad-relic-main">
					<b>{relic.title || '未命名对话'}</b>
					<small>归档于 {formatDate(relic.created_at)}</small>
				</div>
				<div class="ad-ops">
					<a
						class="ad-link"
						href={`/c/${encodeURIComponent(relic.id)}`}
						target="_blank"
						rel="noopener noreferrer"
						data-halo-ad-open
						on:click={() => claim(false)}
					>
						打开重温 ↗
					</a>
					{#if onRestore}
						<button type="button" class="ad-btn" data-halo-ad-restore on:click={restoreRelic}>
							召回列表
						</button>
					{/if}
					{#if rewarded}
						<span class="ad-done" role="status" data-halo-ad-done>
							✓ 已考古{#if paid}<em>+{paid} 星币</em>{/if}
						</span>
					{:else if owner}
						<button type="button" class="ad-claim" data-halo-ad-claim on:click={() => claim(false)}>
							考古打卡
						</button>
					{/if}
				</div>
			</div>
		{/if}
	</section>
{/if}

<style>
	.ad-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-bottom: 10px;
		padding: 10px 12px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.92), rgba(254, 243, 199, 0.72));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .ad-box {
		background: linear-gradient(135deg, rgba(66, 32, 6, 0.34), rgba(30, 41, 59, 0.56));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.ad-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.ad-icon {
		width: 26px;
		height: 26px;
		flex: none;
		object-fit: contain;
	}
	.ad-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 3px 7px;
		min-width: 0;
		flex: 1 1 180px;
	}
	.ad-title b {
		font-size: 12.5px;
		font-weight: 900;
		color: #2a1440;
	}
	:global(.dark) .ad-title b {
		color: #fef3c7;
	}
	.ad-title small {
		flex: 1 0 100%;
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .ad-title small {
		color: #cbd5e1;
	}
	.ad-badge {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.38);
		color: #2a1440;
		font-size: 10.5px;
		font-weight: 800;
	}
	:global(.dark) .ad-badge {
		color: #fde68a;
	}
	.ad-dig,
	.ad-btn,
	.ad-claim,
	.ad-link {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-height: 36px;
		padding: 0 10px;
		border-radius: 9px;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
		text-decoration: none;
	}
	.ad-dig {
		background: #2a1440;
		border: none;
		color: #fff8e6;
	}
	:global(.dark) .ad-dig {
		background: #ffc83d;
		color: #2a1440;
	}
	.ad-relic {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 8px 10px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.8);
	}
	:global(.dark) .ad-relic {
		background: rgba(15, 23, 42, 0.56);
	}
	.ad-relic-main {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1 1 180px;
	}
	.ad-relic-main b {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 12.5px;
	}
	.ad-relic-main small {
		font-size: 11px;
		opacity: 0.72;
	}
	.ad-ops {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.ad-link,
	.ad-btn {
		background: rgba(255, 255, 255, 0.9);
		border: 1px solid rgba(42, 20, 64, 0.16);
		color: #2a1440;
	}
	:global(.dark) .ad-link,
	:global(.dark) .ad-btn {
		background: rgba(30, 41, 59, 0.75);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.ad-claim {
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
	}
	.ad-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .ad-done {
		color: #5eead4;
	}
	.ad-done em {
		font-style: normal;
		color: #b45309;
	}
</style>
