<script lang="ts">
	// 星舰驾驶执照月报 (MyUsageCard.svelte — #388):
	// Converts real 30-day usage into a pilot license rank, flagship model badge, light-year
	// token distance, 1-click copyable monthly card, and strictly once-per-month stamp coins.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import {
		buildLicenseCardCopy,
		claimLicenseReward,
		evaluatePilotLicense,
		licenseRewarded,
		monthKeyOf,
		type UsageModelRow
	} from './pilot-license';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let messageCount = 0;
	export let totalTokens = 0;
	export let models: UsageModelRow[] = [];
	export let resolveName: ((modelId: string | null) => string) | undefined = undefined;
	export let owner = '';

	let ready = false;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: monthKey = monthKeyOf();
	$: license = evaluatePilotLicense({ messageCount, totalTokens, models, resolveName });
	$: rewarded = licenseRewarded($save, monthKey);

	function stampMonth() {
		if (!owner || messageCount <= 0 || rewarded) return;
		let earned = 0;
		change((s) => {
			earned = claimLicenseReward(s, monthKey, license.level);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'level' : 'gem');
		buzz(20);
	}

	async function copyCard() {
		const text = buildLicenseCardCopy(license, monthKey, messageCount, totalTokens);
		if (await copyToClipboard(text)) toast.success('已复制星舰月度航行卡');
		else toast.error('复制失败');
	}
</script>

{#if ready && messageCount > 0}
	<section
		class="pl-box not-prose halo-own-size"
		aria-label="星舰驾驶执照月报"
		data-halo-pilot-license={`lv-${license.level}`}
	>
		<header class="pl-head">
			<img class="pl-icon" src={artUrl('feat-voyage')} alt="" />
			<div class="pl-title">
				<b>Lv.{license.level} {license.rankTitle}</b>
				<span class="pl-month">{monthKey}</span>
				<small>主力座驾：{license.flagshipName}（{license.flagshipPct}%）· 等效航程 {license.lightYears} 光年</small>
			</div>
			{#if rewarded}
				<span class="pl-done" role="status" data-halo-pl-done>
					✓ 本月已签注{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner}
				<button type="button" class="pl-claim" data-halo-pl-claim on:click={stampMonth}>
					月度执照签注
				</button>
			{/if}
		</header>

		<div class="pl-prog">
			<div class="pl-track" aria-label="军衔升级进度">
				<span class="pl-fill" style:width={`${license.progressPct}%`}></span>
			</div>
			<small>{license.nextGoalText}</small>
		</div>

		<footer class="pl-foot">
			<button type="button" class="pl-copy" data-halo-pl-copy on:click={copyCard}>
				📋 复制月度航行卡
			</button>
		</footer>
	</section>
{/if}

<style>
	.pl-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		margin-top: 12px;
		padding: 11px 13px;
		border-radius: 13px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.94), rgba(224, 242, 254, 0.74));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .pl-box {
		background: linear-gradient(135deg, rgba(49, 46, 129, 0.34), rgba(30, 41, 59, 0.6));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.pl-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.pl-icon {
		width: 30px;
		height: 30px;
		flex: none;
		object-fit: contain;
	}
	.pl-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 3px 7px;
		min-width: 0;
		flex: 1 1 180px;
	}
	.pl-title b {
		font-size: 13px;
		font-weight: 900;
		color: #2a1440;
	}
	:global(.dark) .pl-title b {
		color: #f5f3ff;
	}
	.pl-title small {
		flex: 1 0 100%;
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .pl-title small {
		color: #cbd5e1;
	}
	.pl-month {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.38);
		color: #2a1440;
		font-family: ui-monospace, monospace;
		font-size: 10.5px;
		font-weight: 800;
	}
	:global(.dark) .pl-month {
		color: #fde68a;
	}
	.pl-claim,
	.pl-copy {
		min-height: 36px;
		padding: 0 10px;
		border-radius: 9px;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	.pl-claim {
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
	}
	.pl-copy {
		background: rgba(255, 255, 255, 0.85);
		border: 1px solid rgba(42, 20, 64, 0.16);
		color: #2a1440;
	}
	:global(.dark) .pl-copy {
		background: rgba(30, 41, 59, 0.72);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.pl-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .pl-done {
		color: #5eead4;
	}
	.pl-done em {
		font-style: normal;
		color: #b45309;
	}
	.pl-prog {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.pl-prog small {
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .pl-prog small {
		color: #cbd5e1;
	}
	.pl-track {
		height: 7px;
		border-radius: 999px;
		background: rgba(42, 20, 64, 0.1);
		overflow: hidden;
	}
	.pl-fill {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: linear-gradient(90deg, #38bdf8, #ffc83d);
	}
	.pl-foot {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
</style>
