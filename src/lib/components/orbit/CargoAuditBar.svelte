<script lang="ts">
	// 星港货舱盘点师 (/workspace/files):
	// Displays cargo composition and actionable tidying clues (oversized, duplicates, unstarred AI
	// works) with explicit 1-tap select/star callbacks — zero auto-deletes or silent edits.
	import { onMount } from 'svelte';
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
	<section class="ca-box not-prose halo-own-size" aria-label="星港货舱盘点师" data-halo-cargo-audit>
		<header class="ca-head">
			<img class="ca-icon" src={artUrl('bld-cargo-0')} alt="" />
			<div class="ca-title">
				<b>星港货舱盘点</b>
				<span class="ca-badge">{report.statusBadge}</span>
				<small>
					已载 {report.loadedCount} / {report.totalCount} 份 · {formatCargoBytes(report.knownBytes)} · AI 生成 {report.generatedCount} · 上传 {report.uploadedCount} · ★ {report.favoriteCount}{#if filtered}（当前为筛选视图）{/if}
				</small>
			</div>
			{#if rewarded}
				<span class="ca-done" role="status" data-halo-ca-done>
					✓ 今日已巡检{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
			{:else if owner}
				<button type="button" class="ca-claim" data-halo-ca-claim on:click={settle}>
					{touched > 0 ? `盘点打卡（已理 ${touched} 份）` : '完成今日货舱巡检'}
				</button>
			{/if}
		</header>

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
			<div class="ca-legend">
				{#each report.slices as slice (slice.key)}
					<span class="ca-chip" data-cat={slice.key}>
						{slice.label} {slice.count}（{slice.pct}%）
					</span>
				{/each}
			</div>
		{/if}

		<p class="ca-summary">{report.summary}</p>

		{#if report.largeFiles.length || report.duplicateFiles.length || report.unstarredGenerated.length}
			<div class="ca-actions">
				{#if report.largeFiles.length && onSelectFiles}
					<button
						type="button"
						class="ca-btn"
						data-halo-ca-large
						on:click={() => pickGroup(report.largeFiles)}
					>
						📦 选中大件（{report.largeFiles.length}）
					</button>
				{/if}
				{#if report.duplicateFiles.length && onSelectFiles}
					<button
						type="button"
						class="ca-btn"
						data-halo-ca-dup
						on:click={() => pickGroup(report.duplicateFiles)}
					>
						🔍 选中同名项（{report.duplicateFiles.length}）
					</button>
				{/if}
				{#if report.unstarredGenerated.length && onStarFiles}
					<button
						type="button"
						class="ca-btn is-accent"
						data-halo-ca-star
						on:click={() => starGroup(report.unstarredGenerated)}
					>
						★ 收藏近期 AI 作品（{report.unstarredGenerated.length}）
					</button>
				{/if}
			</div>
		{/if}
	</section>
{/if}

<style>
	.ca-box {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 11px 13px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.92), rgba(224, 242, 254, 0.72));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.14);
		font-size: 12px;
	}
	:global(.dark) .ca-box {
		background: linear-gradient(135deg, rgba(30, 41, 59, 0.75), rgba(49, 46, 129, 0.32));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.ca-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 9px;
	}
	.ca-icon {
		width: 30px;
		height: 30px;
		flex: none;
		object-fit: contain;
	}
	.ca-title {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 7px;
		min-width: 0;
		flex: 1 1 200px;
	}
	.ca-title b {
		font-size: 13px;
		font-weight: 900;
		color: #2a1440;
	}
	:global(.dark) .ca-title b {
		color: #f5f3ff;
	}
	.ca-title small {
		flex: 1 0 100%;
		font-size: 11px;
		color: #4b5563;
	}
	:global(.dark) .ca-title small {
		color: #cbd5e1;
	}
	.ca-badge {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.35);
		color: #2a1440;
		font-size: 10.5px;
		font-weight: 800;
	}
	:global(.dark) .ca-badge {
		color: #fde68a;
	}
	.ca-claim,
	.ca-btn {
		min-height: 36px;
		padding: 0 11px;
		border-radius: 10px;
		font-size: 11.5px;
		font-weight: 700;
		cursor: pointer;
	}
	.ca-claim {
		background: #ffc83d;
		border: 1.5px solid #2a1440;
		color: #2a1440;
	}
	.ca-done {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		font-weight: 800;
		color: #0f766e;
	}
	:global(.dark) .ca-done {
		color: #5eead4;
	}
	.ca-done em {
		font-style: normal;
		color: #b45309;
	}
	.ca-bar {
		display: flex;
		gap: 2px;
		height: 8px;
		border-radius: 999px;
		overflow: hidden;
		background: rgba(42, 20, 64, 0.08);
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
	.ca-seg[data-cat='archive'] {
		background: #64748b;
	}
	.ca-legend {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.ca-chip {
		padding: 2px 7px;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.72);
		color: #374151;
		font-size: 11px;
		font-weight: 600;
	}
	:global(.dark) .ca-chip {
		background: rgba(15, 23, 42, 0.55);
		color: #e5e7eb;
	}
	.ca-summary {
		margin: 0;
		font-size: 11.5px;
		color: #374151;
	}
	:global(.dark) .ca-summary {
		color: #cbd5e1;
	}
	.ca-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 7px;
	}
	.ca-btn {
		background: rgba(255, 255, 255, 0.85);
		border: 1px solid rgba(42, 20, 64, 0.16);
		color: #2a1440;
	}
	:global(.dark) .ca-btn {
		background: rgba(30, 41, 59, 0.72);
		border-color: rgba(255, 255, 255, 0.16);
		color: #f3f4f6;
	}
	.ca-btn.is-accent {
		background: #2a1440;
		border-color: #2a1440;
		color: #fff8e6;
	}
	:global(.dark) .ca-btn.is-accent {
		background: #ffc83d;
		border-color: #ffc83d;
		color: #2a1440;
	}
</style>
