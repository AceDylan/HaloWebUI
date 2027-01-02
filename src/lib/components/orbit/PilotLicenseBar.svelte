<script lang="ts">
	// 星舰驾驶执照月报 (MyUsageCard.svelte — #388):
	// Converts real 30-day usage into a pilot license rank, flagship model badge, light-year
	// token distance and a 1-click copyable monthly card. The month is stamped when one looks at it;
	// it brings no coins, since there is nothing to do for it.
	import { onMount, tick } from 'svelte';
	import './play-bar.css';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		buildLicenseCardCopy,
		evaluatePilotLicense,
		fleetBreakdownOf,
		licenseMonthsOf,
		licenseStatsOf,
		monthKeyOf,
		stampLicense,
		type UsageModelRow
	} from './pilot-license';
	import { change, closeSave, openSave, save } from './save';

	const open = foldOf('pilot-license-bar');

	export let messageCount = 0;
	export let totalTokens = 0;
	export let models: UsageModelRow[] = [];
	export let resolveName: ((modelId: string | null) => string) | undefined = undefined;
	export let owner = '';

	let ready = false;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: monthKey = monthKeyOf();
	$: stats = licenseStatsOf($save);
	$: months = stats.months;
	$: stamps = licenseMonthsOf($save, 6);
	$: fleet = fleetBreakdownOf(models, messageCount, resolveName, 3);
	$: license = evaluatePilotLicense({ messageCount, totalTokens, models, resolveName });
	$: if (ready && owner && messageCount > 0 && !$save.own.includes(`lic.${monthKey}`)) void stamp();
	async function stamp() {
		await tick();
		if (!$save.own.includes(`lic.${monthKey}`)) change((s) => stampLicense(s, monthKey, license.level));
	}

	async function copyCard() {
		const text = buildLicenseCardCopy(license, monthKey, messageCount, totalTokens);
		if (await copyToClipboard(text)) toast.success('已复制星舰月度航行卡');
		else toast.error('复制失败');
	}
</script>

{#if ready && messageCount > 0 && !$offPlays.has('pilot-license')}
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
			<button
				type="button"
				class="plb-btn"
				data-halo-pl-open-mastery
				title="进星港舰长手册看全部星港成长进度"
				on:click={() => void launch('mastery')}
			>
				舰长手册 ›
			</button>
			<FoldButton open={$open} label="执照" toggle={open.toggle} />
			<PlayOff id="pilot-license" />
		</header>

		{#if $open}
		<div class="plb-row">
			<div class="plb-meter" aria-label="军衔升级进度">
				<span style:width={`${license.progressPct}%`}></span>
			</div>
			<small>{license.nextGoalText}</small>
		</div>

		{#if fleet.length > 0}
			<div class="plb-row" data-halo-pl-fleet>
				{#each fleet as ship (ship.id)}
					<span class="plb-chip">{ship.name} {ship.pct}%</span>
				{/each}
			</div>
		{/if}

		{#if stamps.length > 0}
			<div class="plb-row" data-halo-pl-stamps>
				<span class="plb-note">历史印章{#if stats.maxLevel > 0}（最高 Lv.{stats.maxLevel}）{/if}：</span>
				{#each stamps as m (m)}
					<span class="plb-tag">{m}</span>
				{/each}
			</div>
		{/if}

		<div class="plb-row">
			<button type="button" class="plb-btn" data-halo-pl-copy on:click={copyCard}>
				复制月度航行卡
			</button>
			{#if months > 1}<span class="plb-note">记过 {months} 个月</span>{/if}
		</div>
		{/if}
	</section>
{/if}
