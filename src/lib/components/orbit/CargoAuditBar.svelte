<script lang="ts">
	// 星港货舱盘点师 (/workspace/files):
	// Displays cargo composition and actionable tidying clues (oversized, duplicates, unstarred AI
	// works) with explicit 1-tap select/star callbacks — zero auto-deletes or silent edits.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
	import { artUrl } from './art';
	import {
		auditCargoFiles,
		cargoAuditRewarded,
		claimCargoAuditReward,
		formatCargoBytes,
		type CargoFileLike
	} from './cargo-audit';
	import { dayKey } from './rand';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	const open = foldOf('cargo-audit-bar');

	export let files: CargoFileLike[] = [];
	export let totalCount = 0;
	export let totalBytes = 0;
	export let filtered = false;
	export let owner = '';
	export let onSelectFiles: ((rows: CargoFileLike[]) => void) | undefined = undefined;
	export let onStarFiles: ((ids: string[]) => void) | undefined = undefined;

	let ready = false;
	let touched = 0;
	let paid = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: report = auditCargoFiles(files, totalCount, totalBytes);
	$: todayKey = dayKey();
	$: rewarded = cargoAuditRewarded($save, todayKey);

	function pickGroup(rows: CargoFileLike[]) {
		if (!rows.length) return;
		touched += rows.length;
		onSelectFiles?.(rows);
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function starGroup(rows: CargoFileLike[]) {
		if (!rows.length) return;
		touched += rows.length;
		onStarFiles?.(rows.map((r) => r.id));
		setMuted($save.pref.mute === true);
		play('gem');
	}

	function settle() {
		if (!owner || rewarded || !report.loadedCount) return;
		let earned = 0;
		change((s) => {
			earned = claimCargoAuditReward(s, todayKey, Math.max(1, touched || report.loadedCount));
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(18);
	}
</script>

{#if ready && report.loadedCount > 0}
	<section class="plb not-prose halo-own-size" aria-label="星港货舱盘点师" data-halo-cargo-audit>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('bld-cargo-0')} alt="" />
			<div class="plb-text">
				<b>星港货舱盘点</b>
				<span class="plb-tag">{report.statusBadge}</span>
				<small>
					已载 {report.loadedCount} / {report.totalCount} 份 · {formatCargoBytes(report.knownBytes)} · AI 生成 {report.generatedCount} · 上传 {report.uploadedCount} · ★ {report.favoriteCount}{#if filtered}（当前为筛选视图）{/if}
				</small>
			</div>
			<FoldButton open={$open} label="盘点" toggle={open.toggle} />
		</header>

		{#if $open}
		{#if report.slices.length}
			<div class="ca-bar" aria-label="货舱类型占比">
				{#each report.slices as slice (slice.key)}
					<span
						class="ca-seg"
						data-cat={slice.key}
						style:flex={`${Math.max(slice.count, 1)} 1 0`}
						title={`${slice.label} ${slice.count} 份（${slice.pct}%）`}
					></span>
				{/each}
			</div>
			<div class="plb-row">
				{#each report.slices as slice (slice.key)}
					<span class="plb-chip" data-cat={slice.key}>
						{slice.label} {slice.count}（{slice.pct}%）
					</span>
				{/each}
			</div>
		{/if}

		<p class="plb-note">{report.summary}</p>

		<div class="plb-row">
			{#if report.largeFiles.length && onSelectFiles}
				<button
					type="button"
					class="plb-btn"
					data-halo-ca-large
					on:click={() => pickGroup(report.largeFiles)}
				>
					选中大件（{report.largeFiles.length}）
				</button>
			{/if}
			{#if report.duplicateFiles.length && onSelectFiles}
				<button
					type="button"
					class="plb-btn"
					data-halo-ca-dup
					on:click={() => pickGroup(report.duplicateFiles)}
				>
					选中同名项（{report.duplicateFiles.length}）
				</button>
			{/if}
			{#if report.unstarredGenerated.length && onStarFiles}
				<button
					type="button"
					class="plb-btn is-main"
					data-halo-ca-star
					on:click={() => starGroup(report.unstarredGenerated)}
				>
					收藏近期 AI 作品（{report.unstarredGenerated.length}）
				</button>
			{/if}
			{#if rewarded}
				<span class="plb-done" role="status" data-halo-ca-done>
					✓ 今日已巡检{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner}
				<button type="button" class="plb-btn is-gold" data-halo-ca-claim on:click={settle}>
					{touched > 0 ? `盘点打卡（已理 ${touched} 份）` : '完成今日货舱巡检'}
				</button>
			{/if}
		</div>
		{/if}
	</section>
{/if}

<style>
	.ca-bar {
		display: flex;
		height: 7px;
		gap: 2px;
		overflow: hidden;
		border-radius: 999px;
	}
	.ca-seg {
		background: #64748b;
	}
	.ca-seg[data-cat='image'] {
		background: #38bdf8;
	}
	.ca-seg[data-cat='video'] {
		background: #a855f7;
	}
	.ca-seg[data-cat='audio'] {
		background: #f59e0b;
	}
	.ca-seg[data-cat='document'] {
		background: #10b981;
	}
</style>
