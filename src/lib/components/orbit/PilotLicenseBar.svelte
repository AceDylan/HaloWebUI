<script lang="ts">
	// 星舰驾驶执照月报 (MyUsageCard.svelte — #388):
	// Converts real 30-day usage into a pilot license rank, flagship model badge, light-year
	// token distance, 1-click copyable monthly card, and strictly once-per-month stamp coins.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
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

	const open = foldOf('pilot-license-bar');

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
		class="plb not-prose halo-own-size"
		aria-label="星舰驾驶执照月报"
		data-halo-pilot-license={`lv-${license.level}`}
	>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('feat-voyage')} alt="" />
			<div class="plb-text">
				<b>Lv.{license.level} {license.rankTitle}</b>
				<span class="plb-tag">{monthKey}</span>
				<small>主力座驾：{license.flagshipName}（{license.flagshipPct}%）· 等效航程 {license.lightYears} 光年</small>
			</div>
			<FoldButton open={$open} label="执照" toggle={open.toggle} />
		</header>

		{#if $open}
		<div class="plb-row">
			<div class="plb-meter" aria-label="军衔升级进度">
				<span style:width={`${license.progressPct}%`}></span>
			</div>
			<small>{license.nextGoalText}</small>
		</div>

		<div class="plb-row">
			<button type="button" class="plb-btn" data-halo-pl-copy on:click={copyCard}>
				复制月度航行卡
			</button>
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-pl-done>
					✓ 本月已签注{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner}
				<button type="button" class="plb-btn is-gold" data-halo-pl-claim on:click={stampMonth}>
					月度执照签注
				</button>
			{/if}
		</div>
		{/if}
	</section>
{/if}
