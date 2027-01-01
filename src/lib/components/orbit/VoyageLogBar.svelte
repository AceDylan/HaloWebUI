<script lang="ts">
	// 航线黑匣子 (ConversationDirectory.svelte):
	// Summarizes the active conversation branch and surfaces up to 3 high-signal waypoints
	// (latest report, densest code block reply, longest deep reply) for 1-tap navigation and
	// daily-capped logbook archiving rewards.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		analyzeVoyageRows,
		claimLogbookReward,
		logbookRewarded,
		type VoyageRowLike
	} from './voyage-log';

	const open = foldOf('voyage-log-bar');

	export let chatId = '';
	export let rows: VoyageRowLike[] = [];
	export let owner = '';
	export let onJump: ((id: string) => void) | undefined = undefined;
	export let onStartExcerpt: (() => void) | undefined = undefined;

	let ready = false;
	let jumped = 0;
	let excerpted = false;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: summary = analyzeVoyageRows(rows);
	$: chatKey = chatId || `branch-${summary.total}-${summary.totalChars}`;
	$: rewarded = logbookRewarded($save, chatKey);

	function jumpTo(id: string) {
		jumped += 1;
		setMuted($save.pref.mute === true);
		play('tap');
		onJump?.(id);
	}

	function startExcerpt() {
		excerpted = true;
		setMuted($save.pref.mute === true);
		play('tap');
		onStartExcerpt?.();
	}

	function claim() {
		if (!owner || !summary.eligible || rewarded) return;
		let earned = 0;
		change((s) => {
			earned = claimLogbookReward(s, chatKey, Math.max(1, jumped || summary.waypoints.length), excerpted);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(16);
	}
</script>

{#if ready && summary.eligible}
	<section class="plb not-prose halo-own-size" aria-label="航线黑匣子" data-halo-voyage-log>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-book')} alt="" />
			<div class="plb-text">
				<b>航线黑匣子</b>
				<small>
					提问 {summary.userCount} · 回复 {summary.assistantCount}{#if summary.reportCount} · 报告 {summary.reportCount}{/if} · 收藏 {summary.keptCount} · 约 {summary.totalChars >= 1000 ? `${(summary.totalChars / 1000).toFixed(1)}k` : summary.totalChars} 字
				</small>
			</div>
			<FoldButton open={$open} label="航点" toggle={open.toggle} />
		</header>

		{#if $open}
		{#if summary.waypoints.length}
			<div class="plb-list" role="group" aria-label="高能航点直达">
				{#each summary.waypoints as wp (wp.id)}
					<button
						type="button"
						class="plb-item"
						data-halo-vl-wp={wp.kind}
						title={wp.preview}
						on:click={() => jumpTo(wp.id)}
					>
						<b>{wp.badge}</b>
						<span>{wp.preview}</span>
					</button>
				{/each}
			</div>
		{/if}

		<div class="plb-row">
			{#if onStartExcerpt}
				<button type="button" class="plb-btn" data-halo-vl-excerpt on:click={startExcerpt}>
					摘录高能片段留档
				</button>
			{/if}
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-vl-done>
					✓ 已归档{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner && (jumped > 0 || excerpted || summary.waypoints.length > 0)}
				<button type="button" class="plb-btn is-gold" data-halo-vl-claim on:click={claim}>
					黑匣子归档
				</button>
			{/if}
		</div>
		{/if}
	</section>
{/if}

<style>
	.plb-item span {
		flex: 1 1 200px;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
</style>
