<script lang="ts">
	// 任务收件箱 · 舰桥清舱值班 (TaskInboxModal.svelte):
	// Read-only Inbox Zero duty gauge inside the Task Inbox modal. Celebrates clearing all attention
	// and unread items and grants a once-daily duty reward.
	import { onMount } from 'svelte';
	import './play-bar.css';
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
		class="plb is-row isw not-prose halo-own-size"
		data-tone={sweep.tone}
		aria-label="舰桥清舱值班"
		data-halo-inbox-sweep={sweep.tone}
	>
		<img class="plb-icon" src={artUrl(sweep.isZero ? 'icon-trophy' : 'icon-crate')} alt="" />
		<div class="plb-text">
			<div class="plb-line">
				<b>{sweep.headline}</b>
			</div>
			<small>{sweep.subline}</small>
		</div>
		<div class="plb-row">
			{#if sweep.isZero}
				{#if claimed}
					<span class="plb-done" role="status" data-halo-sweep-done>
						✓ 今日已清舱{#if paid}<em>+{paid} 星币</em>{:else if stats.days > 0}<small>（累计 {stats.days} 天）</small>{/if}
					</span>
				{:else if owner}
					<button type="button" class="plb-btn is-gold" data-halo-sweep-claim on:click={claim}>
						领清舱奖
					</button>
				{/if}
			{:else if onFocusPending}
				<button type="button" class="plb-btn" data-halo-sweep-focus on:click={onFocusPending}>
					去清下一件 →
				</button>
			{/if}
		</div>
	</div>
{/if}

<style>
	.isw {
		margin: 0 20px 8px;
	}
</style>
