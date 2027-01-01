<script lang="ts">
	// 尘封星库考古台 (ArchivedChatsModal.svelte):
	// Lets the user unearth a random archived conversation from the loaded page to revisit
	// or explicitly restore via the modal's existing handler — zero auto-edits or deletes.
	import { onMount } from 'svelte';
	import './play-bar.css';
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
	<section class="plb not-prose halo-own-size" aria-label="尘封星库考古台" data-halo-archive-dig>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-chest')} alt="" />
			<div class="plb-text">
				<b>尘封星库考古</b>
				<span class="plb-tag">{summary.rankLabel}</span>
				<small>星库藏量 {summary.totalCount} 条 · {summary.spanLabel}</small>
			</div>
			<button type="button" class="plb-btn" data-halo-ad-dig on:click={dig}>
				{relic ? '再挖一条' : '盲挖旧记忆'}
			</button>
		</header>

		{#if relic}
			<div class="plb-item" data-halo-ad-relic={relic.id}>
				<div class="plb-grow">
					<b>{relic.title || '未命名对话'}</b>
					<small>归档于 {formatDate(relic.created_at)}</small>
				</div>
				<div class="plb-row">
					<a
						class="plb-btn"
						href={`/c/${encodeURIComponent(relic.id)}`}
						target="_blank"
						rel="noopener noreferrer"
						data-halo-ad-open
						on:click={() => claim(false)}
					>
						打开重温 ↗
					</a>
					{#if onRestore}
						<button type="button" class="plb-btn" data-halo-ad-restore on:click={restoreRelic}>
							召回列表
						</button>
					{/if}
					{#if rewarded}
						<span class="plb-done" role="status" data-halo-ad-done>
							✓ 已考古{#if paid}<em>+{paid} 星币</em>{/if}
						</span>
					{:else if owner}
						<button type="button" class="plb-btn is-gold" data-halo-ad-claim on:click={() => claim(false)}>
							考古打卡
						</button>
					{/if}
				</div>
			</div>
		{/if}
	</section>
{/if}
