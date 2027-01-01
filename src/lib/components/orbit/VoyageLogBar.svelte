<script lang="ts">
	// 航线黑匣子 (ConversationDirectory.svelte):
	// Summarizes the active conversation branch and surfaces up to 3 high-signal waypoints
	// (latest report, densest code block reply, longest deep reply) for 1-tap navigation and
	// daily-capped logbook archiving rewards.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		analyzeVoyageRows,
		claimLogbookReward,
		logbookRewarded,
		type VoyageRowLike
	} from './voyage-log';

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
	<section class="vl-box not-prose halo-own-size" aria-label="航线黑匣子" data-halo-voyage-log>
		<header class="vl-head">
			<img class="vl-icon" src={artUrl('icon-book')} alt="" />
			<div class="vl-title">
				<b>航线黑匣子</b>
				<small>
					提问 {summary.userCount} · 回复 {summary.assistantCount}{#if summary.reportCount} · 报告 {summary.reportCount}{/if} · 收藏 {summary.keptCount} · 约 {summary.totalChars >= 1000 ? `${(summary.totalChars / 1000).toFixed(1)}k` : summary.totalChars} 字
				</small>
			</div>
			{#if rewarded}
				<span class="vl-done" role="status" data-halo-vl-done>
					✓ 已归档{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner && (jumped > 0 || excerpted || summary.waypoints.length > 0)}
				<button type="button" class="vl-claim" data-halo-vl-claim on:click={claim}>
					黑匣子归档
				</button>
			{/if}
		</header>

		{#if summary.waypoints.length}
			<div class="vl-points" role="group" aria-label="高能航点直达">
				{#each summary.waypoints as wp (wp.id)}
					<button
						type="button"
						class="vl-wp"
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

		{#if onStartExcerpt}
			<div class="vl-foot">
				<button type="button" class="vl-excerpt" data-halo-vl-excerpt on:click={startExcerpt}>
					✂️ 摘录高能片段留档
				</button>
			</div>
		{/if}
	</section>
{/if}

<style>
	.vl-box {
		display: flex;
		flex-direction: column;
		gap: 7px;
		padding: 9px 11px;
		border-radius: 12px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.92), rgba(224, 242, 254, 0.68));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .vl-box {
		background: linear-gradient(135deg, rgba(30, 41, 59, 0.72), rgba(49, 46, 129, 0.34));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.vl-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.vl-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.vl-title {
		display: flex;
		flex-direction: column;
		min-width: 0;
		flex: 1 1 160px;
	}
	.vl-title b {
		font-size: 12.5px;
		font-weight: 900;
		color: #2a1440;
	}
	:global(.dark) .vl-title b {
		color: #f5f3ff;
	}
	.vl-title small {
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .vl-title small {
		color: #cbd5e1;
	}
	.vl-claim,
	.vl-wp,
	.vl-excerpt {
		min-height: 36px;
		border-radius: 9px;
		cursor: pointer;
	}
	.vl-claim {
		padding: 0 10px;
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
	}
	.vl-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .vl-done {
		color: #5eead4;
	}
	.vl-done em {
		font-style: normal;
		color: #b45309;
	}
	.vl-points {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(170px, 100%), 1fr));
		gap: 6px;
	}
	.vl-wp {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 6px 8px;
		background: rgba(255, 255, 255, 0.8);
		border: 1px solid rgba(42, 20, 64, 0.14);
		color: #2a1440;
		text-align: left;
		min-width: 0;
	}
	:global(.dark) .vl-wp {
		background: rgba(15, 23, 42, 0.52);
		border-color: rgba(255, 255, 255, 0.14);
		color: #f3f4f6;
	}
	.vl-wp b {
		font-size: 11px;
		font-weight: 800;
	}
	.vl-wp span {
		width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11px;
		opacity: 0.78;
	}
	.vl-foot {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.vl-excerpt {
		padding: 0 10px;
		background: rgba(255, 255, 255, 0.8);
		border: 1px solid rgba(42, 20, 64, 0.16);
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 700;
	}
	:global(.dark) .vl-excerpt {
		background: rgba(30, 41, 59, 0.72);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
</style>
