<script lang="ts">
	// 任务收件箱 · 舰桥清舱值班 (TaskInboxModal.svelte):
	// Read-only Inbox Zero duty gauge inside the Task Inbox modal. Celebrates clearing all attention
	// and unread items and grants a once-daily duty reward.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import {
		analyzeInboxSweep,
		claimSweepReward,
		sweepClaimedToday,
		sweepStatsOf,
		type InboxSweepCounts
	} from './inbox-sweep';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let counts: InboxSweepCounts;
	export let owner = '';
	export let onFocusPending: (() => void) | undefined = undefined;

	let ready = false;
	let initialPending = -1;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: currentPending = Math.max(0, counts.attention) + Math.max(0, counts.unread);
	$: if (initialPending < 0 || currentPending > initialPending) {
		initialPending = currentPending;
	}
	$: sweep = analyzeInboxSweep(counts, Math.max(0, initialPending));
	$: cleared = Math.max(0, initialPending - currentPending);
	$: claimed = sweepClaimedToday($save);
	$: stats = sweepStatsOf($save);

	function claim() {
		if (!sweep.isZero || claimed || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimSweepReward(s, cleared);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(20);
	}
</script>

{#if ready}
	<div
		class="isw-bar not-prose halo-own-size"
		data-tone={sweep.tone}
		aria-label="舰桥清舱值班"
		data-halo-inbox-sweep={sweep.tone}
	>
		<img class="isw-icon" src={artUrl(sweep.isZero ? 'icon-trophy' : 'icon-crate')} alt="" />
		<div class="isw-body">
			<div class="isw-top">
				<b>{sweep.headline}</b>
			</div>
			<small>{sweep.subline}</small>
		</div>
		<div class="isw-act">
			{#if sweep.isZero}
				{#if claimed}
					<span class="isw-done" role="status" data-halo-sweep-done>
						✓ 今日已清舱{#if paid}<em>+{paid} 星币</em>{:else if stats.days > 0}<small>（累计 {stats.days} 天）</small>{/if}
					</span>
				{:else if owner}
					<button type="button" class="isw-claim" data-halo-sweep-claim on:click={claim}>
						领清舱奖
					</button>
				{/if}
			{:else if onFocusPending}
				<button type="button" class="isw-go" data-halo-sweep-focus on:click={onFocusPending}>
					去清下一件 →
				</button>
			{/if}
		</div>
	</div>
{/if}

<style>
	.isw-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
		margin: 0 20px 8px;
		padding: 8px 11px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.88), rgba(240, 249, 255, 0.82));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.13);
		font-size: 12px;
	}
	:global(.dark) .isw-bar {
		background: linear-gradient(135deg, rgba(56, 42, 86, 0.28), rgba(14, 116, 144, 0.16));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
	}
	.isw-bar[data-tone='clear'] {
		background: linear-gradient(135deg, rgba(236, 253, 245, 0.92), rgba(255, 251, 235, 0.88));
	}
	:global(.dark) .isw-bar[data-tone='clear'] {
		background: linear-gradient(135deg, rgba(16, 185, 129, 0.18), rgba(250, 204, 21, 0.1));
	}
	.isw-icon {
		width: 24px;
		height: 24px;
		flex: none;
		object-fit: contain;
	}
	.isw-body {
		display: flex;
		flex-direction: column;
		gap: 2px;
		min-width: 160px;
		flex: 1;
	}
	.isw-top b {
		font-size: 12.5px;
		font-weight: 800;
	}
	.isw-body small {
		font-size: 11px;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .isw-body small {
		color: var(--color-gray-300, #d1d5db);
	}
	.isw-act {
		flex: none;
	}
	.isw-claim {
		min-height: 28px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.isw-go {
		min-height: 28px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.15);
		font-size: 11.5px;
		font-weight: 700;
	}
	.isw-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .isw-done {
		color: #5eead4;
	}
	.isw-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.isw-done small {
		font-weight: 500;
		opacity: 0.75;
	}
</style>
