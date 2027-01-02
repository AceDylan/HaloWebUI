<script lang="ts">
	// 星港货舱盘点师 (/workspace/files):
	// Displays cargo composition and actionable tidying clues (oversized, duplicates, unstarred AI
	// works) with explicit 1-tap select/star callbacks — zero auto-deletes or silent edits.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import FoldButton from './FoldButton.svelte';
	import { foldOf } from './fold';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		auditCargoFiles,
		cargoAuditRewarded,
		cargoRankOf,
		cargoRedundantBytes,
		claimCargoAuditReward,
		filesOfCargoCategory,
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
	$: redundantBytes = cargoRedundantBytes(files);
	$: rank = cargoRankOf($save);
	$: todayKey = dayKey();
	$: rewarded = cargoAuditRewarded($save, todayKey);

	function pickGroup(rows: CargoFileLike[]) {
		if (!rows.length) return;
		onSelectFiles?.(rows);
		setMuted($save.pref.mute === true);
		play('tap');
	}

	function starGroup(rows: CargoFileLike[]) {
		if (!rows.length) return;
		onStarFiles?.(rows.map((r) => r.id));
		let earned = 0;
		// what was really tidied, not what was looked at
		if (owner && !rewarded)
			change((s) => {
				earned = claimCargoAuditReward(s, todayKey, rows.length);
			});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'gem');
		buzz(18);
	}
</script>

{#if ready && report.loadedCount > 0 && !$offPlays.has('cargo-audit')}
	<section class="plb not-prose halo-own-size" aria-label="星港货舱盘点师" data-halo-cargo-audit>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('bld-cargo-0')} alt="" />
			<div class="plb-text">
				<div class="plb-line">
					<b>星港货舱盘点</b>
					<span class="plb-tag">{report.statusBadge}</span>
					{#if rank.days > 0}
						<span class="plb-chip" data-halo-ca-rank>{rank.title} · {rank.days} 天</span>
					{/if}
				</div>
				<small>
					已载 {report.loadedCount} / {report.totalCount} 份 · {formatCargoBytes(report.knownBytes)} · AI 生成 {report.generatedCount} · 上传 {report.uploadedCount} · ★ {report.favoriteCount}{#if filtered}（当前为筛选视图）{/if}
				</small>
			</div>
			<button type="button" class="plb-btn" data-halo-ca-open-port title="去星港大厅和指挥台" on:click={() => void launch('port')}>星港 ›</button>
			<FoldButton open={$open} label="盘点" toggle={open.toggle} />
			<PlayOff id="cargo-audit" />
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
					{#if onSelectFiles}
						<button
							type="button"
							class="plb-pick"
							data-cat={slice.key}
							data-halo-ca-cat={slice.key}
							title={`一键选中全部${slice.label}（${slice.count} 份）`}
							on:click={() => pickGroup(filesOfCargoCategory(files, slice.key))}
						>
							{slice.label} {slice.count}（{slice.pct}%）
						</button>
					{:else}
						<span class="plb-chip" data-cat={slice.key}>
							{slice.label} {slice.count}（{slice.pct}%）
						</span>
					{/if}
				{/each}
				{#if redundantBytes > 0}
					<span class="plb-chip is-warn" data-halo-ca-redundant>
						重复可省约 {formatCargoBytes(redundantBytes)}
					</span>
				{/if}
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
					选中重复件（{report.duplicateFiles.length}）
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
					✓ 今天理过了{#if paid}<em>+{paid} 星币</em>{/if}
				</span>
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
