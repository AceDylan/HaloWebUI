<script lang="ts">
	// 协作台 · 验船安检清单 (ChangesView.svelte): highlights risky files first, lets the user stamp
	// ✓ 放行 / ⚠ 标疑 on changed files while reviewing diffs, generates a structured rework prompt
	// for flagged files (copy or handoff — never auto-sends), and rewards thorough pre-ship review.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils';
	import { artUrl } from './art';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import {
		buildInspectItems,
		buildReworkPrompt,
		claimInspectReward,
		inspectRewarded,
		inspectSummaryOf,
		loadInspectMarks,
		saveInspectMarks,
		type ChangeFileLike,
		type InspectMark,
		type InspectVerdict
	} from './ship-inspect';

	export let teamId: string;
	export let projectName = '';
	export let branch = '';
	export let files: ChangeFileLike[] = [];
	export let owner = '';
	export let onInspectFile: ((path: string) => void) | undefined = undefined;

	let ready = false;
	let expanded = false;
	let showAll = false;
	let marks: Record<string, InspectMark> = {};
	let loadedTeam = '';
	let paid = 0;

	function hydrate(id: string) {
		if (!id || id === loadedTeam) return;
		loadedTeam = id;
		marks = loadInspectMarks(id);
		paid = 0;
	}

	onMount(() => {
		hydrate(teamId);
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: hydrate(teamId);
	$: items = buildInspectItems(files, marks);
	$: summary = inspectSummaryOf(items);
	$: rewarded = inspectRewarded($save, teamId);
	$: pct = summary.target ? Math.min(100, Math.round((summary.checked / summary.target) * 100)) : 0;
	$: visibleItems = showAll ? items : items.slice(0, Math.max(4, summary.highTotal));
	$: reworkText = buildReworkPrompt(projectName, branch, items);

	function stamp(path: string, verdict: InspectVerdict) {
		const prev = marks[path];
		const nextVerdict: InspectVerdict = prev?.verdict === verdict ? 'pending' : verdict;
		marks = {
			...marks,
			[path]: { verdict: nextVerdict, note: nextVerdict === 'flag' ? prev?.note ?? '' : '' }
		};
		saveInspectMarks(teamId, marks);
		setMuted($save.pref.mute === true);
		play(nextVerdict === 'flag' ? 'snap' : 'tap');
		buzz(14);
	}

	function setNote(path: string, note: string) {
		marks = {
			...marks,
			[path]: { verdict: 'flag', note: note.slice(0, 120) }
		};
		saveInspectMarks(teamId, marks);
	}

	function settle() {
		if (!summary.readyToSettle || rewarded || !owner) return;
		let earned = 0;
		change((s) => {
			earned = claimInspectReward(s, teamId, items);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(24);
	}

	async function copyRework() {
		if (!reworkText) return;
		if (await copyToClipboard(reworkText)) toast.success('已复制标疑返工清单');
		else toast.error('复制失败，请手动选中');
	}
</script>

{#if ready && files.length > 0}
	<section class="si-card not-prose halo-own-size" aria-label="验船安检清单" data-halo-ship-inspect={teamId}>
		<header class="si-head">
			<img class="si-icon" src={artUrl('icon-shield')} alt="" />
			<div class="si-title-wrap">
				<div class="si-top">
					<b>验船安检</b>
					<span class="si-chips">
						{#if summary.highTotal > 0}
							<span class="si-risk is-high" data-halo-inspect-high>🔴 {summary.highTotal} 重点舱</span>
						{/if}
						<span class="si-prog" data-halo-inspect-progress>已检 {summary.checked}/{summary.target}</span>
						{#if summary.flagged > 0}
							<span class="si-risk is-flag">⚠ {summary.flagged} 存疑</span>
						{/if}
					</span>
				</div>
				<div class="si-meter" aria-hidden="true">
					<i style:width={`${pct}%`}></i>
				</div>
			</div>

			<div class="si-head-acts">
				{#if rewarded}
					<span class="si-done" role="status" data-halo-inspect-done>
						✓ 已验船{#if paid}<em>+{paid} 星币</em>{/if}
					</span>
				{:else if summary.readyToSettle}
					<button type="button" class="si-claim" data-halo-inspect-claim on:click={settle}>
						完成验船
					</button>
				{/if}
				<button
					type="button"
					class="si-toggle"
					aria-expanded={expanded}
					data-halo-inspect-toggle
					on:click={() => (expanded = !expanded)}
				>
					{expanded ? '收起清单' : '逐舱安检'}
				</button>
			</div>
		</header>

		{#if expanded}
			<p class="si-hint">
				重点舱（登录/权限/迁移/构建配置/大改动）排在最前；点文件名可直接展开下方 diff。全部重点舱且至少核对 {summary.target} 个文件即可完成验船。
			</p>
			<ul class="si-list">
				{#each visibleItems as item (item.path)}
					<li class="si-row" data-risk={item.risk} data-verdict={item.verdict} data-halo-inspect-row={item.path}>
						<div class="si-row-main">
							<span class="si-badge" title={item.riskLabel}>{item.badge}</span>
							<button
								type="button"
								class="si-path"
								title={`展开 ${item.path} 的代码差异`}
								on:click={() => onInspectFile?.(item.path)}
							>
								<code>{item.path}</code>
								<small>{item.riskLabel}{item.binary ? ' · 二进制' : ` · +${item.added} / −${item.removed}`}</small>
							</button>
							<div class="si-stamps" role="group" aria-label={`审阅 ${item.path}`}>
								<button
									type="button"
									class="si-stamp {item.verdict === 'pass' ? 'is-pass' : ''}"
									aria-pressed={item.verdict === 'pass'}
									data-halo-inspect-pass={item.path}
									on:click={() => stamp(item.path, 'pass')}>✓ 放行</button
								>
								<button
									type="button"
									class="si-stamp {item.verdict === 'flag' ? 'is-flag' : ''}"
									aria-pressed={item.verdict === 'flag'}
									data-halo-inspect-flag={item.path}
									on:click={() => stamp(item.path, 'flag')}>⚠ 标疑</button
								>
							</div>
						</div>
						{#if item.verdict === 'flag'}
							<input
								type="text"
								class="si-note"
								placeholder="记一句要让团队复查的点（可选，将带入返工单）"
								value={item.note}
								maxlength="120"
								data-halo-inspect-note={item.path}
								on:input={(e) => setNote(item.path, e.currentTarget.value)}
							/>
						{/if}
					</li>
				{/each}
			</ul>

			<footer class="si-foot">
				{#if items.length > visibleItems.length}
					<button type="button" class="si-link" on:click={() => (showAll = true)}>
						展开其余 {items.length - visibleItems.length} 个文件
					</button>
				{/if}
				{#if reworkText}
					<button type="button" class="si-rework" data-halo-inspect-copy on:click={copyRework}>
						📋 复制 {summary.flagged} 项返工清单
					</button>
				{/if}
			</footer>
		{/if}
	</section>
{/if}

<style>
	.si-card {
		display: flex;
		flex-direction: column;
		gap: 8px;
		padding: 10px 12px;
		border-radius: 14px;
		background: linear-gradient(135deg, rgba(255, 248, 230, 0.85), rgba(240, 249, 255, 0.8));
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.16);
		font-size: 12px;
	}
	:global(.dark) .si-card {
		background: linear-gradient(135deg, rgba(64, 48, 96, 0.24), rgba(14, 116, 144, 0.16));
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.12);
	}
	.si-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 10px;
	}
	.si-icon {
		width: 26px;
		height: 26px;
		flex: none;
		object-fit: contain;
	}
	.si-title-wrap {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 160px;
		flex: 1;
	}
	.si-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.si-top b {
		font-size: 13px;
		font-weight: 800;
	}
	.si-chips {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 5px;
		align-items: center;
	}
	.si-prog {
		color: var(--color-gray-600, #4b5563);
		font-size: 11.5px;
		font-variant-numeric: tabular-nums;
	}
	:global(.dark) .si-prog {
		color: var(--color-gray-300, #d1d5db);
	}
	.si-risk {
		padding: 1px 6px;
		border-radius: 999px;
		font-size: 11px;
		font-weight: 700;
	}
	.si-risk.is-high {
		background: rgba(239, 68, 68, 0.13);
		color: #b91c1c;
	}
	:global(.dark) .si-risk.is-high {
		color: #fca5a5;
	}
	.si-risk.is-flag {
		background: rgba(245, 158, 11, 0.16);
		color: #b45309;
	}
	:global(.dark) .si-risk.is-flag {
		color: #fcd34d;
	}
	.si-meter {
		height: 6px;
		border-radius: 999px;
		background: rgba(42, 20, 64, 0.12);
		overflow: hidden;
	}
	:global(.dark) .si-meter {
		background: rgba(255, 255, 255, 0.12);
	}
	.si-meter i {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: linear-gradient(90deg, #38bdf8, #34d399);
		transition: width 0.2s ease;
	}
	.si-head-acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.si-claim {
		min-height: 30px;
		padding: 2px 11px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
		box-shadow: inset 0 0 0 1.5px #2a1440;
	}
	.si-toggle {
		min-height: 30px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.14);
		font-size: 11.5px;
		font-weight: 650;
	}
	.si-done {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font-weight: 700;
		color: #0f766e;
	}
	:global(.dark) .si-done {
		color: #5eead4;
	}
	.si-done em {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.si-hint {
		margin: 0;
		color: var(--color-gray-500, #6b7280);
		font-size: 11.5px;
		line-height: 1.45;
	}
	.si-list {
		display: flex;
		flex-direction: column;
		gap: 6px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.si-row {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 7px 9px;
		border-radius: 10px;
		background: rgba(255, 255, 255, 0.65);
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.1);
	}
	:global(.dark) .si-row {
		background: rgba(17, 24, 39, 0.45);
		box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
	}
	.si-row-main {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
	}
	.si-badge {
		flex: none;
		font-size: 13px;
	}
	.si-path {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		min-width: 150px;
		flex: 1;
		text-align: left;
	}
	.si-path code {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11.5px;
		font-weight: 650;
	}
	.si-path small {
		color: var(--color-gray-500, #6b7280);
		font-size: 10.5px;
	}
	.si-stamps {
		display: inline-flex;
		gap: 5px;
		flex: none;
	}
	.si-stamp {
		min-height: 28px;
		padding: 2px 9px;
		border-radius: 999px;
		background: rgba(120, 130, 160, 0.13);
		font-size: 11px;
		font-weight: 700;
	}
	.si-stamp.is-pass {
		background: #10b981;
		color: #fff;
	}
	.si-stamp.is-flag {
		background: #f59e0b;
		color: #2a1440;
	}
	.si-note {
		width: 100%;
		padding: 5px 8px;
		border-radius: 8px;
		border: 1px solid rgba(245, 158, 11, 0.4);
		background: transparent;
		font-size: 11.5px;
	}
	.si-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.si-link {
		font-size: 11.5px;
		font-weight: 650;
		color: #0284c7;
	}
	:global(.dark) .si-link {
		color: #38bdf8;
	}
	.si-rework {
		margin-left: auto;
		min-height: 30px;
		padding: 2px 10px;
		border-radius: 999px;
		background: rgba(245, 158, 11, 0.18);
		color: #92400e;
		font-size: 11.5px;
		font-weight: 750;
	}
	:global(.dark) .si-rework {
		color: #fde68a;
	}
</style>
